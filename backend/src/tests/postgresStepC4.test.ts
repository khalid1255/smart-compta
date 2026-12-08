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
  getDatabaseDiagnostics,
  initAsyncDatabase,
  initDatabase,
} from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { runPgMigrations } from '../database/migrations-pg/index.ts';
import { PostgresDbAdapter } from '../database/pgPool.ts';
import {
  DatabaseBusyError,
  DatabaseShutdownTimeoutError,
} from '../database/types.ts';
import { createAdminToolsRouter } from '../routes/adminTools.routes.ts';
import { createDashboardRouter } from '../routes/dashboard.routes.ts';
import { createLegalDossierRouter } from '../routes/legalDossier.routes.ts';
import {
  BackupServiceError,
  createDatabaseBackup,
  getBackupForDownload,
  getBackupForDownloadAsync,
  listDatabaseBackups,
  listDatabaseBackupsAsync,
  restoreDatabaseBackup,
} from '../services/backup.service.ts';
import {
  exportAuditLogsCsv,
  exportCashMovementsCsv,
  exportClientsCsv,
  exportExpensesCsv,
  exportInvoicesCsv,
  exportPaymentsCsv,
  exportQuotationsCsv,
} from '../services/csvExport.service.ts';
import {
  getAdminDashboardStats,
  getClientOverview,
} from '../services/dashboard.service.ts';
import { getCasablancaToday } from '../services/deadlines.service.ts';
import {
  getGoogleDriveStatus,
  setGoogleOAuthTransportForTests,
} from '../services/googleDriveAuth.service.ts';
import {
  getClientLegalDossier,
  getCompanyLegalDossier,
  listUnmatchedAndAllLegalDocuments,
  setGoogleDriveApiTransportForTests,
  type DriveFileItem,
} from '../services/legalDossier.service.ts';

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
    formData?: FormData;
    cookie?: string;
    csrf?: boolean;
    redirect?: RequestRedirect;
  } = {}
): Promise<{
  status: number;
  data: any;
  buffer: Buffer;
  headers: Headers;
  cookie: string;
}> {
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
    redirect: options.redirect || 'manual',
    body: options.formData
      ? options.formData
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined,
  });

  const buffer = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get('content-type') || '';
  let data: any = null;
  if (ct.includes('application/json')) {
    try {
      data = JSON.parse(buffer.toString('utf8'));
    } catch {
      data = buffer.toString('utf8');
    }
  }

  return {
    status: res.status,
    data,
    buffer,
    headers: res.headers,
    cookie: extractCookie(res),
  };
}

function makePdfBuffer(label = 'SMART COMPTA STAGE C4'): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% ${label}\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`,
    'utf8'
  );
}

function toBlob(buf: Buffer, type: string): Blob {
  return new Blob([new Uint8Array(buf)], { type });
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

function createMockDriveFixture(rootFolderId: string) {
  const subfolderId = 'drive_sub_atlas_c4';
  const filesByParent: Record<string, DriveFileItem[]> = {
    [rootFolderId]: [
      {
        id: subfolderId,
        name: 'ATLAS C4 SARL',
        mimeType: 'application/vnd.google-apps.folder',
        size: null,
        md5Checksum: null,
        modifiedTime: '2026-12-01T10:00:00Z',
        parents: [rootFolderId],
        webViewLink: null,
      },
      {
        id: 'drive_file_beta_rc',
        name: 'BETA C4 - Modele J RC.pdf',
        mimeType: 'application/pdf',
        size: 1024,
        md5Checksum: 'md5-beta-rc',
        modifiedTime: '2026-12-02T10:00:00Z',
        parents: [rootFolderId],
        webViewLink: 'https://drive.google.com/file/d/drive_file_beta_rc/view',
      },
      {
        id: 'drive_file_unmatched',
        name: 'PV_Inconnu_2026.pdf',
        mimeType: 'application/pdf',
        size: 512,
        md5Checksum: 'md5-unmatched',
        modifiedTime: '2026-12-03T10:00:00Z',
        parents: [rootFolderId],
        webViewLink: null,
      },
    ],
    [subfolderId]: [
      {
        id: 'drive_file_atlas_statuts',
        name: 'Statuts_Atlas_C4.pdf',
        mimeType: 'application/pdf',
        size: 2048,
        md5Checksum: 'md5-atlas-statuts',
        modifiedTime: '2026-12-01T11:00:00Z',
        parents: [subfolderId],
        webViewLink: 'https://drive.google.com/file/d/drive_file_atlas_statuts/view',
      },
    ],
  };

  const contents: Record<string, Buffer> = {
    drive_file_atlas_statuts: makePdfBuffer('ATLAS STATUTS'),
    drive_file_beta_rc: makePdfBuffer('BETA RC'),
    drive_file_unmatched: makePdfBuffer('UNMATCHED PV'),
  };

  const revokedTokens: string[] = [];

  setGoogleOAuthTransportForTests({
    async exchangeCodeForTokens({ code }) {
      return {
        accessToken: `ya29.fake-access-${code}`,
        refreshToken: '1//0gfake-refresh-token-c4',
        expiresIn: 3600,
        scope: 'https://www.googleapis.com/auth/drive',
      };
    },
    async refreshAccessToken({ refreshToken }) {
      assert.equal(refreshToken, '1//0gfake-refresh-token-c4');
      return {
        accessToken: 'ya29.fake-refreshed-c4',
        expiresIn: 3600,
      };
    },
    async fetchDriveUserProfile() {
      return {
        emailAddress: 'cabinet.drive@smartcompta.ma',
        displayName: 'Cabinet Drive C4',
      };
    },
    async revokeToken(token) {
      revokedTokens.push(token);
    },
  });

  setGoogleDriveApiTransportForTests({
    async getFolderMetadata(_token, folderId) {
      return {
        id: folderId,
        name: 'Dossier Juridique Cabinet C4',
        mimeType: 'application/vnd.google-apps.folder',
      };
    },
    async listFolderChildren(_token, folderId) {
      return filesByParent[folderId] || [];
    },
    async createFolder(_token, params) {
      const id = `drive_created_folder_${Date.now()}`;
      const folder: DriveFileItem = {
        id,
        name: params.name,
        mimeType: 'application/vnd.google-apps.folder',
        size: null,
        md5Checksum: null,
        modifiedTime: new Date().toISOString(),
        parents: [params.parentId],
        webViewLink: null,
      };
      filesByParent[params.parentId] = [
        ...(filesByParent[params.parentId] || []),
        folder,
      ];
      filesByParent[id] = [];
      return { id, name: params.name };
    },
    async uploadFile(_token, params) {
      const id = `drive_uploaded_${crypto.randomBytes(4).toString('hex')}`;
      contents[id] = params.buffer;
      const item: DriveFileItem = {
        id,
        name: params.name,
        mimeType: params.mimeType,
        size: params.buffer.length,
        md5Checksum: crypto.createHash('md5').update(params.buffer).digest('hex'),
        modifiedTime: new Date().toISOString(),
        parents: [params.parentId],
        webViewLink: `https://drive.google.com/file/d/${id}/view`,
      };
      filesByParent[params.parentId] = [
        ...(filesByParent[params.parentId] || []),
        item,
      ];
      return item;
    },
    async downloadFile(_token, params) {
      const buf = contents[params.fileId] || makePdfBuffer(`FALLBACK ${params.fileId}`);
      return {
        buffer: buf,
        mimeType: params.mimeType || 'application/pdf',
        exportedPdf: false,
      };
    },
  });

  return { filesByParent, contents, revokedTokens };
}

