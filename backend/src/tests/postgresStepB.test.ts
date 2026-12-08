import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createApiApp } from '../app.ts';
import { getAppConfig, resetCachedDbResolution } from '../config/env.ts';
import {
  closeAsyncDb,
  closeDb,
  getAsyncDb,
  getDb,
  hasActiveDatabaseWork,
  initAsyncDatabase,
  initDatabase,
  isDatabasePhysicallyClosed,
} from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { runPgMigrations } from '../database/migrations-pg/index.ts';
import { PostgresDbAdapter } from '../database/pgPool.ts';
import { SqliteDbAdapter } from '../database/sqliteAdapter.ts';
import {
  DatabaseBusyError,
  DatabaseShutdownTimeoutError,
} from '../database/types.ts';
import {
  getRecentAuditLogs,
  recordAuditLog,
  recordAuditLogAsync,
} from '../services/audit.service.ts';
import {
  generateAccessCode,
  hashSecret,
  purgeExpiredSessions,
} from '../services/auth.service.ts';
import {
  getBusinessSettings,
  updateBusinessSettingsAsync,
  updateSecuritySettingsAsync,
} from '../services/settings.service.ts';
import { createAdminToolsRouter } from '../routes/adminTools.routes.ts';
import { createCatalogRouter } from '../routes/catalog.routes.ts';
import {
  executeGracefulShutdown,
  registerShutdownSignalHandlers,
} from '../utils/gracefulShutdown.ts';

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
    bearer?: string;
    csrf?: boolean;
  } = {}
): Promise<{ status: number; data: any; cookie: string; headers: Headers }> {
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
  if (options.bearer) {
    headers['Authorization'] = `Bearer ${options.bearer}`;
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
    headers: res.headers,
  };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('SMART COMPTA — Étape B : Auth/Sessions/Audit/Settings async, cycle de vie & arrêt différé', () => {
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-b-'));
  });

  after(async () => {
    try {
      await closeAsyncDb({ timeoutMs: 1000 });
    } catch {
      // Ignore cleanup error if already closed
    }
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetCachedDbResolution();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Couvre les routes HTTP Stage B (health, bootstrap, admin/client login, /me, logout, settings, audit-logs) et ponts sync SQLite', async () => {
    const dbPath = path.join(tempDir, 'http-sqlite.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const syncDb = initDatabase(dbPath);
    runMigrations(syncDb);

    const app = createApiApp({ loginMaxAttempts: 25, loginWindowMs: 60_000 });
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
      const health = await apiCall(baseUrl, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.status, 'ok');

      const statusBefore = await apiCall(baseUrl, '/api/auth/status');
      assert.equal(statusBefore.status, 200);
      assert.equal(statusBefore.data.requiresBootstrap, true);

      const bootstrap = await apiCall(baseUrl, '/api/auth/bootstrap', {
        method: 'POST',
        body: {
          email: 'cabinet@stageb.ma',
          fullName: 'Expert Stage B',
          password: 'StageBPassword2026!',
        },
      });
      assert.equal(bootstrap.status, 201);
      assert.equal(bootstrap.data.role, 'ADMIN');
      assert.ok(bootstrap.cookie.includes('smart_compta_session='));

      const secondBootstrap = await apiCall(baseUrl, '/api/auth/bootstrap', {
        method: 'POST',
        body: {
          email: 'other@stageb.ma',
          fullName: 'Other',
          password: 'StageBPassword2026!',
        },
      });
      assert.equal(secondBootstrap.status, 403);

      const statusAfter = await apiCall(baseUrl, '/api/auth/status');
      assert.equal(statusAfter.status, 200);
      assert.equal(statusAfter.data.requiresBootstrap, false);

      const badAdminLogin = await apiCall(baseUrl, '/api/auth/admin/login', {
        method: 'POST',
        body: { email: 'cabinet@stageb.ma', password: 'WrongPassword!' },
      });
      assert.equal(badAdminLogin.status, 401);

      const adminLogin = await apiCall(baseUrl, '/api/auth/admin/login', {
        method: 'POST',
        body: { email: 'cabinet@stageb.ma', password: 'StageBPassword2026!' },
      });
      assert.equal(adminLogin.status, 200);
      assert.equal(adminLogin.data.role, 'ADMIN');
      const adminCookie = adminLogin.cookie;
      assert.ok(adminCookie);

      // Seed active & suspended companies via async adapter
      const adapter = await getAsyncDb();
      const activeCode = generateAccessCode();
      const suspendedCode = generateAccessCode();
      const activeHash = await hashSecret(activeCode);
      const suspendedHash = await hashSecret(suspendedCode);

      await adapter.execute(
        `INSERT INTO companies (company_name, legal_form, if_number, status, access_code_hash)
         VALUES (?, 'SARL', ?, 'ACTIVE', ?)`,
        ['ALPHA STAGE B SARL', '81001122', activeHash]
      );
      await adapter.execute(
        `INSERT INTO companies (company_name, legal_form, if_number, status, access_code_hash)
         VALUES (?, 'SARL', ?, 'SUSPENDED', ?)`,
        ['SUSPENDUE STAGE B SARL', '81009988', suspendedHash]
      );

      const badClient = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: { ifNumber: '81001122', accessCode: 'INVALID-CODE' },
      });
      assert.equal(badClient.status, 401);

      const suspendedClient = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: { ifNumber: '81009988', accessCode: suspendedCode },
      });
      assert.equal(suspendedClient.status, 403);

      const clientLogin = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: { ifNumber: '81001122', accessCode: activeCode },
      });
      assert.equal(clientLogin.status, 200);
      assert.equal(clientLogin.data.role, 'CLIENT');
      assert.equal(clientLogin.data.user.companyName, 'ALPHA STAGE B SARL');
      const clientCookie = clientLogin.cookie;
      const clientRawToken = decodeURIComponent(
        clientCookie.slice(clientCookie.indexOf('=') + 1)
      );

      // /me checks: unauthenticated, cookie admin, cookie client, bearer client
      const meAnon = await apiCall(baseUrl, '/api/auth/me');
      assert.equal(meAnon.status, 401);

      const meAdmin = await apiCall(baseUrl, '/api/auth/me', {
        cookie: adminCookie,
      });
      assert.equal(meAdmin.status, 200);
      assert.equal(meAdmin.data.role, 'ADMIN');
      assert.equal(meAdmin.data.user.email, 'cabinet@stageb.ma');

      const meClient = await apiCall(baseUrl, '/api/auth/me', {
        cookie: clientCookie,
      });
      assert.equal(meClient.status, 200);
      assert.equal(meClient.data.role, 'CLIENT');

      const meBearer = await apiCall(baseUrl, '/api/auth/me', {
        bearer: clientRawToken,
      });
      assert.equal(meBearer.status, 200);
      assert.equal(meBearer.data.user.ifNumber, '81001122');

      // Settings routes (RBAC + persistence)
      const clientBusinessForbidden = await apiCall(
        baseUrl,
        '/api/admin/settings/business',
        { cookie: clientCookie }
      );
      assert.equal(clientBusinessForbidden.status, 403);

      const putBusiness = await apiCall(
        baseUrl,
        '/api/admin/settings/business',
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            cabinetName: 'CABINET STAGE B',
            city: 'Rabat',
            currency: 'MAD',
            timezone: 'Africa/Casablanca',
            defaultTvaRate: 20,
            quotationPrefix: 'DEV',
            quotationValidityDays: 45,
          },
        }
      );
      assert.equal(putBusiness.status, 200);
      assert.equal(putBusiness.data.settings.cabinetName, 'CABINET STAGE B');
      assert.equal(putBusiness.data.settings.quotationValidityDays, 45);

      const getBusiness = await apiCall(
        baseUrl,
        '/api/admin/settings/business',
        { cookie: adminCookie }
      );
      assert.equal(getBusiness.status, 200);
      assert.equal(getBusiness.data.settings.city, 'Rabat');

      const putSecurity = await apiCall(
        baseUrl,
        '/api/admin/settings/security',
        {
          method: 'PUT',
          cookie: adminCookie,
          body: { sessionTtlHours: 24 },
        }
      );
      assert.equal(putSecurity.status, 200);
      assert.equal(putSecurity.data.security.sessionTtlHours, 24);

      const overview = await apiCall(baseUrl, '/api/admin/settings/overview', {
        cookie: adminCookie,
      });
      assert.equal(overview.status, 200);
      assert.equal(overview.data.business.cabinetName, 'CABINET STAGE B');
      assert.equal(overview.data.security.sessionTtlHours, 24);
      assert.ok(Array.isArray(overview.data.expenseCategories));

      // Synchronous bridges see the exact same SQLite state (no loss, no duplication)
      assert.equal(getBusinessSettings().cabinetName, 'CABINET STAGE B');
      recordAuditLog({
        actorRole: 'SYSTEM',
        actorLabel: 'sync-bridge-test',
        action: 'SYNC_BRIDGE_MARKER',
      });

      // Logout revokes session immediately and writes LOGOUT audit
      const logoutRes = await apiCall(baseUrl, '/api/auth/logout', {
        method: 'POST',
        cookie: clientCookie,
      });
      assert.equal(logoutRes.status, 200);
      assert.equal(logoutRes.data.ok, true);

      const meAfterLogout = await apiCall(baseUrl, '/api/auth/me', {
        cookie: clientCookie,
      });
      assert.equal(meAfterLogout.status, 401);

      // Audit logs endpoint returns both async and sync-bridge entries
      const auditRes = await apiCall(baseUrl, '/api/admin/audit-logs?limit=50', {
        cookie: adminCookie,
      });
      assert.equal(auditRes.status, 200);
      const actions = auditRes.data.logs.map((l: any) => l.action);
      for (const expectedAction of [
        'ADMIN_BOOTSTRAP',
        'ADMIN_LOGIN_FAILED',
        'ADMIN_LOGIN_SUCCESS',
        'CLIENT_LOGIN_SUCCESS',
        'SETTINGS_UPDATE',
        'SETTINGS_SECURITY_UPDATE',
        'SYNC_BRIDGE_MARKER',
        'LOGOUT',
      ]) {
        assert.ok(
          actions.includes(expectedAction),
          `Action attendue absente: ${expectedAction}`
        );
      }
      assert.equal(
        actions.filter((a: string) => a === 'SYNC_BRIDGE_MARKER').length,
        1
      );
      assert.ok(getRecentAuditLogs(20).length > 0);

      // purgeExpiredSessions deletes only expired sessions
      await adapter.execute(
        `INSERT INTO sessions (token_hash, role, admin_id, company_id, expires_at)
         VALUES (?, 'ADMIN', 1, NULL, ?)`,
        [
          crypto.createHash('sha256').update('expired-token-test').digest('hex'),
          new Date(Date.now() - 60_000).toISOString(),
        ]
      );
      const purgedCount = await purgeExpiredSessions();
      assert.equal(purgedCount, 1);
      const stillValidAdmin = await apiCall(baseUrl, '/api/auth/me', {
        cookie: adminCookie,
      });
      assert.equal(stillValidAdmin.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeAsyncDb({ timeoutMs: 1000 });
    }
  });

  it('2. Protège contre fermeture/remplacement pendant transaction concurrente, invalide sur changement de chemin et gère les erreurs async Express', async () => {
    const dbPath1 = path.join(tempDir, 'conc-1.sqlite');
    const dbPath2 = path.join(tempDir, 'conc-2.sqlite');
    process.env.DB_PATH = dbPath1;
    resetCachedDbResolution();

    const db1 = initDatabase(dbPath1);
    runMigrations(db1);
    const adapter1 = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath1,
    });

    // Same path initDatabase is a no-op and preserves adapter1
    assert.equal(initDatabase(dbPath1), db1);
    assert.equal(await getAsyncDb(), adapter1);

    const hold = createDeferred();
    const entered = createDeferred();

    const txPromise = adapter1.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO audit_logs (actor_role, actor_label, action) VALUES ('SYSTEM', 'conc', 'TX_ACTIVE')`
      );
      entered.resolve();
      await hold.promise;
    });

    await entered.promise;

    // Outside AsyncLocalStorage context: closeDb() & initDatabase(otherPath) must refuse!
    assert.equal(hasActiveDatabaseWork(), true);
    assert.throws(() => closeDb(), DatabaseBusyError);
    assert.throws(() => initDatabase(dbPath2), DatabaseBusyError);
    assert.equal(db1.open, true);

    hold.resolve();
    await txPromise;
    assert.equal(hasActiveDatabaseWork(), false);

    // Switching path when idle invalidates adapter1 cleanly and opens db2
    const db2 = initDatabase(dbPath2);
    runMigrations(db2);
    assert.equal(db1.open, false);
    assert.equal(await adapter1.ping(), false);
    await assert.rejects(
      () => adapter1.queryOne('SELECT 1 AS ok'),
      /Adaptateur SQLite fermé/
    );

    const adapter2 = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath2,
    });
    assert.notEqual(adapter2, adapter1);
    assert.equal(await adapter2.ping(), true);

    // Reopen test + Express async error middleware test (closingPromise active returns 503 / 500 JSON)
    await closeAsyncDb({ timeoutMs: 1000 });
    assert.equal(db2.open, false);

    const reopenedAdapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath2,
    });
    assert.equal(await reopenedAdapter.ping(), true);

    // Start API and close DB underneath to confirm Express async error handler returns JSON 503/500 cleanly without hanging
    const app = createApiApp();
    let errServer!: Server;
    let errUrl = '';
    await new Promise<void>((resolve) => {
      errServer = app.listen(0, '127.0.0.1', () => {
        const addr = errServer.address();
        if (addr && typeof addr === 'object') {
          errUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    try {
      await closeAsyncDb({ timeoutMs: 1000 });
      // Force DB_PATH to invalid path to trigger async error during getAuthStatus
      process.env.DB_PATH = path.join(tempDir, 'non-existent-dir', '\0bad.sqlite');
      resetCachedDbResolution();
      const errRes = await apiCall(errUrl, '/api/auth/status');
      assert.equal(errRes.status, 500);
      assert.equal(typeof errRes.data.error, 'string');
    } finally {
      process.env.DB_PATH = dbPath2;
      resetCachedDbResolution();
      await new Promise<void>((resolve) => errServer.close(() => resolve()));
      try {
        await closeAsyncDb({ timeoutMs: 1000 });
      } catch {
        // Ignore cleanup error
      }
    }
  });

  it('3. Exécute une fermeture ordonnée unique (exitCode=0 sain, exitCode=1 si échec HTTP, zéro double fermeture)', async () => {
    const dbPath = path.join(tempDir, 'shutdown-basic.sqlite');
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    await initAsyncDatabase({ engine: 'sqlite', customDbPath: dbPath });

    let closeCalls = 0;
    const origClose = db.close.bind(db);
    db.close = (() => {
      closeCalls += 1;
      return origClose();
    }) as typeof db.close;

    const okServer = http.createServer((_req, res) => {
      res.end('ok');
    });
    await new Promise<void>((resolve) =>
      okServer.listen(0, '127.0.0.1', () => resolve())
    );

    const okExits: number[] = [];
    const [code1, code2] = await Promise.all([
      executeGracefulShutdown({
        httpServer: okServer,
        closeDatabase: (opts) => closeAsyncDb(opts),
        isDbBusy: () => hasActiveDatabaseWork(),
        isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
        httpTimeoutMs: 500,
        dbTimeoutMs: 500,
        failsafeTimeoutMs: 2000,
        onExit: (code) => okExits.push(code),
      }),
      closeAsyncDb({ timeoutMs: 500 }),
    ]);

    assert.equal(code1, 0);
    assert.equal(code2, undefined);
    assert.deepEqual(okExits, [0]);
    assert.equal(closeCalls, 1);
    assert.equal(db.open, false);
    assert.equal(isDatabasePhysicallyClosed(), true);

    // HTTP failure must result in exitCode = 1 even if DB closes cleanly
    const db2 = initDatabase(dbPath);
    await initAsyncDatabase({ engine: 'sqlite', customDbPath: dbPath });
    const failingExits: number[] = [];
    const failingHttpServer = {
      listening: true,
      close(cb?: (err?: Error) => void) {
        if (cb) cb(new Error('forced http close error'));
      },
    };

    const failCode = await executeGracefulShutdown({
      httpServer: failingHttpServer,
      closeDatabase: (opts) => closeAsyncDb(opts),
      isDbBusy: () => hasActiveDatabaseWork(),
      isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
      httpTimeoutMs: 200,
      dbTimeoutMs: 200,
      failsafeTimeoutMs: 2000,
      onExit: (code) => failingExits.push(code),
      logger: { error: () => {}, warn: () => {} },
    });

    assert.equal(failCode, 1);
    assert.deepEqual(failingExits, [1]);
    assert.equal(db2.open, false);
    assert.equal(isDatabasePhysicallyClosed(), true);
  });

  it('4. Maintient une transaction active pendant 6200 ms (> failsafe 6000 ms) : zéro arrêt prématuré, zéro fermeture brutale, fermeture unique après COMMIT et exitCode=1', async () => {
    const dbPath = path.join(tempDir, 'long-tx-6200ms.sqlite');
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    const adapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    });

    let closeCalls = 0;
    const origClose = db.close.bind(db);
    db.close = (() => {
      closeCalls += 1;
      return origClose();
    }) as typeof db.close;

    const httpServer = http.createServer((_req, res) => {
      res.end('ok');
    });
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => resolve())
    );

    const txEntered = createDeferred();
    const txHold = createDeferred();

    const txPromise = adapter.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO audit_logs (actor_role, actor_label, action) VALUES ('SYSTEM', 'tx-6200', 'START_6200')`
      );
      txEntered.resolve();
      await txHold.promise;
      // Execute a second statement inside the active tx after timeout/failsafe elapsed
      await tx.execute(
        `INSERT INTO audit_logs (actor_role, actor_label, action) VALUES ('SYSTEM', 'tx-6200', 'COMMIT_6200')`
      );
      return 'committed-6200';
    });

    await txEntered.promise;

    const exitCalls: number[] = [];
    const warnings: unknown[] = [];
    const errors: unknown[] = [];
    const shutdownPromise = executeGracefulShutdown({
      httpServer,
      closeDatabase: (opts) => closeAsyncDb(opts),
      isDbBusy: () => hasActiveDatabaseWork(),
      isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
      httpTimeoutMs: 150,
      dbTimeoutMs: 150,
      failsafeTimeoutMs: 6000,
      onExit: (code) => exitCalls.push(code),
      logger: {
        error: (...args: unknown[]) => errors.push(args),
        warn: (...args: unknown[]) => warnings.push(args),
      },
    });

    // Wait past dbTimeoutMs (150ms) and verify process is alive, DB is open, and new external queries are blocked
    await sleep(300);
    assert.equal(exitCalls.length, 0);
    assert.equal(db.open, true);
    assert.equal(isDatabasePhysicallyClosed(), false);
    assert.equal(closeCalls, 0);
    assert.equal(hasActiveDatabaseWork(), true);
    await assert.rejects(
      () => getAsyncDb(),
      (err) => err instanceof DatabaseBusyError
    );
    await assert.rejects(
      () => adapter.queryOne('SELECT 1 AS ok'),
      /en cours de fermeture/
    );
    assert.throws(() => closeDb(), DatabaseBusyError);

    // Wait past failsafeTimeoutMs (6000ms) while transaction is STILL active
    await sleep(5900); // total ~6200 ms since shutdown start

    // Guarantee 1 & 2: process NOT exited and DB STILL open even past 6000 ms failsafe
    assert.equal(
      exitCalls.length,
      0,
      'Le failsafe 6000 ms ne doit jamais terminer le processus pendant une transaction active'
    );
    assert.equal(
      db.open,
      true,
      'La DB doit rester ouverte pendant la transaction active'
    );
    assert.equal(isDatabasePhysicallyClosed(), false);
    assert.equal(closeCalls, 0);
    assert.ok(warnings.length >= 1);
    assert.ok(errors.length >= 1);

    // Release the transaction -> executes COMMIT -> deferred close fires ONCE -> exitCode=1
    txHold.resolve();
    const [txResult, finalExitCode] = await Promise.all([
      txPromise,
      shutdownPromise,
    ]);

    assert.equal(txResult, 'committed-6200');
    // Guarantee 3: DB closes exactly once after COMMIT
    assert.equal(db.open, false);
    assert.equal(isDatabasePhysicallyClosed(), true);
    assert.equal(closeCalls, 1);
    // Guarantee 4: process terminates with exitCode=1 strictly after real DB closure
    assert.equal(finalExitCode, 1);
    assert.deepEqual(exitCalls, [1]);

    // Calling closeAsyncDb again or verifying reopened DB confirms zero data loss and single close
    await closeAsyncDb({ timeoutMs: 500 });
    assert.equal(closeCalls, 1);

    const reopened = initDatabase(dbPath);
    const committedRows = reopened
      .prepare(
        `SELECT action FROM audit_logs WHERE actor_label = 'tx-6200' ORDER BY id ASC`
      )
      .all() as Array<{ action: string }>;
    assert.deepEqual(
      committedRows.map((r) => r.action),
      ['START_6200', 'COMMIT_6200']
    );
    closeDb();
  });

  it('5. DB inactive mais closeDatabase bloquée au-delà de 6000 ms : onExit bloqué jusqu’à fermeture physique confirmée, puis appelé une seule fois (exitCode=1)', async () => {
    const dbPath = path.join(tempDir, 'idle-blocked-close-6200ms.sqlite');
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    });

    assert.equal(hasActiveDatabaseWork(), false);
    assert.equal(isDatabasePhysicallyClosed(), false);
    assert.equal(db.open, true);

    let closeCalls = 0;
    const origClose = db.close.bind(db);
    db.close = (() => {
      closeCalls += 1;
      return origClose();
    }) as typeof db.close;

    const httpServer = http.createServer((_req, res) => {
      res.end('ok');
    });
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => resolve())
    );

    const closeEntered = createDeferred();
    const closeHold = createDeferred();
    const exitCalls: number[] = [];
    const errors: unknown[] = [];

    const shutdownPromise = executeGracefulShutdown({
      httpServer,
      closeDatabase: async (opts) => {
        closeEntered.resolve();
        await closeHold.promise;
        await closeAsyncDb(opts);
      },
      isDbBusy: () => hasActiveDatabaseWork(),
      isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
      httpTimeoutMs: 150,
      dbTimeoutMs: 150,
      failsafeTimeoutMs: 6000,
      onExit: (code) => exitCalls.push(code),
      logger: {
        error: (...args: unknown[]) => errors.push(args),
        warn: () => {},
      },
    });

    await closeEntered.promise;

    // Wait past failsafeTimeoutMs (6000 ms) while DB is IDLE (isDbBusy() === false) but physical close is NOT confirmed
    await sleep(6150);

    assert.equal(hasActiveDatabaseWork(), false);
    assert.equal(isDatabasePhysicallyClosed(), false);
    assert.equal(db.open, true);
    assert.equal(closeCalls, 0);
    assert.equal(
      exitCalls.length,
      0,
      'onExit ne doit jamais être appelé avant confirmation de fermeture physique même si isDbBusy() === false'
    );
    assert.ok(
      errors.length >= 1,
      'Le failsafe doit journaliser explicitement que la fermeture physique DB n’est pas confirmée'
    );

    // Unblock closeDatabase -> executes physical SQLite close -> confirms closure -> calls onExit(1) once
    closeHold.resolve();
    const finalExitCode = await shutdownPromise;

    assert.equal(db.open, false);
    assert.equal(isDatabasePhysicallyClosed(), true);
    assert.equal(closeCalls, 1);
    assert.equal(finalExitCode, 1);
    assert.deepEqual(exitCalls, [1]);
  });

  it('6. Deux signaux SIGTERM successifs pendant une transaction active > 6200 ms (sous-processus Node.js réel avec process.on) : aucune terminaison prématurée, aucune deuxième fermeture DB', async () => {
    const dbPath = path.join(tempDir, 'child-double-sigterm.sqlite');
    const childScript = `
      import http from 'node:http';
      import { initDatabase, initAsyncDatabase, closeAsyncDb, hasActiveDatabaseWork, isDatabasePhysicallyClosed } from './backend/src/database/connection.ts';
      import { runMigrations } from './backend/src/database/migrations/index.ts';
      import { executeGracefulShutdown, registerShutdownSignalHandlers } from './backend/src/utils/gracefulShutdown.ts';

      const dbPath = process.env.CHILD_DB_PATH;
      const db = initDatabase(dbPath);
      runMigrations(db);
      const adapter = await initAsyncDatabase({ engine: 'sqlite', customDbPath: dbPath });

      let closeCalls = 0;
      const origClose = db.close.bind(db);
      db.close = () => {
        closeCalls += 1;
        return origClose();
      };

      const httpServer = http.createServer((_req, res) => res.end('ok'));
      await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));

      let shutdownPromise = null;
      let shutdownStarts = 0;
      const triggerShutdown = () => {
        if (shutdownPromise) {
          console.log('CHILD_SIGNAL_IGNORED_ACTIVE_SHUTDOWN');
          return shutdownPromise;
        }
        shutdownStarts += 1;
        shutdownPromise = executeGracefulShutdown({
          httpServer,
          closeDatabase: (opts) => closeAsyncDb(opts),
          isDbBusy: () => hasActiveDatabaseWork(),
          isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
          httpTimeoutMs: 150,
          dbTimeoutMs: 150,
          failsafeTimeoutMs: 6000,
          onExit: (code) => {
            console.log('CHILD_ON_EXIT:' + code + ':DB_CLOSED:' + isDatabasePhysicallyClosed() + ':CLOSE_CALLS:' + closeCalls + ':STARTS:' + shutdownStarts);
            process.exit(code);
          },
        });
        return shutdownPromise;
      };

      registerShutdownSignalHandlers(() => triggerShutdown());

      await adapter.transaction(async (tx) => {
        await tx.execute("INSERT INTO audit_logs (actor_role, actor_label, action) VALUES ('SYSTEM', 'child-2sig', 'CHILD_TX_START')");
        console.log('CHILD_READY');
        await new Promise((resolve) => setTimeout(resolve, 6300));
        await tx.execute("INSERT INTO audit_logs (actor_role, actor_label, action) VALUES ('SYSTEM', 'child-2sig', 'CHILD_TX_COMMIT')");
      });
    `;

    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', childScript],
      {
        cwd: process.cwd(),
        env: { ...process.env, CHILD_DB_PATH: dbPath },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error(`Timeout waiting CHILD_READY. stdout=${stdout} stderr=${stderr}`)),
        5000
      );
      child.stdout.on('data', () => {
        if (stdout.includes('CHILD_READY')) {
          clearTimeout(deadline);
          resolve();
        }
      });
      child.once('exit', (code, signal) => {
        clearTimeout(deadline);
        reject(new Error(`Child exited early before ready: code=${code} signal=${signal} stdout=${stdout} stderr=${stderr}`));
      });
    });

    const tSignal = Date.now();
    let exitedAt = 0;
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.once('exit', (code, signal) => {
          exitedAt = Date.now();
          resolve({ code, signal });
        });
      }
    );

    // Send first SIGTERM, then second SIGTERM while transaction is active
    child.kill('SIGTERM');
    await sleep(250);
    assert.equal(exitedAt, 0, 'Le processus ne doit pas s’arrêter après le 1er SIGTERM');
    child.kill('SIGTERM');

    await sleep(300);
    assert.equal(exitedAt, 0, 'Le 2e SIGTERM ne doit pas tuer le processus pendant la transaction active');

    const result = await exitPromise;
    const elapsedMs = exitedAt - tSignal;

    assert.equal(result.signal, null);
    assert.equal(result.code, 1);
    assert.ok(
      elapsedMs >= 6150,
      `Le processus a terminé trop tôt (${elapsedMs} ms) avant la fin de la transaction de 6300 ms`
    );
    assert.ok(stdout.includes('CHILD_SIGNAL_IGNORED_ACTIVE_SHUTDOWN'));
    const exitMatches = stdout.match(/CHILD_ON_EXIT:1:DB_CLOSED:true:CLOSE_CALLS:1:STARTS:1/g) || [];
    assert.equal(exitMatches.length, 1);

    // Verify committed rows on disk
    const reopened = initDatabase(dbPath);
    const rows = reopened
      .prepare(`SELECT action FROM audit_logs WHERE actor_label = 'child-2sig' ORDER BY id ASC`)
      .all() as Array<{ action: string }>;
    assert.deepEqual(
      rows.map((r) => r.action),
      ['CHILD_TX_START', 'CHILD_TX_COMMIT']
    );
    closeDb();
  });

  it('7. Maintien du processus vivant sans autre handle actif pendant l’attente de fermeture DB & persistance process.on', async () => {
    // 7a. Real subprocess with ZERO other referenced handles (only an unref'd timer releases the DB close)
    const dbPath = path.join(tempDir, 'child-keepalive.sqlite');
    const childScript = `
      import { initDatabase, initAsyncDatabase, closeAsyncDb, hasActiveDatabaseWork, isDatabasePhysicallyClosed } from './backend/src/database/connection.ts';
      import { runMigrations } from './backend/src/database/migrations/index.ts';
      import { executeGracefulShutdown } from './backend/src/utils/gracefulShutdown.ts';

      const db = initDatabase(process.env.CHILD_DB_PATH);
      runMigrations(db);
      await initAsyncDatabase({ engine: 'sqlite', customDbPath: process.env.CHILD_DB_PATH });

      let releaseHold;
      const holdPromise = new Promise((resolve) => {
        releaseHold = resolve;
      });
      // Unref'd timer: WITHOUT keepAliveHandle inside executeGracefulShutdown, Node.js would exit immediately at ~0ms!
      setTimeout(() => {
        releaseHold();
      }, 450).unref();

      let onExitCount = 0;
      await executeGracefulShutdown({
        httpServer: null,
        closeDatabase: async (opts) => {
          await holdPromise;
          await closeAsyncDb(opts);
        },
        isDbBusy: () => hasActiveDatabaseWork(),
        isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
        httpTimeoutMs: 100,
        dbTimeoutMs: 500,
        failsafeTimeoutMs: 5000,
        onExit: (code) => {
          onExitCount += 1;
          console.log('KEEPALIVE_EXIT:' + code + ':COUNT:' + onExitCount + ':DB_CLOSED:' + isDatabasePhysicallyClosed());
          process.exit(code);
        },
      });
    `;

    const startedAt = Date.now();
    const childResult = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      stdout: string;
      stderr: string;
      elapsedMs: number;
    }>((resolve) => {
      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', childScript],
        {
          cwd: process.cwd(),
          env: { ...process.env, CHILD_DB_PATH: dbPath },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => {
        stdout += String(c);
      });
      child.stderr.on('data', (c) => {
        stderr += String(c);
      });
      child.once('exit', (code, signal) => {
        resolve({
          code,
          signal,
          stdout,
          stderr,
          elapsedMs: Date.now() - startedAt,
        });
      });
    });

    assert.equal(childResult.signal, null);
    assert.equal(childResult.code, 0);
    assert.ok(
      childResult.elapsedMs >= 400,
      `Node.js a quitté trop tôt (${childResult.elapsedMs} ms) sans attendre la fermeture DB`
    );
    const keepAliveMatches =
      childResult.stdout.match(/KEEPALIVE_EXIT:0:COUNT:1:DB_CLOSED:true/g) || [];
    assert.equal(keepAliveMatches.length, 1);

    // 7b. Unit verification of persistent registerShutdownSignalHandlers across repeated SIGINT/SIGTERM
    const emitter = new EventEmitter();
    let invocations = 0;
    const detach = registerShutdownSignalHandlers(
      () => {
        invocations += 1;
      },
      emitter as unknown as Pick<NodeJS.Process, 'on' | 'off'>
    );
    emitter.emit('SIGTERM');
    emitter.emit('SIGTERM');
    emitter.emit('SIGINT');
    emitter.emit('SIGINT');
    assert.equal(invocations, 4);
    detach();
    emitter.emit('SIGTERM');
    assert.equal(invocations, 4);
  });

  it('8. recordAuditLogAsync utilise la même tx active dans settings.service.ts même si un arrêt/SIGTERM démarre en pleine transaction', async () => {
    const dbPath = path.join(tempDir, 'tx-audit-during-shutdown.sqlite');
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    const adapter = (await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    })) as SqliteDbAdapter;

    // Helper: wrap adapter.transaction so shutdown begins RIGHT AFTER the SQL statement inside tx
    // and BEFORE recordAuditLogAsync() executes.
    const origTx = adapter.transaction.bind(adapter);
    const timeoutState1: { err: DatabaseShutdownTimeoutError | null } = {
      err: null,
    };
    adapter.transaction = (async <T>(fn: (tx: any) => Promise<T>) => {
      return origTx(async (tx) => {
        const origExecute = tx.execute.bind(tx);
        let triggered = false;
        tx.execute = async (sql: string, params?: unknown[]) => {
          const res = await origExecute(sql, params);
          if (!triggered && sql.includes('UPDATE settings')) {
            triggered = true;
            try {
              await closeAsyncDb({ timeoutMs: 30 });
            } catch (err) {
              if (err instanceof DatabaseShutdownTimeoutError) {
                timeoutState1.err = err;
              } else {
                throw err;
              }
            }
            assert.equal(adapter.isClosing(), true);
            assert.equal(hasActiveDatabaseWork(), true);
          }
          return res;
        };
        return fn(tx);
      });
    }) as typeof adapter.transaction;

    // 8a. updateBusinessSettingsAsync triggers SIGTERM/closeAsyncDb mid-tx before recordAuditLogAsync
    const updatedBiz = await updateBusinessSettingsAsync({
      cabinetName: 'CABINET TX AUDIT OK',
      defaultTvaRate: 20,
      quotationPrefix: 'DEV',
      quotationValidityDays: 30,
      actorId: 1,
      actorLabel: 'admin@tx.ma',
      ipAddress: '127.0.0.1',
    });
    assert.equal(updatedBiz.cabinetName, 'CABINET TX AUDIT OK');
    assert.ok(timeoutState1.err instanceof DatabaseShutdownTimeoutError);
    await timeoutState1.err.waitUntilClosed;
    assert.equal(isDatabasePhysicallyClosed(), true);

    // Reopen and repeat for updateSecuritySettingsAsync
    initDatabase(dbPath);
    const adapter2 = (await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    })) as SqliteDbAdapter;
    const origTx2 = adapter2.transaction.bind(adapter2);
    const timeoutState2: { err: DatabaseShutdownTimeoutError | null } = {
      err: null,
    };
    adapter2.transaction = (async <T>(fn: (tx: any) => Promise<T>) => {
      return origTx2(async (tx) => {
        const origExecute = tx.execute.bind(tx);
        let triggered = false;
        tx.execute = async (sql: string, params?: unknown[]) => {
          const res = await origExecute(sql, params);
          if (!triggered && sql.includes('UPDATE settings')) {
            triggered = true;
            try {
              await closeAsyncDb({ timeoutMs: 30 });
            } catch (err) {
              if (err instanceof DatabaseShutdownTimeoutError) {
                timeoutState2.err = err;
              } else {
                throw err;
              }
            }
            // Also verify recordAuditLogAsync without explicit tx uses getActiveTransactionQueryable()
            await recordAuditLogAsync({
              actorRole: 'SYSTEM',
              actorLabel: 'als-fallback-during-closing',
              action: 'TX_ALS_AUDIT_OK',
            });
          }
          return res;
        };
        return fn(tx);
      });
    }) as typeof adapter2.transaction;

    const updatedSec = await updateSecuritySettingsAsync({
      sessionTtlHours: 48,
      actorId: 1,
      actorLabel: 'admin@tx.ma',
      ipAddress: '127.0.0.1',
    });
    assert.equal(updatedSec.sessionTtlHours, 48);
    assert.ok(timeoutState2.err instanceof DatabaseShutdownTimeoutError);
    await timeoutState2.err.waitUntilClosed;
    assert.equal(isDatabasePhysicallyClosed(), true);

    // Verify both settings changes and audit rows were committed atomically without loss
    const reopened = initDatabase(dbPath);
    const actions = (
      reopened
        .prepare('SELECT action FROM audit_logs ORDER BY id ASC')
        .all() as Array<{ action: string }>
    ).map((r) => r.action);
    assert.ok(actions.includes('SETTINGS_UPDATE'));
    assert.ok(actions.includes('TX_ALS_AUDIT_OK'));
    assert.ok(actions.includes('SETTINGS_SECURITY_UPDATE'));
    closeDb();
  });

  it('9. Uniformise DatabaseBusyError en HTTP 503 (au lieu de 500) sur auth.routes, adminTools.routes et catalog.routes', async () => {
    const dbPath = path.join(tempDir, 'busy-503-routes.sqlite');
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    const adapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: dbPath,
    });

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

    // Also mount adminTools & catalog routers behind a fake pre-authenticated admin middleware
    // to prove the route handlers' own catch blocks forward DatabaseBusyError -> 503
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
    directApp.use('/api', createAdminToolsRouter());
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

      const [bootRes, adminLoginRes, clientLoginRes, secRes, bizRes] =
        await Promise.all([
          apiCall(baseUrl, '/api/auth/bootstrap', {
            method: 'POST',
            body: {
              email: 'admin@503.ma',
              fullName: 'Admin 503',
              password: 'StrongPassword2026!',
            },
          }),
          apiCall(baseUrl, '/api/auth/admin/login', {
            method: 'POST',
            body: { email: 'admin@503.ma', password: 'StrongPassword2026!' },
          }),
          apiCall(baseUrl, '/api/auth/client/login', {
            method: 'POST',
            body: { ifNumber: '12345678', accessCode: 'SC-AAAA-BBBB' },
          }),
          apiCall(directUrl, '/api/admin/settings/security', {
            method: 'PUT',
            body: { sessionTtlHours: 24 },
          }),
          apiCall(directUrl, '/api/admin/settings/business', {
            method: 'PUT',
            body: {
              cabinetName: 'CABINET 503',
              defaultTvaRate: 20,
              quotationPrefix: 'DEV',
              quotationValidityDays: 30,
            },
          }),
        ]);

      assert.equal(bootRes.status, 503);
      assert.equal(adminLoginRes.status, 503);
      assert.equal(clientLoginRes.status, 503);
      assert.equal(secRes.status, 503);
      assert.equal(bizRes.status, 503);
    } finally {
      txHold.resolve();
      await txPromise;
      if (timeoutErr) {
        await (timeoutErr as DatabaseShutdownTimeoutError).waitUntilClosed;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => directServer.close(() => resolve()));
    }
  });

  it('10. Cycle de vie PostgreSQL dans connection.ts & pgPool.ts : suivi opérations actives, blocage réouverture pendant fermeture et attente fermeture physique réelle après timeout', async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    const prevDbEngine = process.env.DB_ENGINE;

    const txEntered = createDeferred();
    const txHold = createDeferred();
    const poolEndEntered = createDeferred();
    const poolEndHold = createDeferred();
    let endCalls = 0;

    try {
      process.env.DATABASE_URL = 'postgresql://u:p@127.0.0.1:1/pg_lifecycle';
      process.env.DB_ENGINE = 'postgres';
      resetCachedDbResolution();

      const pgAdapter = (await initAsyncDatabase({
        engine: 'postgres',
        schemaName: 'pg_lifecycle_test',
      })) as PostgresDbAdapter;

      assert.equal(pgAdapter.engine, 'postgres');
      assert.equal(hasActiveDatabaseWork(), false);
      assert.equal(isDatabasePhysicallyClosed(), false);

      // Stub internal pg.Pool connect/end without opening real network sockets
      const poolRef = (pgAdapter as unknown as {
        pool: {
          connect: () => Promise<any>;
          end: () => Promise<void>;
        };
      }).pool;

      poolRef.connect = async () => ({
        async query(sql: string) {
          if (sql.startsWith('SELECT 1')) {
            return { rows: [{ ok: 1 }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      });

      poolRef.end = async () => {
        endCalls += 1;
        poolEndEntered.resolve();
        await poolEndHold.promise;
      };

      const txPromise = pgAdapter.transaction(async (tx) => {
        txEntered.resolve();
        await txHold.promise;
        const row = await tx.queryOne<{ ok: number }>('SELECT 1 AS ok');
        return row?.ok;
      });

      await txEntered.promise;
      assert.equal(hasActiveDatabaseWork(), true);

      // Phase 1: closeAsyncDb times out while PG transaction is active -> refuses premature close & blocks reopen
      let timeoutErr1: DatabaseShutdownTimeoutError | null = null;
      try {
        await closeAsyncDb({ timeoutMs: 30 });
      } catch (err) {
        if (err instanceof DatabaseShutdownTimeoutError) {
          timeoutErr1 = err;
        } else {
          throw err;
        }
      }
      assert.ok(timeoutErr1);
      assert.equal(timeoutErr1.activeTransactions, 1);
      assert.equal(endCalls, 0);
      assert.equal(pgAdapter.isClosed(), false);
      assert.equal(isDatabasePhysicallyClosed(), false);

      await assert.rejects(
        () => initAsyncDatabase({ engine: 'postgres' }),
        (err) => err instanceof DatabaseBusyError
      );
      await assert.rejects(
        () => getAsyncDb(),
        (err) => err instanceof DatabaseBusyError
      );
      await assert.rejects(
        () => pgAdapter.queryOne('SELECT 1 AS ok'),
        (err) => err instanceof DatabaseBusyError
      );

      // Release transaction -> activeTransactions drops to 0 -> pool.end() starts, still blocked by poolEndHold
      txHold.resolve();
      assert.equal(await txPromise, 1);
      await poolEndEntered.promise;
      assert.equal(hasActiveDatabaseWork(), false);
      assert.equal(endCalls, 1);
      assert.equal(pgAdapter.isClosed(), false);
      assert.equal(isDatabasePhysicallyClosed(), false);

      // Phase 2: while pool.end() is still pending, reopen is blocked and another closeAsyncDb({ timeoutMs }) still sees pending deferred close
      await assert.rejects(
        () => initAsyncDatabase({ engine: 'postgres' }),
        (err) => err instanceof DatabaseBusyError
      );
      await assert.rejects(
        () => closeAsyncDb({ timeoutMs: 25 }),
        (err) => err instanceof DatabaseShutdownTimeoutError
      );
      assert.equal(endCalls, 1);
      assert.equal(isDatabasePhysicallyClosed(), false);

      // Finish physical pool.end() -> confirms physical close cleanly
      poolEndHold.resolve();
      await timeoutErr1.waitUntilClosed;

      assert.equal(pgAdapter.isClosed(), true);
      assert.equal(isDatabasePhysicallyClosed(), true);
      assert.equal(endCalls, 1);
    } finally {
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevDbEngine === undefined) delete process.env.DB_ENGINE;
      else process.env.DB_ENGINE = prevDbEngine;
      resetCachedDbResolution();
    }
  });

  it('11. Rejet dans registerShutdownSignalHandlers : aucune unhandledRejection et aucune sortie avant fermeture physique DB confirmée', async () => {
    // 11a. Real subprocess verifying zero unhandledRejection and process stays alive if physical DB closure fails/unconfirmed
    const childScript = `
      import http from 'node:http';
      import { executeGracefulShutdown, registerShutdownSignalHandlers } from './backend/src/utils/gracefulShutdown.ts';

      let unhandledCount = 0;
      let onExitCount = 0;
      let dbPhysicallyClosed = false;

      process.on('unhandledRejection', (err) => {
        unhandledCount += 1;
        console.log('CHILD_UNHANDLED_REJECTION:' + String(err));
      });

      const httpServer = http.createServer((_req, res) => res.end('ok'));
      await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));

      registerShutdownSignalHandlers(() =>
        executeGracefulShutdown({
          httpServer,
          closeDatabase: async () => {
            throw new Error('simulated_non_timeout_close_failure');
          },
          isDbBusy: () => false,
          isDbPhysicallyClosed: () => dbPhysicallyClosed,
          httpTimeoutMs: 50,
          dbTimeoutMs: 50,
          failsafeTimeoutMs: 5000,
          onExit: (code) => {
            onExitCount += 1;
            console.log('CHILD_ON_EXIT:' + code);
            process.exit(code);
          },
        })
      );

      console.log('CHILD_REJECTION_READY');

      // Diagnostic report after SIGTERM closed httpServer & rejection was caught (unref'd so keepAliveHandle proves Node stayed alive)
      setTimeout(() => {
        console.log('CHILD_ALIVE_STATUS:UNHANDLED=' + unhandledCount + ':ON_EXIT=' + onExitCount + ':DB_CLOSED=' + dbPhysicallyClosed);
      }, 350).unref();
    `;

    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', childScript],
      {
        cwd: process.cwd(),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    let exitedEarly = false;
    child.stdout.on('data', (c) => {
      stdout += String(c);
    });
    child.stderr.on('data', (c) => {
      stderr += String(c);
    });
    child.once('exit', () => {
      exitedEarly = true;
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(
          () => reject(new Error(`Timeout CHILD_REJECTION_READY: stdout=${stdout} stderr=${stderr}`)),
          5000
        );
        child.stdout.on('data', () => {
          if (stdout.includes('CHILD_REJECTION_READY')) {
            clearTimeout(deadline);
            resolve();
          }
        });
      });

      child.kill('SIGTERM');

      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(
          () => reject(new Error(`Timeout CHILD_ALIVE_STATUS: stdout=${stdout} stderr=${stderr}`)),
          5000
        );
        child.stdout.on('data', () => {
          if (stdout.includes('CHILD_ALIVE_STATUS:')) {
            clearTimeout(deadline);
            resolve();
          }
        });
      });

      assert.equal(exitedEarly, false, 'Le processus ne doit jamais quitter avant fermeture physique DB confirmée');
      assert.ok(stdout.includes('CHILD_ALIVE_STATUS:UNHANDLED=0:ON_EXIT=0:DB_CLOSED=false'));
      assert.equal(stdout.includes('CHILD_UNHANDLED_REJECTION'), false);
      assert.equal(stdout.includes('CHILD_ON_EXIT'), false);
      assert.ok(stderr.includes('erreur non interceptée durant la procédure d’arrêt'));
    } finally {
      child.kill('SIGKILL');
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
      });
    }

    // 11b. Unit verification for sync throws inside onSignal callback
    const emitter = new EventEmitter();
    const loggedErrors: unknown[] = [];
    const detach = registerShutdownSignalHandlers(
      () => {
        throw new Error('sync_signal_error');
      },
      emitter as unknown as Pick<NodeJS.Process, 'on' | 'off'>,
      { error: (...args: unknown[]) => loggedErrors.push(args) }
    );
    emitter.emit('SIGINT');
    assert.equal(loggedErrors.length, 1);
    detach();
  });

  it('12. Vérifie la compatibilité native Node.js 22 (sans tsx) sur les modules Stage B', () => {
    const checkScript = `
      import './backend/src/database/types.ts';
      import './backend/src/database/sqliteAdapter.ts';
      import './backend/src/database/connection.ts';
      import './backend/src/utils/gracefulShutdown.ts';
      import './backend/src/middleware/asyncHandler.ts';
      import './backend/src/middleware/auth.ts';
      import './backend/src/services/audit.service.ts';
      import './backend/src/services/settings.service.ts';
      import './backend/src/services/auth.service.ts';
      import './backend/src/routes/health.routes.ts';
      import './backend/src/routes/auth.routes.ts';
      import './backend/src/routes/dashboard.routes.ts';
      import './backend/src/routes/adminTools.routes.ts';
      import './backend/src/routes/catalog.routes.ts';
      import './backend/src/app.ts';
      console.log('STAGE_B_NODE22_OK');
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', checkScript],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.ok(output.includes('STAGE_B_NODE22_OK'));
  });

  const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  it(
    '13. Teste toutes les routes et services Stage B sur un schéma PostgreSQL isolé éphémère (si TEST_POSTGRES_URL est fourni)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `test_step_b_${crypto.randomBytes(6).toString('hex')}`;
      const adminAdapter = new PostgresDbAdapter({
        connectionString: livePgUrl,
        poolMax: 2,
      });

      const savedConfig = getAppConfig();
      assert.ok(savedConfig);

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

          const schemaInfo = await pgAdapter.queryOne<{
            current_schema: string;
            schemas: string[];
          }>(
            `SELECT current_schema() AS current_schema, current_schemas(false) AS schemas`
          );
          assert.equal(schemaInfo?.current_schema, schemaName);
          assert.equal(schemaInfo?.schemas.includes('public'), false);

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

          const health = await apiCall(baseUrl, '/api/health');
          assert.equal(health.status, 200);
          assert.equal(health.data.status, 'ok');

          const statusBefore = await apiCall(baseUrl, '/api/auth/status');
          assert.equal(statusBefore.data.requiresBootstrap, true);

          const bootstrap = await apiCall(baseUrl, '/api/auth/bootstrap', {
            method: 'POST',
            body: {
              email: 'pg-admin@smartcompta.ma',
              fullName: 'PG Admin',
              password: 'PgSuperPassword2026!',
            },
          });
          assert.equal(bootstrap.status, 201);
          assert.equal(bootstrap.data.role, 'ADMIN');

          const adminLogin = await apiCall(baseUrl, '/api/auth/admin/login', {
            method: 'POST',
            body: {
              email: 'pg-admin@smartcompta.ma',
              password: 'PgSuperPassword2026!',
            },
          });
          assert.equal(adminLogin.status, 200);
          const adminCookie = adminLogin.cookie;

          const clientCode = generateAccessCode();
          const clientHash = await hashSecret(clientCode);
          await pgAdapter.execute(
            `INSERT INTO companies (company_name, legal_form, if_number, status, access_code_hash)
             VALUES (?, 'SARL', ?, 'ACTIVE', ?)`,
            ['ATLAS PG SARL', '91001122', clientHash]
          );

          const clientLogin = await apiCall(baseUrl, '/api/auth/client/login', {
            method: 'POST',
            body: { ifNumber: '91001122', accessCode: clientCode },
          });
          assert.equal(clientLogin.status, 200);
          const clientCookie = clientLogin.cookie;

          const meAdmin = await apiCall(baseUrl, '/api/auth/me', {
            cookie: adminCookie,
          });
          assert.equal(meAdmin.status, 200);
          assert.equal(meAdmin.data.user.email, 'pg-admin@smartcompta.ma');

          const meClient = await apiCall(baseUrl, '/api/auth/me', {
            cookie: clientCookie,
          });
          assert.equal(meClient.status, 200);
          assert.equal(meClient.data.user.ifNumber, '91001122');

          const putBusiness = await apiCall(
            baseUrl,
            '/api/admin/settings/business',
            {
              method: 'PUT',
              cookie: adminCookie,
              body: {
                cabinetName: 'SMART COMPTA PG',
                city: 'Casablanca',
                currency: 'MAD',
                timezone: 'Africa/Casablanca',
                defaultTvaRate: 20,
                quotationPrefix: 'DEV',
                quotationValidityDays: 30,
              },
            }
          );
          assert.equal(putBusiness.status, 200);
          assert.equal(
            putBusiness.data.settings.cabinetName,
            'SMART COMPTA PG'
          );

          const putSecurity = await apiCall(
            baseUrl,
            '/api/admin/settings/security',
            {
              method: 'PUT',
              cookie: adminCookie,
              body: { sessionTtlHours: 36 },
            }
          );
          assert.equal(putSecurity.status, 200);
          assert.equal(putSecurity.data.security.sessionTtlHours, 36);

          const logoutClient = await apiCall(baseUrl, '/api/auth/logout', {
            method: 'POST',
            cookie: clientCookie,
          });
          assert.equal(logoutClient.status, 200);

          const meAfterLogout = await apiCall(baseUrl, '/api/auth/me', {
            cookie: clientCookie,
          });
          assert.equal(meAfterLogout.status, 401);

          const auditLogs = await apiCall(
            baseUrl,
            '/api/admin/audit-logs?limit=20',
            { cookie: adminCookie }
          );
          assert.equal(auditLogs.status, 200);
          const actions = auditLogs.data.logs.map((l: any) => l.action);
          assert.ok(actions.includes('ADMIN_BOOTSTRAP'));
          assert.ok(actions.includes('CLIENT_LOGIN_SUCCESS'));
          assert.ok(actions.includes('SETTINGS_UPDATE'));
          assert.ok(actions.includes('LOGOUT'));

          const purged = await purgeExpiredSessions();
          assert.equal(purged, 0);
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
