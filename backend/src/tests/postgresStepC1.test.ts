import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createApiApp } from '../app.ts';
import { resetCachedDbResolution } from '../config/env.ts';
import {
  closeAsyncDb,
  getAsyncDb,
  initAsyncDatabase,
  initDatabase,
} from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { runPgMigrations } from '../database/migrations-pg/index.ts';
import { PostgresDbAdapter } from '../database/pgPool.ts';
import {
  isUniqueConstraintError,
  sqlDateOnlyExpr,
  sqlLowerLike,
  sqlYearExpr,
} from '../database/sqlHelpers.ts';
import {
  DatabaseBusyError,
  DatabaseShutdownTimeoutError,
} from '../database/types.ts';
import { createCatalogRouter } from '../routes/catalog.routes.ts';
import { createClientsRouter } from '../routes/clients.routes.ts';
import { getRecentAuditLogs } from '../services/audit.service.ts';
import { listCategories, listServices } from '../services/catalog.service.ts';
import { getCompanyDetails, listCompanies } from '../services/clients.service.ts';
import {
  createNotification,
  createNotificationAsync,
  getUnreadNotificationCount,
  getUnreadNotificationCountAsync,
  listNotifications,
  listNotificationsAsync,
  markAllNotificationsReadAsync,
  markNotificationReadAsync,
} from '../services/notifications.service.ts';

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

async function apiCall(
  baseUrl: string,
  endpoint: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    csrf?: boolean;
  } = {}
): Promise<{ status: number; data: any; cookie: string }> {
  const headers: Record<string, string> = {};
  if (options.csrf !== false && options.method && options.method !== 'GET') {
    headers['X-Requested-With'] = 'SmartCompta';
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.cookie) {
    headers['Cookie'] = options.cookie;
  }

  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }

  return {
    status: res.status,
    data,
    cookie: extractCookie(res),
  };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