describe('SMART COMPTA — Étape C4 : Tableau de bord, Exports CSV, Sauvegardes, Google Drive & Dossier Juridique (SQLite + PostgreSQL 16)', () => {
  let tempDir: string;
  let originalEnv: Record<string, string | undefined>;

  before(() => {
    originalEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DB_ENGINE: process.env.DB_ENGINE,
      DB_PATH: process.env.DB_PATH,
      DATA_DIR: process.env.DATA_DIR,
      BACKUP_DIR: process.env.BACKUP_DIR,
      ADMIN_EMAIL: process.env.ADMIN_EMAIL,
      ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      GOOGLE_OAUTH_REDIRECT_URI: process.env.GOOGLE_OAUTH_REDIRECT_URI,
      GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID:
        process.env.GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID,
      DRIVE_TOKEN_ENCRYPTION_KEY: process.env.DRIVE_TOKEN_ENCRYPTION_KEY,
      NODE_ENV: process.env.NODE_ENV,
    };
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    delete process.env.BACKUP_DIR;
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
    resetCachedDbResolution();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-c4-'));
  });

  after(async () => {
    setGoogleOAuthTransportForTests(null);
    setGoogleDriveApiTransportForTests(null);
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

  it('1. Exécute le cycle complet Stage C4 sur SQLite (Dashboard, Settings Overview, 7 Exports CSV, Google Drive & Dossier Juridique isolé, Sauvegarde/Restauration SQLite & ponts sync)', async () => {
    const dataDir = path.join(tempDir, 'sqlite-c4-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'c4-sqlite.sqlite');
    const rootFolderId = 'drive_root_c4_2026';

    process.env.DATA_DIR = dataDir;
    process.env.DB_PATH = dbPath;
    process.env.GOOGLE_CLIENT_ID = 'c4-test-client.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'c4-test-secret';
    process.env.DRIVE_TOKEN_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString('hex');
    process.env.GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID = rootFolderId;
    delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    resetCachedDbResolution();

    const syncDb = initDatabase(dbPath);
    runMigrations(syncDb);

    const driveFixture = createMockDriveFixture(rootFolderId);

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
          email: 'admin-c4@smartcompta.ma',
          fullName: 'Expert C4',
          password: 'StageC4Password2026!',
        },
      });
      assert.equal(boot.status, 201);
      const adminCookie = boot.cookie;

      // Seed 2 companies
      const c1Res = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'ATLAS C4 SARL',
          legalForm: 'SARL',
          ifNumber: '88112233',
          iceNumber: '008811223344556',
          city: 'Casablanca',
          taxRegime: 'IS',
          accountingNotes: 'SECRET ADMIN NOTE C4',
        },
      });
      assert.equal(c1Res.status, 201);
      const company1Id = c1Res.data.company.id;

      const c2Res = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'BETA C4 SA',
          legalForm: 'SA',
          ifNumber: '88445566',
          city: 'Rabat',
          taxRegime: 'IR',
        },
      });
      assert.equal(c2Res.status, 201);
      const company2Id = c2Res.data.company.id;

      const client1Login = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: {
          ifNumber: '88112233',
          accessCode: c1Res.data.generatedAccessCode,
        },
      });
      assert.equal(client1Login.status, 200);
      const client1Cookie = client1Login.cookie;

      const client2Login = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: {
          ifNumber: '88445566',
          accessCode: c2Res.data.generatedAccessCode,
        },
      });
      assert.equal(client2Login.status, 200);
      const client2Cookie = client2Login.cookie;

      // Seed quotation, invoice, payment, expense, cash correction & deadline
      const today = getCasablancaToday();
      const qRes = await apiCall(baseUrl, '/api/admin/quotations', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          status: 'Envoyé',
          issueDate: today,
          validUntil: today,
          items: [{ label: 'Mission C4', quantity: 1, unitPrice: 2000, tvaRate: 20 }],
        },
      });
      assert.equal(qRes.status, 201);

      const invRes = await apiCall(baseUrl, '/api/admin/finance/invoices', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          status: 'Émise',
          issueDate: today,
          dueDate: today,
          items: [{ label: 'Honoraires C4', quantity: 1, unitPrice: 3000, tvaRate: 20 }],
        },
      });
      assert.equal(invRes.status, 201);

      const payRes = await apiCall(baseUrl, '/api/admin/finance/payments', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          invoiceId: invRes.data.invoice.id,
          amount: 1200,
          paymentDate: today,
          paymentMethod: 'Virement bancaire',
          paymentReference: 'VIR-C4-01',
        },
      });
      assert.equal(payRes.status, 201);

      const overviewSettingsRes = await apiCall(
        baseUrl,
        '/api/admin/settings/overview',
        { cookie: adminCookie }
      );
      assert.equal(overviewSettingsRes.status, 200);
      assert.ok(overviewSettingsRes.data.business);
      assert.ok(overviewSettingsRes.data.finance);
      assert.ok(Array.isArray(overviewSettingsRes.data.expenseCategories));
      assert.ok(Array.isArray(overviewSettingsRes.data.reminders));
      const catId = overviewSettingsRes.data.expenseCategories[0].id;

      const expRes = await apiCall(baseUrl, '/api/admin/finance/expenses', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          categoryId: catId,
          description: 'Frais bureau C4',
          amount: 350,
          expenseDate: today,
          paymentStatus: 'PAYÉE',
          paymentMethod: 'Espèces',
        },
      });
      assert.equal(expRes.status, 201);

      const corrRes = await apiCall(baseUrl, '/api/admin/finance/treasury/corrections', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          movementDate: today,
          direction: 'IN',
          amount: 500,
          label: 'Apport caisse C4',
          notes: 'Test C4',
        },
      });
      assert.equal(corrRes.status, 201);

      // 1. Admin Dashboard & Client Overview
      const adminDash = await apiCall(baseUrl, '/api/admin/dashboard', {
        cookie: adminCookie,
      });
      assert.equal(adminDash.status, 200);
      assert.equal(adminDash.data.totalClients, 2);
      assert.equal(adminDash.data.quotationsGenerated, 1);
      assert.ok(Array.isArray(adminDash.data.quotationsByStatus));
      assert.equal(adminDash.data.quotationsByStatus[0].totalTtc, 2400);
      assert.equal(adminDash.data.financialSummary.monthCollectedRevenue, 1200);

      const clientOverview = await apiCall(baseUrl, '/api/client/overview', {
        cookie: client1Cookie,
      });
      assert.equal(clientOverview.status, 200);
      assert.equal(clientOverview.data.company.id, company1Id);
      assert.equal('accountingNotes' in clientOverview.data.company, false);
      assert.equal(
        JSON.stringify(clientOverview.data).includes('SECRET ADMIN NOTE C4'),
        false
      );

      // Sync dashboard bridges
      const syncAdminDash = getAdminDashboardStats();
      assert.equal(syncAdminDash.totalClients, 2);
      const syncClientOv = getClientOverview(company1Id);
      assert.equal(syncClientOv?.company.id, company1Id);

      // 2. All 7 CSV exports
      const csvEndpoints = [
        '/api/admin/exports/clients.csv',
        '/api/admin/exports/quotations.csv',
        '/api/admin/exports/invoices.csv',
        '/api/admin/exports/payments.csv',
        '/api/admin/exports/expenses.csv',
        '/api/admin/exports/cash-movements.csv',
        '/api/admin/exports/audit-logs.csv?search=CSV_EXPORT',
      ];
      for (const ep of csvEndpoints) {
        const res = await apiCall(baseUrl, ep, { cookie: adminCookie });
        assert.equal(res.status, 200, `Expected 200 for ${ep}`);
        assert.equal(res.buffer[0], 0xef);
        assert.equal(res.buffer[1], 0xbb);
        assert.equal(res.buffer[2], 0xbf);
      }

      // Sync CSV bridges still functional
      assert.ok(
        exportClientsCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 2
      );
      assert.ok(
        exportQuotationsCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 1
      );
      assert.ok(
        exportInvoicesCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 1
      );
      assert.ok(
        exportPaymentsCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 1
      );
      assert.ok(
        exportExpensesCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 1
      );
      assert.ok(
        exportCashMovementsCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 2
      );
      assert.ok(
        exportAuditLogsCsv({
          actorId: null,
          actorLabel: 'sync',
          ipAddress: null,
        }).rowCount >= 1
      );

      // 3. Google Drive OAuth + Legal Dossier Sync, Manual Assignment, Alias, Upload, Download & Client Isolation
      const statusBefore = await apiCall(baseUrl, '/api/admin/google-drive/status', {
        cookie: adminCookie,
      });
      assert.equal(statusBefore.status, 200);
      assert.equal(statusBefore.data.oauthConfigured, true);
      assert.equal(statusBefore.data.connected, false);

      const startRes = await apiCall(
        baseUrl,
        '/api/admin/google-drive/oauth/start',
        { method: 'POST', cookie: adminCookie, body: {} }
      );
      assert.equal(startRes.status, 200);
      const authUrl = new URL(startRes.data.authorizationUrl);
      const oauthState = authUrl.searchParams.get('state') || '';
      assert.ok(oauthState.length > 10);

      const cbRes = await apiCall(
        baseUrl,
        `/api/admin/google-drive/oauth/callback?code=c4-code-123&state=${encodeURIComponent(oauthState)}`,
        { cookie: adminCookie }
      );
      assert.equal(cbRes.status, 302);
      assert.equal(cbRes.headers.get('location'), '/?drive_oauth=connected');

      const statusAfter = await apiCall(baseUrl, '/api/admin/google-drive/status', {
        cookie: adminCookie,
      });
      assert.equal(statusAfter.status, 200);
      assert.equal(statusAfter.data.connected, true);
      assert.equal(statusAfter.data.googleEmail, 'cabinet.drive@smartcompta.ma');
      assert.equal(
        JSON.stringify(statusAfter.data).includes('1//0gfake-refresh-token-c4'),
        false
      );

      const cfgRes = await apiCall(baseUrl, '/api/admin/google-drive/config', {
        method: 'POST',
        cookie: adminCookie,
        body: { rootFolderId },
      });
      assert.equal(cfgRes.status, 200);
      assert.equal(cfgRes.data.rootFolderId, rootFolderId);

      // Sync from mock Drive
      const syncRes = await apiCall(baseUrl, '/api/admin/legal-dossier/sync', {
        method: 'POST',
        cookie: adminCookie,
        body: {},
      });
      assert.equal(syncRes.status, 200);
      assert.equal(syncRes.data.filesScanned, 3);
      assert.equal(syncRes.data.matchedCount, 2);
      assert.equal(syncRes.data.unmatchedCount, 1);

      const listDocs = await apiCall(
        baseUrl,
        '/api/admin/legal-dossier/documents',
        { cookie: adminCookie }
      );
      assert.equal(listDocs.status, 200);
      assert.equal(listDocs.data.counts.total, 3);
      const unmatchedDoc = listDocs.data.items.find(
        (d: any) => d.driveFileId === 'drive_file_unmatched'
      );
      assert.ok(unmatchedDoc);

      // Assign unmatched document manually to company 1 with adminNotes
      const assignRes = await apiCall(
        baseUrl,
        `/api/admin/legal-dossier/documents/${unmatchedDoc.id}`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: {
            companyId: company1Id,
            legalCategory: 'PV et AGE',
            title: 'PV AGO 2026 Classé',
            adminNotes: 'Note interne confidentielle C4',
          },
        }
      );
      assert.equal(assignRes.status, 200);
      assert.equal(assignRes.data.document.matchStatus, 'MANUAL');

      // Re-sync must preserve manual assignment
      const resync = await apiCall(baseUrl, '/api/admin/legal-dossier/sync', {
        method: 'POST',
        cookie: adminCookie,
        body: {},
      });
      assert.equal(resync.status, 200);
      const c1Dossier = await apiCall(
        baseUrl,
        `/api/admin/companies/${company1Id}/legal-dossier`,
        { cookie: adminCookie }
      );
      assert.equal(c1Dossier.status, 200);
      assert.equal(c1Dossier.data.stats.total, 2);

      // Alias add + delete
      const aliasAdd = await apiCall(
        baseUrl,
        `/api/admin/companies/${company1Id}/legal-dossier/aliases`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { aliasText: 'ATLAS_C4_ALIAS' },
        }
      );
      assert.equal(aliasAdd.status, 201);
      const aliasDel = await apiCall(
        baseUrl,
        `/api/admin/companies/${company1Id}/legal-dossier/aliases/${aliasAdd.data.alias.id}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(aliasDel.status, 200);

      // Upload company legal doc
      const uploadForm = new FormData();
      uploadForm.append('title', 'Attestation ICE C4');
      uploadForm.append('legalCategory', 'ICE – Taxe professionnelle');
      uploadForm.append(
        'file',
        toBlob(makePdfBuffer('ICE PDF C4'), 'application/pdf'),
        'ice_c4.pdf'
      );
      const uploadRes = await apiCall(
        baseUrl,
        `/api/admin/companies/${company1Id}/legal-dossier/upload`,
        { method: 'POST', cookie: adminCookie, formData: uploadForm }
      );
      assert.equal(uploadRes.status, 201);

      // Client isolation: Client 1 sees its own 3 docs without adminNotes; Client 2 cannot download Client 1's docs
      const client1Dossier = await apiCall(baseUrl, '/api/client/legal-dossier', {
        cookie: client1Cookie,
      });
      assert.equal(client1Dossier.status, 200);
      assert.equal(client1Dossier.data.stats.total, 3);
      assert.equal(
        JSON.stringify(client1Dossier.data).includes('Note interne confidentielle C4'),
        false
      );

      const client1Dl = await apiCall(
        baseUrl,
        `/api/client/legal-dossier/documents/${unmatchedDoc.id}/download`,
        { cookie: client1Cookie }
      );
      assert.equal(client1Dl.status, 200);
      assert.ok(client1Dl.buffer.toString('utf8').includes('UNMATCHED PV'));

      const client2ForbiddenDl = await apiCall(
        baseUrl,
        `/api/client/legal-dossier/documents/${unmatchedDoc.id}/download`,
        { cookie: client2Cookie }
      );
      assert.equal(client2ForbiddenDl.status, 403);

      // Legal sync bridges check
      assert.equal(getGoogleDriveStatus().connected, true);
      assert.equal(
        listUnmatchedAndAllLegalDocuments({}).counts.total >= 4,
        true
      );
      assert.equal(
        getCompanyLegalDossier({ companyId: company1Id }).stats.total,
        3
      );
      assert.equal(
        getClientLegalDossier({ companyId: company1Id }).stats.total,
        3
      );

      // Disconnect Drive
      const discRes = await apiCall(
        baseUrl,
        '/api/admin/google-drive/disconnect',
        { method: 'POST', cookie: adminCookie, body: {} }
      );
      assert.equal(discRes.status, 200);
      assert.equal(discRes.data.status.connected, false);
      assert.equal(driveFixture.revokedTokens.length, 1);

      // 4. SQLite Backups & Restore
      const createBkp = await apiCall(baseUrl, '/api/admin/backups', {
        method: 'POST',
        cookie: adminCookie,
        body: { notes: 'Backup Stage C4' },
      });
      assert.equal(createBkp.status, 201);
      const backupName = createBkp.data.backup.filename;

      const listBkp = await apiCall(baseUrl, '/api/admin/backups', {
        cookie: adminCookie,
      });
      assert.equal(listBkp.status, 200);
      assert.ok(listBkp.data.backups.some((b: any) => b.filename === backupName));
      assert.ok(
        listDatabaseBackups().backups.some((b) => b.filename === backupName)
      );

      const dlBkp = await apiCall(
        baseUrl,
        `/api/admin/backups/${encodeURIComponent(backupName)}/download`,
        { cookie: adminCookie }
      );
      assert.equal(dlBkp.status, 200);
      assert.equal(dlBkp.buffer.subarray(0, 16).toString('ascii'), 'SQLite format 3\0');

      const restoreBkp = await apiCall(
        baseUrl,
        `/api/admin/backups/${encodeURIComponent(backupName)}/restore`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { confirmation: 'RESTAURER' },
        }
      );
      assert.equal(restoreBkp.status, 200);
      assert.equal(restoreBkp.data.ok, true);
      assert.equal(restoreBkp.data.safetyBackup.kind, 'PRE_RESTORE');
    } finally {
      setGoogleOAuthTransportForTests(null);
      setGoogleDriveApiTransportForTests(null);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeAsyncDb({ timeoutMs: 1000 });
    }
  });

  it('2. Refuse proprement les endpoints et services de sauvegarde/restauration SQLite en mode PostgreSQL avec HTTP 501', async () => {
    const directApp = express();
    directApp.use(express.json());
    directApp.use('/api/admin', (req, _res, next) => {
      req.auth = {
        role: 'ADMIN',
        admin: { id: 1, email: 'pg-admin@c4.ma', fullName: 'PG Admin', role: 'ADMIN' },
        sessionId: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      next();
    });
    directApp.use('/api', createAdminToolsRouter());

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

    try {
      process.env.DATABASE_URL = 'postgresql://c4:test@127.0.0.1:5432/smart_compta_dummy';
      process.env.DB_ENGINE = 'postgres';
      resetCachedDbResolution();

      const pgAdapter = await initAsyncDatabase({ engine: 'postgres' });
      assert.equal(pgAdapter.engine, 'postgres');
      assert.equal(getDatabaseDiagnostics().engine, 'postgres');

      // Service-level 501 guards
      assert.throws(
        () => listDatabaseBackups(),
        (err: unknown) => err instanceof BackupServiceError && err.statusCode === 501
      );
      await assert.rejects(
        () => listDatabaseBackupsAsync(),
        (err: unknown) => err instanceof BackupServiceError && err.statusCode === 501
      );
      await assert.rejects(
        () =>
          createDatabaseBackup({
            actorId: 1,
            actorLabel: 'pg-admin',
            ipAddress: null,
          }),
        (err: unknown) => err instanceof BackupServiceError && err.statusCode === 501
      );
      assert.throws(
        () =>
          getBackupForDownload({
            filename: 'dummy.sqlite',
            actorId: 1,
            actorLabel: 'pg-admin',
            ipAddress: null,
          }),
        (err: unknown) => err instanceof BackupServiceError && err.statusCode === 501
      );
      await assert.rejects(
        () =>
          getBackupForDownloadAsync({
            filename: 'dummy.sqlite',
            actorId: 1,
            actorLabel: 'pg-admin',
            ipAddress: null,
          }),
        (err: unknown) => err instanceof BackupServiceError && err.statusCode === 501
      );
      await assert.rejects(
        () =>
          restoreDatabaseBackup({
            filename: 'dummy.sqlite',
            confirmation: 'RESTAURER',
            actorId: 1,
            actorLabel: 'pg-admin',
            ipAddress: null,
          }),
        (err: unknown) => err instanceof BackupServiceError && err.statusCode === 501
      );

      // Route-level HTTP 501 guards across all 5 backup endpoints
      const r1 = await apiCall(directUrl, '/api/admin/backups');
      assert.equal(r1.status, 501);

      const r2 = await apiCall(directUrl, '/api/admin/backups', {
        method: 'POST',
        body: { notes: 'PG test' },
      });
      assert.equal(r2.status, 501);

      const r3 = await apiCall(directUrl, '/api/admin/backups/sample.sqlite/download');
      assert.equal(r3.status, 501);

      const r4 = await apiCall(directUrl, '/api/admin/backups/sample.sqlite/restore', {
        method: 'POST',
        body: { confirmation: 'RESTAURER' },
      });
      assert.equal(r4.status, 501);

      const uploadForm = new FormData();
      uploadForm.append('confirmation', 'RESTAURER');
      uploadForm.append(
        'file',
        toBlob(Buffer.from('dummy', 'utf8'), 'application/octet-stream'),
        'sample.sqlite'
      );
      const r5 = await apiCall(directUrl, '/api/admin/backups/restore-upload', {
        method: 'POST',
        formData: uploadForm,
      });
      assert.equal(r5.status, 501);
    } finally {
      await closeAsyncDb({ timeoutMs: 1000 });
      delete process.env.DATABASE_URL;
      delete process.env.DB_ENGINE;
      resetCachedDbResolution();
      await new Promise<void>((resolve) => directServer.close(() => resolve()));
    }
  });

  it('3. Retourne HTTP 503 sur DatabaseBusyError pour les routes dashboard, adminTools et legalDossier', async () => {
    const busyDir = path.join(tempDir, 'busy-503-dir');
    fs.mkdirSync(busyDir, { recursive: true });
    const dbPath = path.join(busyDir, 'c4-busy-503.sqlite');
    process.env.DATA_DIR = busyDir;
    process.env.DB_PATH = dbPath;
    process.env.GOOGLE_CLIENT_ID = 'c4-503-client.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'c4-503-secret';
    process.env.DRIVE_TOKEN_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString('hex');
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    const adapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    });

    // Seed one valid SQLite backup file BEFORE shutting down so download/restore hit DB-busy path
    const seededBackup = await createDatabaseBackup({
      actorId: null,
      actorLabel: 'seed-503',
      ipAddress: null,
    });

    const directApp = express();
    directApp.use(express.json());
    directApp.use('/api/admin', (req, _res, next) => {
      req.auth = {
        role: 'ADMIN',
        admin: { id: 1, email: 'admin@503.ma', fullName: 'Admin', role: 'ADMIN' },
        sessionId: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      next();
    });
    directApp.use('/api/client', (req, _res, next) => {
      req.auth = {
        role: 'CLIENT',
        companyId: 1,
        client: {
          id: 1,
          companyName: 'Test C4',
          ifNumber: '99112244',
          legalForm: 'SARL',
          iceNumber: null,
          rcNumber: null,
          cnssNumber: null,
          address: null,
          city: 'Casablanca',
          phone: null,
          email: null,
          mainActivity: null,
          taxRegime: null,
          status: 'ACTIVE',
          createdAt: new Date().toISOString(),
          lastLoginAt: null,
          role: 'CLIENT',
        },
        sessionId: 2,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      next();
    });
    directApp.use('/api', createDashboardRouter());
    directApp.use('/api', createAdminToolsRouter());
    directApp.use('/api', createLegalDossierRouter());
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

      const checks: Array<{ label: string; run: () => Promise<{ status: number; data: any }> }> = [
        { label: 'GET /api/admin/dashboard', run: () => apiCall(directUrl, '/api/admin/dashboard') },
        { label: 'GET /api/client/overview', run: () => apiCall(directUrl, '/api/client/overview') },
        { label: 'GET /api/admin/settings/overview', run: () => apiCall(directUrl, '/api/admin/settings/overview') },
        { label: 'GET /api/admin/exports/clients.csv', run: () => apiCall(directUrl, '/api/admin/exports/clients.csv') },
        { label: 'GET /api/admin/exports/quotations.csv', run: () => apiCall(directUrl, '/api/admin/exports/quotations.csv') },
        { label: 'GET /api/admin/exports/invoices.csv', run: () => apiCall(directUrl, '/api/admin/exports/invoices.csv') },
        { label: 'GET /api/admin/exports/payments.csv', run: () => apiCall(directUrl, '/api/admin/exports/payments.csv') },
        { label: 'GET /api/admin/exports/expenses.csv', run: () => apiCall(directUrl, '/api/admin/exports/expenses.csv') },
        { label: 'GET /api/admin/exports/cash-movements.csv', run: () => apiCall(directUrl, '/api/admin/exports/cash-movements.csv') },
        { label: 'GET /api/admin/exports/audit-logs.csv', run: () => apiCall(directUrl, '/api/admin/exports/audit-logs.csv') },
        { label: 'GET /api/admin/backups', run: () => apiCall(directUrl, '/api/admin/backups') },
        { label: 'POST /api/admin/backups', run: () => apiCall(directUrl, '/api/admin/backups', { method: 'POST', body: {} }) },
        {
          label: 'GET /api/admin/backups/:filename/download',
          run: () =>
            apiCall(
              directUrl,
              `/api/admin/backups/${encodeURIComponent(seededBackup.filename)}/download`
            ),
        },
        {
          label: 'POST /api/admin/backups/:filename/restore',
          run: () =>
            apiCall(
              directUrl,
              `/api/admin/backups/${encodeURIComponent(seededBackup.filename)}/restore`,
              { method: 'POST', body: { confirmation: 'RESTAURER' } }
            ),
        },
        { label: 'GET /api/admin/google-drive/status', run: () => apiCall(directUrl, '/api/admin/google-drive/status') },
        {
          label: 'POST /api/admin/google-drive/oauth/start',
          run: () =>
            apiCall(directUrl, '/api/admin/google-drive/oauth/start', {
              method: 'POST',
              body: {},
            }),
        },
        {
          label: 'GET /api/admin/google-drive/oauth/callback',
          run: () =>
            apiCall(
              directUrl,
              '/api/admin/google-drive/oauth/callback?code=abc&state=xyz'
            ),
        },
        {
          label: 'POST /api/admin/google-drive/config',
          run: () =>
            apiCall(directUrl, '/api/admin/google-drive/config', {
              method: 'POST',
              body: { rootFolderId: 'folder_503_check' },
            }),
        },
        {
          label: 'POST /api/admin/google-drive/disconnect',
          run: () =>
            apiCall(directUrl, '/api/admin/google-drive/disconnect', {
              method: 'POST',
              body: {},
            }),
        },
        {
          label: 'POST /api/admin/legal-dossier/sync',
          run: () =>
            apiCall(directUrl, '/api/admin/legal-dossier/sync', {
              method: 'POST',
              body: {},
            }),
        },
        { label: 'GET /api/admin/legal-dossier/documents', run: () => apiCall(directUrl, '/api/admin/legal-dossier/documents') },
        {
          label: 'PATCH /api/admin/legal-dossier/documents/1',
          run: () =>
            apiCall(directUrl, '/api/admin/legal-dossier/documents/1', {
              method: 'PATCH',
              body: { title: 'Test 503' },
            }),
        },
        {
          label: 'GET /api/admin/legal-dossier/documents/1/download',
          run: () => apiCall(directUrl, '/api/admin/legal-dossier/documents/1/download'),
        },
        {
          label: 'GET /api/admin/companies/1/legal-dossier',
          run: () => apiCall(directUrl, '/api/admin/companies/1/legal-dossier'),
        },
        {
          label: 'POST /api/admin/companies/1/legal-dossier/aliases',
          run: () =>
            apiCall(directUrl, '/api/admin/companies/1/legal-dossier/aliases', {
              method: 'POST',
              body: { aliasText: 'ALIAS_503' },
            }),
        },
        {
          label: 'DELETE /api/admin/companies/1/legal-dossier/aliases/1',
          run: () =>
            apiCall(directUrl, '/api/admin/companies/1/legal-dossier/aliases/1', {
              method: 'DELETE',
            }),
        },
        { label: 'GET /api/client/legal-dossier', run: () => apiCall(directUrl, '/api/client/legal-dossier') },
        {
          label: 'GET /api/client/legal-dossier/documents/1/download',
          run: () => apiCall(directUrl, '/api/client/legal-dossier/documents/1/download'),
        },
      ];

      for (const check of checks) {
        const res = await check.run();
        assert.equal(
          res.status,
          503,
          `Expected 503 on ${check.label}, got ${res.status}: ${JSON.stringify(res.data)}`
        );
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

  it('4. Vérifie la compatibilité native Node.js 22 (sans tsx) sur tous les modules Stage C4', () => {
    const checkScript = `
      import './backend/src/services/googleDriveAuth.service.ts';
      import './backend/src/services/legalDossier.service.ts';
      import './backend/src/services/dashboard.service.ts';
      import './backend/src/services/csvExport.service.ts';
      import './backend/src/services/backup.service.ts';
      import './backend/src/routes/dashboard.routes.ts';
      import './backend/src/routes/adminTools.routes.ts';
      import './backend/src/routes/legalDossier.routes.ts';
      console.log('STAGE_C4_NODE22_OK');
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', checkScript],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.ok(output.includes('STAGE_C4_NODE22_OK'));
  });

  const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  it(
    '5. Teste Stage C4 complet sur un schéma PostgreSQL 16 isolé (si TEST_POSTGRES_URL est fourni)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `test_step_c4_${crypto.randomBytes(6).toString('hex')}`;
      const pgDataDir = path.join(tempDir, 'pg-c4-data');
      const rootFolderId = 'drive_root_pg_c4_2026';
      fs.mkdirSync(pgDataDir, { recursive: true });
      process.env.DATA_DIR = pgDataDir;
      process.env.GOOGLE_CLIENT_ID = 'pg-c4-client.apps.googleusercontent.com';
      process.env.GOOGLE_CLIENT_SECRET = 'pg-c4-secret';
      process.env.DRIVE_TOKEN_ENCRYPTION_KEY = crypto
        .randomBytes(32)
        .toString('hex');
      process.env.GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID = rootFolderId;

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

          createMockDriveFixture(rootFolderId);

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
              email: 'pg-c4@smartcompta.ma',
              fullName: 'PG C4 Admin',
              password: 'PgC4Password2026!',
            },
          });
          assert.equal(boot.status, 201);
          const adminCookie = boot.cookie;

          const comp = await apiCall(baseUrl, '/api/admin/clients', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              companyName: 'ATLAS C4 SARL',
              legalForm: 'SARL',
              ifNumber: '95001122',
            },
          });
          assert.equal(comp.status, 201);
          const companyId = comp.data.company.id;

          const cLogin = await apiCall(baseUrl, '/api/auth/client/login', {
            method: 'POST',
            body: {
              ifNumber: '95001122',
              accessCode: comp.data.generatedAccessCode,
            },
          });
          assert.equal(cLogin.status, 200);
          const clientCookie = cLogin.cookie;

          // Admin Dashboard + Client Overview + Settings Overview + CSV Exports
          const dash = await apiCall(baseUrl, '/api/admin/dashboard', {
            cookie: adminCookie,
          });
          assert.equal(dash.status, 200);
          assert.equal(dash.data.totalClients, 1);

          const cOv = await apiCall(baseUrl, '/api/client/overview', {
            cookie: clientCookie,
          });
          assert.equal(cOv.status, 200);
          assert.equal(cOv.data.company.id, companyId);

          const sOv = await apiCall(baseUrl, '/api/admin/settings/overview', {
            cookie: adminCookie,
          });
          assert.equal(sOv.status, 200);

          const csvClients = await apiCall(
            baseUrl,
            '/api/admin/exports/clients.csv',
            { cookie: adminCookie }
          );
          assert.equal(csvClients.status, 200);
          assert.ok(csvClients.buffer.toString('utf8').includes('ATLAS C4 SARL'));

          const csvAudit = await apiCall(
            baseUrl,
            '/api/admin/exports/audit-logs.csv?search=CSV_EXPORT',
            { cookie: adminCookie }
          );
          assert.equal(csvAudit.status, 200);

          // Google Drive OAuth + Legal Dossier on PG 16
          const startOAuth = await apiCall(
            baseUrl,
            '/api/admin/google-drive/oauth/start',
            { method: 'POST', cookie: adminCookie, body: {} }
          );
          assert.equal(startOAuth.status, 200);
          const state =
            new URL(startOAuth.data.authorizationUrl).searchParams.get('state') ||
            '';
          const cb = await apiCall(
            baseUrl,
            `/api/admin/google-drive/oauth/callback?code=pg-code&state=${encodeURIComponent(state)}`,
            { cookie: adminCookie }
          );
          assert.equal(cb.status, 302);

          const syncRes = await apiCall(baseUrl, '/api/admin/legal-dossier/sync', {
            method: 'POST',
            cookie: adminCookie,
            body: {},
          });
          assert.equal(syncRes.status, 200);
          assert.equal(syncRes.data.matchedCount, 1);

          const cLegal = await apiCall(baseUrl, '/api/client/legal-dossier', {
            cookie: clientCookie,
          });
          assert.equal(cLegal.status, 200);
          assert.equal(cLegal.data.stats.total, 1);

          // Backups return 501 on PG 16
          const pgBkpList = await apiCall(baseUrl, '/api/admin/backups', {
            cookie: adminCookie,
          });
          assert.equal(pgBkpList.status, 501);
        } finally {
          setGoogleOAuthTransportForTests(null);
          setGoogleDriveApiTransportForTests(null);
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