describe('SMART COMPTA — Étape C1 : Clients, Catalogue & Notifications (SQLite + PostgreSQL 16)', () => {
  let tempDir: string;
  let originalEnv: Record<string, string | undefined>;

  before(() => {
    originalEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DB_ENGINE: process.env.DB_ENGINE,
      DB_PATH: process.env.DB_PATH,
      DATA_DIR: process.env.DATA_DIR,
      ADMIN_EMAIL: process.env.ADMIN_EMAIL,
      ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
      NODE_ENV: process.env.NODE_ENV,
    };
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
    resetCachedDbResolution();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-c1-'));
  });

  after(async () => {
    try {
      await closeAsyncDb({ timeoutMs: 1000 });
    } catch {
      // Ignore cleanup error
    }
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetCachedDbResolution();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Valide les helpers SQL multi-moteur dans sqlHelpers.ts', () => {
    assert.equal(isUniqueConstraintError({ code: '23505' }), true);
    assert.equal(
      isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_UNIQUE' }),
      true
    );
    assert.equal(
      isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' }),
      true
    );
    assert.equal(
      isUniqueConstraintError(new Error('UNIQUE constraint failed: companies.if_number')),
      true
    );
    assert.equal(
      isUniqueConstraintError(
        new Error('duplicate key value violates unique constraint "companies_if_number_key"')
      ),
      true
    );
    assert.equal(
      isUniqueConstraintError({
        message: 'wrapper',
        cause: { code: '23505' },
      }),
      true
    );
    assert.equal(isUniqueConstraintError({ code: '23503' }), false);
    assert.equal(isUniqueConstraintError(new Error('other error')), false);
    assert.equal(isUniqueConstraintError(null), false);

    assert.equal(sqlDateOnlyExpr('sqlite', 'created_at'), 'date(created_at)');
    assert.equal(
      sqlDateOnlyExpr('postgres', 'created_at'),
      'CAST(created_at AS DATE)'
    );
    assert.equal(
      sqlYearExpr('sqlite', 'created_at'),
      "CAST(strftime('%Y', created_at) AS INTEGER)"
    );
    assert.equal(
      sqlYearExpr('postgres', 'created_at'),
      'EXTRACT(YEAR FROM created_at)::INTEGER'
    );
    assert.equal(
      sqlLowerLike('company_name'),
      'LOWER(company_name) LIKE LOWER(?)'
    );
  });

  it('2. Exécute le cycle complet Clients, Catalogue & Notifications sur SQLite (async routes + ponts sync)', async () => {
    const dbPath = path.join(tempDir, 'c1-sqlite.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const syncDb = initDatabase(dbPath);
    runMigrations(syncDb);

    const app = createApiApp({ loginMaxAttempts: 50, loginWindowMs: 60_000 });
    let server!: Server;
    let baseUrl = '';
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    try {
      const boot = await apiCall(baseUrl, '/api/auth/bootstrap', {
        method: 'POST',
        body: {
          email: 'admin-c1@smartcompta.ma',
          fullName: 'Expert C1',
          password: 'StageC1Password2026!',
        },
      });
      assert.equal(boot.status, 201);
      const adminCookie = boot.cookie;

      // ---- CLIENTS ----
      const createClient1 = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'ATLAS DISTRIBUTION SARL',
          legalForm: 'SARL',
          ifNumber: '77112233',
          iceNumber: '001122334455667',
          city: 'Casablanca',
          email: 'contact@atlas.ma',
        },
      });
      assert.equal(createClient1.status, 201);
      const client1Id = createClient1.data.company.id;
      const client1Code = createClient1.data.generatedAccessCode;
      assert.ok(client1Id > 0);
      assert.ok(client1Code.startsWith('SC-'));

      // Duplicate IF -> 409
      const dupIf = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'AUTRE SARL',
          legalForm: 'SARL',
          ifNumber: '77112233',
          iceNumber: '009988776655443',
        },
      });
      assert.equal(dupIf.status, 409);

      // Duplicate ICE -> 409
      const dupIce = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'AUTRE SARL 2',
          legalForm: 'SARL',
          ifNumber: '77119999',
          iceNumber: '001122334455667',
        },
      });
      assert.equal(dupIce.status, 409);

      const createClient2 = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'BERBER TECH SAS',
          legalForm: 'SAS',
          ifNumber: '77223344',
          iceNumber: '002233445566778',
          city: 'Rabat',
        },
      });
      assert.equal(createClient2.status, 201);
      const client2Id = createClient2.data.company.id;

      // Case-insensitive search
      const searchClients = await apiCall(
        baseUrl,
        '/api/admin/clients?search=atlas',
        { cookie: adminCookie }
      );
      assert.equal(searchClients.status, 200);
      assert.equal(searchClients.data.total, 1);
      assert.equal(searchClients.data.items[0].ifNumber, '77112233');
      assert.equal(searchClients.data.counts.all, 2);
      assert.equal(searchClients.data.counts.active, 2);

      // Sync bridge sees exact same data
      assert.equal(listCompanies({ search: 'atlas' }).total, 1);
      assert.equal(
        getCompanyDetails(client1Id)?.company.ifNumber,
        '77112233'
      );

      // Update client
      const updateClient1 = await apiCall(
        baseUrl,
        `/api/admin/clients/${client1Id}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            companyName: 'ATLAS DISTRIBUTION MAROC SARL',
            legalForm: 'SARL',
            ifNumber: '77112233',
            iceNumber: '001122334455667',
            city: 'Tanger',
          },
        }
      );
      assert.equal(updateClient1.status, 200);
      assert.equal(updateClient1.data.company.city, 'Tanger');

      // Client login then suspend -> session revoked
      const clientLogin1 = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: { ifNumber: '77112233', accessCode: client1Code },
      });
      assert.equal(clientLogin1.status, 200);
      const clientCookie = clientLogin1.cookie;

      const suspendRes = await apiCall(
        baseUrl,
        `/api/admin/clients/${client1Id}/status`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { status: 'SUSPENDED' },
        }
      );
      assert.equal(suspendRes.status, 200);
      assert.equal(suspendRes.data.company.status, 'SUSPENDED');

      const meAfterSuspend = await apiCall(baseUrl, '/api/auth/me', {
        cookie: clientCookie,
      });
      assert.equal(meAfterSuspend.status, 401);

      // Reactivate + reset access code
      const activateRes = await apiCall(
        baseUrl,
        `/api/admin/clients/${client1Id}/status`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { status: 'ACTIVE' },
        }
      );
      assert.equal(activateRes.status, 200);
      assert.equal(activateRes.data.company.status, 'ACTIVE');

      const resetRes = await apiCall(
        baseUrl,
        `/api/admin/clients/${client1Id}/reset-access-code`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { customAccessCode: 'SC-NEWCODE-2026' },
        }
      );
      assert.equal(resetRes.status, 200);
      assert.equal(resetRes.data.generatedAccessCode, 'SC-NEWCODE-2026');

      const loginNewCode = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: { ifNumber: '77112233', accessCode: 'SC-NEWCODE-2026' },
      });
      assert.equal(loginNewCode.status, 200);
      const newClientCookie = loginNewCode.cookie;

      // Details
      const detailsRes = await apiCall(
        baseUrl,
        `/api/admin/clients/${client1Id}`,
        { cookie: adminCookie }
      );
      assert.equal(detailsRes.status, 200);
      assert.equal(detailsRes.data.company.id, client1Id);
      assert.equal(detailsRes.data.stats.documentsCount, 0);
      assert.ok(detailsRes.data.activityHistory.length >= 4);

      // Archive client 2
      const archiveClient2 = await apiCall(
        baseUrl,
        `/api/admin/clients/${client2Id}/archive`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(archiveClient2.status, 200);
      assert.equal(archiveClient2.data.company.isArchived, true);
      assert.equal(archiveClient2.data.company.status, 'SUSPENDED');

      // Delete wrong IF -> 400
      const wrongDelete = await apiCall(
        baseUrl,
        `/api/admin/clients/${client2Id}`,
        {
          method: 'DELETE',
          cookie: adminCookie,
          body: { confirmIfNumber: '00000000' },
        }
      );
      assert.equal(wrongDelete.status, 400);

      // Delete client 2 cleanly -> 200
      const okDelete = await apiCall(
        baseUrl,
        `/api/admin/clients/${client2Id}`,
        {
          method: 'DELETE',
          cookie: adminCookie,
          body: { confirmIfNumber: '77223344' },
        }
      );
      assert.equal(okDelete.status, 200);
      assert.equal(okDelete.data.ok, true);

      // Blocked delete when linked to a document -> 409
      const adapter = await getAsyncDb();
      await adapter.execute(
        `INSERT INTO documents (
          company_id, title, category, original_filename, stored_filename, mime_type, file_size
        ) VALUES (?, 'Bilan 2025', 'COMPTABILITE', 'bilan.pdf', 'bilan-c1-test.pdf', 'application/pdf', 1024)`,
        [client1Id]
      );
      const blockedDelete = await apiCall(
        baseUrl,
        `/api/admin/clients/${client1Id}`,
        {
          method: 'DELETE',
          cookie: adminCookie,
          body: { confirmIfNumber: '77112233' },
        }
      );
      assert.equal(blockedDelete.status, 409);

      // ---- CATALOG ----
      const catCreate = await apiCall(
        baseUrl,
        '/api/admin/catalog/categories',
        {
          method: 'POST',
          cookie: adminCookie,
          body: { name: 'Conseil Fiscal International', description: 'Missions C1' },
        }
      );
      assert.equal(catCreate.status, 201);
      const catId = catCreate.data.category.id;

      // Case-insensitive duplicate category -> 409
      const catDup = await apiCall(baseUrl, '/api/admin/catalog/categories', {
        method: 'POST',
        cookie: adminCookie,
        body: { name: 'conseil fiscal international' },
      });
      assert.equal(catDup.status, 409);

      const catUpdate = await apiCall(
        baseUrl,
        `/api/admin/catalog/categories/${catId}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            name: 'Conseil Fiscal & Juridique C1',
            description: 'Mis à jour',
            isActive: true,
          },
        }
      );
      assert.equal(catUpdate.status, 200);
      assert.equal(catUpdate.data.category.name, 'Conseil Fiscal & Juridique C1');

      const svcCreate = await apiCall(baseUrl, '/api/admin/catalog/services', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          categoryId: catId,
          name: 'Optimisation IS Trimestrielle',
          description: 'Étude fiscale complète',
          pricingMode: 'FIXED',
          defaultPrice: 4500,
          unitLabel: 'Trimestre',
          isActive: true,
        },
      });
      assert.equal(svcCreate.status, 201);
      const svcId = svcCreate.data.service.id;
      assert.equal(svcCreate.data.service.defaultPrice, 4500);

      // List categories checks servicesCount = 1
      const catsList = await apiCall(baseUrl, '/api/admin/catalog/categories', {
        cookie: adminCookie,
      });
      assert.equal(catsList.status, 200);
      const foundCat = catsList.data.categories.find((c: any) => c.id === catId);
      assert.equal(foundCat.servicesCount, 1);
      assert.equal(foundCat.activeServicesCount, 1);

      // Search services case-insensitively
      const svcSearch = await apiCall(
        baseUrl,
        '/api/admin/catalog/services?search=optimisation',
        { cookie: adminCookie }
      );
      assert.equal(svcSearch.status, 200);
      assert.equal(svcSearch.data.total, 1);

      // Sync bridge parity checks for catalog
      assert.ok(listCategories({ includeInactive: true }).some((c) => c.id === catId));
      assert.equal(listServices({ search: 'optimisation' }).total, 1);

      // Archive & restore service
      const svcArchive = await apiCall(
        baseUrl,
        `/api/admin/catalog/services/${svcId}/archive`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(svcArchive.status, 200);
      assert.equal(svcArchive.data.service.isArchived, true);
      assert.equal(svcArchive.data.service.isActive, false);

      const svcRestore = await apiCall(
        baseUrl,
        `/api/admin/catalog/services/${svcId}/restore`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(svcRestore.status, 200);
      assert.equal(svcRestore.data.service.isArchived, false);
      assert.equal(svcRestore.data.service.isActive, true);

      // Delete category blocked while service exists -> 409
      const catDeleteBlocked = await apiCall(
        baseUrl,
        `/api/admin/catalog/categories/${catId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(catDeleteBlocked.status, 409);

      // Update service -> delete service -> delete empty category
      const svcUpdate = await apiCall(
        baseUrl,
        `/api/admin/catalog/services/${svcId}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            categoryId: catId,
            name: 'Optimisation IS Annuelle',
            pricingMode: 'FIXED',
            defaultPrice: 5200,
            isActive: true,
          },
        }
      );
      assert.equal(svcUpdate.status, 200);
      assert.equal(svcUpdate.data.service.defaultPrice, 5200);

      const svcDelete = await apiCall(
        baseUrl,
        `/api/admin/catalog/services/${svcId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(svcDelete.status, 200);

      const catDeleteOk = await apiCall(
        baseUrl,
        `/api/admin/catalog/categories/${catId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(catDeleteOk.status, 200);

      // ---- NOTIFICATIONS ASYNC + ROLLBACK + SYNC BRIDGE ----
      const n1 = await createNotificationAsync({
        recipientRole: 'ADMIN',
        companyId: client1Id,
        notificationType: 'SYSTEM_TEST',
        eventKey: 'c1-unique-admin-event',
        severity: 'WARNING',
        title: 'Notification Admin C1',
        message: 'Test C1 admin',
      });
      assert.ok(n1 && n1 > 0);

      // Deduplication on eventKey
      const n1Dup = await createNotificationAsync({
        recipientRole: 'ADMIN',
        companyId: client1Id,
        notificationType: 'SYSTEM_TEST',
        eventKey: 'c1-unique-admin-event',
        severity: 'WARNING',
        title: 'Notification Admin C1 dup',
        message: 'Should ignore',
      });
      assert.equal(n1Dup, null);

      const nClient1 = await createNotificationAsync({
        recipientRole: 'CLIENT',
        companyId: client1Id,
        notificationType: 'TAX_REMINDER',
        eventKey: 'c1-unique-client-event',
        taxCategory: 'TVA',
        severity: 'URGENT',
        title: 'Échéance TVA',
        message: 'Déclaration avant le 20',
      });
      assert.ok(nClient1 && nClient1 > 0);

      assert.equal(await getUnreadNotificationCountAsync('ADMIN'), 1);
      assert.equal(await getUnreadNotificationCountAsync('CLIENT', client1Id), 1);

      const adminList = await listNotificationsAsync({
        recipientRole: 'ADMIN',
        unreadOnly: true,
      });
      assert.equal(adminList.length, 1);
      assert.equal(adminList[0].companyName, 'ATLAS DISTRIBUTION MAROC SARL');

      // Wrong client isolation -> null
      const wrongMark = await markNotificationReadAsync({
        notificationId: nClient1!,
        recipientRole: 'CLIENT',
        companyId: 999999,
        actorId: 999999,
        actorLabel: 'wrong',
        ipAddress: null,
      });
      assert.equal(wrongMark, null);

      // Client marks read -> readAt set, unread count 0, toggle unread -> readAt null
      const markedRead = await markNotificationReadAsync({
        notificationId: nClient1!,
        isRead: true,
        recipientRole: 'CLIENT',
        companyId: client1Id,
        actorId: client1Id,
        actorLabel: '77112233',
        ipAddress: '127.0.0.1',
      });
      assert.equal(markedRead?.isRead, true);
      assert.ok(markedRead?.readAt);
      assert.equal(await getUnreadNotificationCountAsync('CLIENT', client1Id), 0);

      const markedUnread = await markNotificationReadAsync({
        notificationId: nClient1!,
        isRead: false,
        recipientRole: 'CLIENT',
        companyId: client1Id,
        actorId: client1Id,
        actorLabel: '77112233',
        ipAddress: '127.0.0.1',
      });
      assert.equal(markedUnread?.isRead, false);
      assert.equal(markedUnread?.readAt, null);

      const markedAllCount = await markAllNotificationsReadAsync({
        recipientRole: 'CLIENT',
        companyId: client1Id,
        actorId: client1Id,
        actorLabel: '77112233',
        ipAddress: '127.0.0.1',
      });
      assert.equal(markedAllCount, 1);
      assert.equal(await getUnreadNotificationCountAsync('CLIENT', client1Id), 0);

      // Transaction rollback atomicity with queryable tx
      await assert.rejects(
        () =>
          adapter.transaction(async (tx) => {
            await createNotificationAsync(
              {
                recipientRole: 'ADMIN',
                notificationType: 'ROLLBACK_TEST',
                eventKey: 'c1-rollback-key',
                title: 'Should Rollback',
                message: 'Rollback',
              },
              tx
            );
            throw new Error('force_rollback_c1');
          }),
        /force_rollback_c1/
      );
      const allAdminNotifs = await listNotificationsAsync({ recipientRole: 'ADMIN' });
      assert.equal(
        allAdminNotifs.some((n) => n.notificationType === 'ROLLBACK_TEST'),
        false
      );

      // Sync notification bridge still works identically
      const syncNotifId = createNotification({
        recipientRole: 'ADMIN',
        notificationType: 'SYNC_TEST',
        eventKey: 'c1-sync-key',
        title: 'Sync Notif',
        message: 'Via sync bridge',
      });
      assert.ok(syncNotifId && syncNotifId > 0);
      assert.ok(
        listNotifications({ recipientRole: 'ADMIN' }).some(
          (n) => n.id === syncNotifId
        )
      );
      assert.equal(getUnreadNotificationCount('ADMIN'), 2);

      // Logout client session using new cookie so everything cleans cleanly
      const clientLogout = await apiCall(baseUrl, '/api/auth/logout', {
        method: 'POST',
        cookie: newClientCookie,
      });
      assert.equal(clientLogout.status, 200);

      const recentActions = getRecentAuditLogs(40).map((a) => a.action);
      for (const expectedAction of [
        'CLIENT_CREATE',
        'CLIENT_UPDATE',
        'CLIENT_SUSPEND',
        'CLIENT_ACTIVATE',
        'CLIENT_ACCESS_CODE_RESET',
        'CLIENT_ARCHIVE',
        'CLIENT_DELETE',
        'CATALOG_CATEGORY_CREATE',
        'CATALOG_CATEGORY_UPDATE',
        'CATALOG_CATEGORY_DELETE',
        'CATALOG_SERVICE_CREATE',
        'CATALOG_SERVICE_UPDATE',
        'CATALOG_SERVICE_ARCHIVE',
        'CATALOG_SERVICE_RESTORE',
        'CATALOG_SERVICE_DELETE',
        'NOTIFICATION_MARK_READ',
        'NOTIFICATIONS_READ_ALL',
      ]) {
        assert.ok(
          recentActions.includes(expectedAction),
          `Action d'audit manquante: ${expectedAction}`
        );
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeAsyncDb({ timeoutMs: 1000 });
    }
  });

  it('3. Retourne HTTP 503 sur DatabaseBusyError pour toutes les routes clients et catalogue', async () => {
    const dbPath = path.join(tempDir, 'c1-busy-503.sqlite');
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    const adapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    });

    const directApp = express();
    directApp.use(express.json());
    directApp.use('/api', (req, _res, next) => {
      req.auth = {
        role: 'ADMIN',
        admin: { id: 1, email: 'admin@503.ma', fullName: 'Admin', role: 'ADMIN' },
        sessionId: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      next();
    });
    directApp.use('/api', createClientsRouter());
    directApp.use('/api', createCatalogRouter());
    directApp.use(
      '/api',
      (
        err: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        if (err instanceof DatabaseBusyError) {
          res.status(503).json({
            error: 'Service temporairement indisponible. Veuillez réessayer.',
          });
          return;
        }
        res.status(500).json({ error: 'Erreur interne du serveur.' });
      }
    );

    let directServer!: Server;
    let directUrl = '';
    await new Promise<void>((resolve) => {
      directServer = directApp.listen(0, '127.0.0.1', () => {
        const addr = directServer.address();
        if (addr && typeof addr === 'object') {
          directUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const txEntered = createDeferred();
    const txHold = createDeferred();
    let timeoutErr: DatabaseShutdownTimeoutError | null = null;

    const txPromise = adapter.transaction(async () => {
      txEntered.resolve();
      await txHold.promise;
    });

    try {
      await txEntered.promise;
      try {
        await closeAsyncDb({ timeoutMs: 25 });
      } catch (err) {
        if (err instanceof DatabaseShutdownTimeoutError) {
          timeoutErr = err;
        } else {
          throw err;
        }
      }
      assert.ok(timeoutErr);

      const responses = await Promise.all([
        apiCall(directUrl, '/api/admin/clients'),
        apiCall(directUrl, '/api/admin/clients/1'),
        apiCall(directUrl, '/api/admin/clients', {
          method: 'POST',
          body: { companyName: 'Test 503', legalForm: 'SARL', ifNumber: '99112233' },
        }),
        apiCall(directUrl, '/api/admin/clients/1', {
          method: 'PUT',
          body: { companyName: 'Test 503', legalForm: 'SARL', ifNumber: '99112233' },
        }),
        apiCall(directUrl, '/api/admin/clients/1/status', {
          method: 'PATCH',
          body: { status: 'SUSPENDED' },
        }),
        apiCall(directUrl, '/api/admin/clients/1/reset-access-code', {
          method: 'POST',
          body: {},
        }),
        apiCall(directUrl, '/api/admin/clients/1/archive', { method: 'POST' }),
        apiCall(directUrl, '/api/admin/clients/1', {
          method: 'DELETE',
          body: { confirmIfNumber: '99112233' },
        }),
        apiCall(directUrl, '/api/admin/catalog/categories'),
        apiCall(directUrl, '/api/admin/catalog/categories', {
          method: 'POST',
          body: { name: 'Catégorie 503' },
        }),
        apiCall(directUrl, '/api/admin/catalog/categories/1', {
          method: 'PUT',
          body: { name: 'Catégorie 503' },
        }),
        apiCall(directUrl, '/api/admin/catalog/categories/1', {
          method: 'DELETE',
        }),
        apiCall(directUrl, '/api/admin/catalog/services'),
        apiCall(directUrl, '/api/admin/catalog/services', {
          method: 'POST',
          body: { categoryId: 1, name: 'Service 503', pricingMode: 'FIXED' },
        }),
        apiCall(directUrl, '/api/admin/catalog/services/1', {
          method: 'PUT',
          body: { categoryId: 1, name: 'Service 503', pricingMode: 'FIXED' },
        }),
        apiCall(directUrl, '/api/admin/catalog/services/1/archive', {
          method: 'POST',
        }),
        apiCall(directUrl, '/api/admin/catalog/services/1/restore', {
          method: 'POST',
        }),
        apiCall(directUrl, '/api/admin/catalog/services/1', {
          method: 'DELETE',
        }),
      ]);

      for (const res of responses) {
        assert.equal(res.status, 503);
      }
    } finally {
      txHold.resolve();
      await txPromise;
      if (timeoutErr) {
        await (timeoutErr as DatabaseShutdownTimeoutError).waitUntilClosed;
      }
      await new Promise<void>((resolve) => directServer.close(() => resolve()));
    }
  });

  it('4. Vérifie la compatibilité native Node.js 22 (sans tsx) sur les modules Stage C1', () => {
    const checkScript = `
      import './backend/src/database/sqlHelpers.ts';
      import './backend/src/services/notifications.service.ts';
      import './backend/src/services/clients.service.ts';
      import './backend/src/services/catalog.service.ts';
      import './backend/src/routes/clients.routes.ts';
      import './backend/src/routes/catalog.routes.ts';
      console.log('STAGE_C1_NODE22_OK');
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', checkScript],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.ok(output.includes('STAGE_C1_NODE22_OK'));
  });

  const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  it(
    '5. Teste Clients, Catalogue et Notifications Stage C1 sur un schéma PostgreSQL 16 isolé (si TEST_POSTGRES_URL est fourni)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `test_step_c1_${crypto.randomBytes(6).toString('hex')}`;
      const adminAdapter = new PostgresDbAdapter({
        connectionString: livePgUrl,
        poolMax: 2,
      });

      const serverRef: { current: Server | null } = { current: null };

      try {
        await adminAdapter.execScript(`CREATE SCHEMA "${schemaName}"`);

        try {
          process.env.DATABASE_URL = livePgUrl;
          process.env.DB_ENGINE = 'postgres';
          resetCachedDbResolution();

          const pgAdapter = await initAsyncDatabase({
            engine: 'postgres',
            schemaName,
          });
          assert.equal(pgAdapter.engine, 'postgres');

          const migResult = await runPgMigrations(pgAdapter);
          assert.equal(migResult.totalMigrations, 12);

          const app = createApiApp({
            loginMaxAttempts: 25,
            loginWindowMs: 60_000,
          });
          let baseUrl = '';
          await new Promise<void>((resolve) => {
            const listeningServer = app.listen(0, '127.0.0.1', () => {
              const addr = listeningServer.address();
              if (addr && typeof addr === 'object') {
                baseUrl = `http://127.0.0.1:${addr.port}`;
              }
              resolve();
            });
            serverRef.current = listeningServer;
          });

          const boot = await apiCall(baseUrl, '/api/auth/bootstrap', {
            method: 'POST',
            body: {
              email: 'pg-c1@smartcompta.ma',
              fullName: 'PG C1 Admin',
              password: 'PgC1Password2026!',
            },
          });
          assert.equal(boot.status, 201);
          const adminCookie = boot.cookie;

          // Clients on PG 16
          const c1 = await apiCall(baseUrl, '/api/admin/clients', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              companyName: 'MAGHREB PG SARL',
              legalForm: 'SARL',
              ifNumber: '92001122',
              iceNumber: '009200112233445',
              city: 'Casablanca',
            },
          });
          assert.equal(c1.status, 201);
          const clientId = c1.data.company.id;

          const cDup = await apiCall(baseUrl, '/api/admin/clients', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              companyName: 'DOUBLON PG SARL',
              legalForm: 'SARL',
              ifNumber: '92001122',
            },
          });
          assert.equal(cDup.status, 409);

          const cSearch = await apiCall(
            baseUrl,
            '/api/admin/clients?search=maghreb',
            { cookie: adminCookie }
          );
          assert.equal(cSearch.status, 200);
          assert.equal(cSearch.data.total, 1);

          const cSuspend = await apiCall(
            baseUrl,
            `/api/admin/clients/${clientId}/status`,
            {
              method: 'PATCH',
              cookie: adminCookie,
              body: { status: 'SUSPENDED' },
            }
          );
          assert.equal(cSuspend.status, 200);
          assert.equal(cSuspend.data.company.status, 'SUSPENDED');

          // Catalog on PG 16
          const pgCat = await apiCall(baseUrl, '/api/admin/catalog/categories', {
            method: 'POST',
            cookie: adminCookie,
            body: { name: 'Expertise PG' },
          });
          assert.equal(pgCat.status, 201);
          const pgCatId = pgCat.data.category.id;

          const pgCatDup = await apiCall(
            baseUrl,
            '/api/admin/catalog/categories',
            {
              method: 'POST',
              cookie: adminCookie,
              body: { name: 'expertise pg' },
            }
          );
          assert.equal(pgCatDup.status, 409);

          const pgSvc = await apiCall(baseUrl, '/api/admin/catalog/services', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              categoryId: pgCatId,
              name: 'Tenue Comptable PG',
              pricingMode: 'FIXED',
              defaultPrice: 2800,
            },
          });
          assert.equal(pgSvc.status, 201);
          const pgSvcId = pgSvc.data.service.id;

          const pgArchive = await apiCall(
            baseUrl,
            `/api/admin/catalog/services/${pgSvcId}/archive`,
            { method: 'POST', cookie: adminCookie }
          );
          assert.equal(pgArchive.status, 200);
          assert.equal(pgArchive.data.service.isArchived, true);

          const pgRestore = await apiCall(
            baseUrl,
            `/api/admin/catalog/services/${pgSvcId}/restore`,
            { method: 'POST', cookie: adminCookie }
          );
          assert.equal(pgRestore.status, 200);
          assert.equal(pgRestore.data.service.isArchived, false);

          const pgDelSvc = await apiCall(
            baseUrl,
            `/api/admin/catalog/services/${pgSvcId}`,
            { method: 'DELETE', cookie: adminCookie }
          );
          assert.equal(pgDelSvc.status, 200);

          const pgDelCat = await apiCall(
            baseUrl,
            `/api/admin/catalog/categories/${pgCatId}`,
            { method: 'DELETE', cookie: adminCookie }
          );
          assert.equal(pgDelCat.status, 200);

          // Notifications async on PG 16
          const nId = await createNotificationAsync({
            recipientRole: 'CLIENT',
            companyId: clientId,
            notificationType: 'PG_TEST',
            eventKey: 'pg-c1-notif-1',
            title: 'Notif PG',
            message: 'Test PG 16',
          });
          assert.ok(nId && nId > 0);
          const nDupId = await createNotificationAsync({
            recipientRole: 'CLIENT',
            companyId: clientId,
            notificationType: 'PG_TEST',
            eventKey: 'pg-c1-notif-1',
            title: 'Notif PG dup',
            message: 'Dup',
          });
          assert.equal(nDupId, null);

          const marked = await markNotificationReadAsync({
            notificationId: nId!,
            isRead: true,
            recipientRole: 'CLIENT',
            companyId: clientId,
            actorId: clientId,
            actorLabel: '92001122',
            ipAddress: null,
          });
          assert.equal(marked?.isRead, true);
          assert.equal(await getUnreadNotificationCountAsync('CLIENT', clientId), 0);

          const pgDelClient = await apiCall(
            baseUrl,
            `/api/admin/clients/${clientId}`,
            {
              method: 'DELETE',
              cookie: adminCookie,
              body: { confirmIfNumber: '92001122' },
            }
          );
          assert.equal(pgDelClient.status, 200);
        } finally {
          const activeServer = serverRef.current;
          if (activeServer) {
            await new Promise<void>((resolve) =>
              activeServer.close(() => resolve())
            );
          }
          await closeAsyncDb({ timeoutMs: 1000 });
          delete process.env.DATABASE_URL;
          delete process.env.DB_ENGINE;
          resetCachedDbResolution();
        }
      } finally {
        try {
          await adminAdapter.execScript(
            `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`
          );
        } finally {
          await adminAdapter.close();
        }
      }
    }
  );
});
