import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { getAppConfig, resetCachedDbResolution } from '../config/env.ts';
import {
  closeAsyncDb,
  getAsyncDb,
  getDatabaseDiagnostics,
  initAsyncDatabase,
  initDatabase,
  initializeServerDatabase,
  isAsyncAdapterClosing,
  isDatabasePhysicallyClosed,
  resolveDatabaseEngine,
} from '../database/connection.ts';
import { resolvePgSslOption } from '../database/pgPool.ts';
import { DatabaseBusyError } from '../database/types.ts';
import { isValidPgIdentifier } from '../database/sqlHelpers.ts';
import { generateAccessCode } from '../services/auth.service.ts';
import {
  setGoogleOAuthTransportForTests,
} from '../services/googleDriveAuth.service.ts';
import {
  setGoogleDriveApiTransportForTests,
} from '../services/legalDossier.service.ts';
import { runReminderAutomationAsync } from '../services/taxReminders.service.ts';
import { startServer } from '../../../server.ts';

const { Pool } = pg;
const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();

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
): Promise<{ status: number; data: any; cookie: string; text: string }> {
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
    text,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

describe('SMART COMPTA — Étape C5 : Démarrage double moteur, rappels async, cycle de vie & nettoyage', () => {
  let tempDir: string;
  let originalEnv: Record<string, string | undefined>;

  before(() => {
    originalEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DB_ENGINE: process.env.DB_ENGINE,
      DB_PATH: process.env.DB_PATH,
      DATA_DIR: process.env.DATA_DIR,
      PORT: process.env.PORT,
      DEFAULT_APP_PORT: process.env.DEFAULT_APP_PORT,
      NODE_ENV: process.env.NODE_ENV,
      DISABLE_HMR: process.env.DISABLE_HMR,
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      GOOGLE_OAUTH_REDIRECT_URI: process.env.GOOGLE_OAUTH_REDIRECT_URI,
      DRIVE_TOKEN_ENCRYPTION_KEY: process.env.DRIVE_TOKEN_ENCRYPTION_KEY,
    };
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    resetCachedDbResolution();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-c5-'));
  });

  after(async () => {
    setGoogleOAuthTransportForTests(null);
    setGoogleDriveApiTransportForTests(null);
    try {
      await closeAsyncDb({ timeoutMs: 1500 });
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

  it('1. Sélectionne SQLite par défaut, rejette DB_ENGINE=postgres sans DATABASE_URL et échoue sans repli SQLite si PostgreSQL est injoignable (secrets masqués)', async () => {
    // 1a. Default without DATABASE_URL -> sqlite
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    const sqlDir = path.join(tempDir, 'selection-sqlite');
    const sqlitePath = path.join(sqlDir, 'selected.sqlite');
    process.env.DATA_DIR = sqlDir;
    process.env.DB_PATH = sqlitePath;
    resetCachedDbResolution();

    assert.equal(resolveDatabaseEngine(), 'sqlite');

    // 1b. DB_ENGINE=postgres without DATABASE_URL -> explicit error, SQLite NOT opened
    const missingUrlSqlitePath = path.join(sqlDir, 'must-not-exist-1.sqlite');
    process.env.DB_PATH = missingUrlSqlitePath;
    process.env.DB_ENGINE = 'postgres';
    resetCachedDbResolution();

    assert.throws(() => resolveDatabaseEngine(), /DATABASE_URL est absent/);
    await assert.rejects(
      () => initializeServerDatabase(),
      /DATABASE_URL est absent/
    );
    assert.equal(fs.existsSync(missingUrlSqlitePath), false);
    assert.equal(isDatabasePhysicallyClosed(), true);

    // 1c. DATABASE_URL unreachable -> fails loudly without password leak and NEVER falls back to SQLite
    const secretPass = 'UltraSecretC5Password99!';
    const pgFailSqlitePath = path.join(sqlDir, 'must-not-exist-pg-fallback.sqlite');
    process.env.DB_PATH = pgFailSqlitePath;
    process.env.DB_ENGINE = 'auto';
    process.env.DATABASE_URL = `postgresql://smartuser:${secretPass}@127.0.0.1:1/smartcompta_c5_fail`;
    resetCachedDbResolution();

    assert.equal(resolveDatabaseEngine(), 'postgres');

    let pgErr: unknown = null;
    try {
      await initializeServerDatabase();
    } catch (err) {
      pgErr = err;
    }
    assert.ok(pgErr instanceof Error, 'Une erreur de connexion PostgreSQL est attendue');
    assert.equal(pgErr.message.includes(secretPass), false);
    assert.equal(fs.existsSync(pgFailSqlitePath), false);
    assert.equal(isDatabasePhysicallyClosed(), true);

    // 1d. Explicit DB_ENGINE=sqlite still overrides DATABASE_URL safely
    process.env.DB_ENGINE = 'sqlite';
    process.env.DB_PATH = sqlitePath;
    resetCachedDbResolution();
    assert.equal(resolveDatabaseEngine(), 'sqlite');

    const sqliteInit = await initializeServerDatabase({ customDbPath: sqlitePath });
    assert.equal(sqliteInit.engine, 'sqlite');
    assert.equal(sqliteInit.diagnostics.engine, 'sqlite');
    assert.equal(sqliteInit.diagnostics.dbPath, sqlitePath);
    assert.equal(fs.existsSync(sqlitePath), true);

    await closeAsyncDb({ timeoutMs: 1000 });
    assert.equal(isDatabasePhysicallyClosed(), true);

    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    resetCachedDbResolution();
  });

  it('2. Démarre le serveur complet sur SQLite, sert /api/health, exécute les rappels async non chevauchants et ferme proprement', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    const srvDir = path.join(tempDir, 'full-sqlite-server');
    const dbPath = path.join(srvDir, 'server-c5.sqlite');
    process.env.DATA_DIR = srvDir;
    process.env.DB_PATH = dbPath;
    process.env.GOOGLE_CLIENT_ID = 'c5-sqlite-client.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'c5-sqlite-secret';
    process.env.DRIVE_TOKEN_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString('hex');
    resetCachedDbResolution();

    const exits: number[] = [];
    const srv = await startServer({
      host: '127.0.0.1',
      port: 0,
      customDbPath: dbPath,
      disableVite: true,
      registerSignals: false,
      onExit: (code) => exits.push(code),
      reminderIntervalMs: 60_000,
      sessionPurgeIntervalMs: 60_000,
    });

    const baseUrl = `http://127.0.0.1:${srv.port}`;

    try {
      assert.equal(srv.engine, 'sqlite');
      assert.ok(srv.port > 0);
      assert.equal(isDatabasePhysicallyClosed(), false);

      const health = await apiCall(baseUrl, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.status, 'ok');

      // Bootstrap admin + login
      const boot = await apiCall(baseUrl, '/api/auth/bootstrap', {
        method: 'POST',
        body: {
          email: 'admin@c5-sqlite.ma',
          fullName: 'Admin C5',
          password: 'StrongC5Password2026!',
        },
      });
      assert.equal(boot.status, 201);
      const adminCookie = boot.cookie;
      assert.ok(adminCookie);

      // Client creation + isolation check
      const createClient = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'ATLAS STEP C5 SARL',
          legalForm: 'SARL',
          ifNumber: '95511223',
          city: 'Casablanca',
          taxRegime: 'IS - Droit commun',
          accessCode: generateAccessCode(),
        },
      });
      assert.equal(createClient.status, 201);
      const companyId = Number(createClient.data.company.id);

      // Catalog + Quotation + Convert to Invoice + Partial Payment
      const catRes = await apiCall(baseUrl, '/api/admin/catalog/categories', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          name: 'Comptabilité C5',
          sortOrder: 1,
        },
      });
      assert.equal(catRes.status, 201);
      const categoryId = Number(catRes.data.category.id);

      const svcRes = await apiCall(baseUrl, '/api/admin/catalog/services', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          categoryId,
          name: 'Tenue comptable mensuelle C5',
          defaultPrice: 3000,
          pricingMode: 'FIXED',
        },
      });
      assert.equal(svcRes.status, 201);

      const quoteRes = await apiCall(baseUrl, '/api/admin/quotations', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId,
          issueDate: '2026-04-01',
          validUntil: '2026-05-01',
          status: 'Envoyé',
          items: [
            {
              serviceId: svcRes.data.service.id,
              label: 'Tenue comptable mensuelle C5',
              quantity: 1,
              unitPrice: 3000,
              tvaRate: 20,
            },
          ],
        },
      });
      assert.equal(quoteRes.status, 201);
      const quotationId = Number(quoteRes.data.quotation.id);

      const acceptRes = await apiCall(
        baseUrl,
        `/api/admin/quotations/${quotationId}/status`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { status: 'Accepté' },
        }
      );
      assert.equal(acceptRes.status, 200);

      const convRes = await apiCall(
        baseUrl,
        `/api/admin/quotations/${quotationId}/convert-to-invoice`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(convRes.status, 201);
      const invoiceId = Number(convRes.data.invoice.id);
      assert.equal(convRes.data.invoice.totalTtc, 3600);

      const pay1 = await apiCall(baseUrl, '/api/admin/finance/payments', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          invoiceId,
          amount: 1600,
          paymentDate: '2026-04-10',
          paymentMethod: 'Virement bancaire',
          paymentReference: 'VIR-C5-01',
        },
      });
      assert.equal(pay1.status, 201);
      const invAfterPay = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${invoiceId}`,
        { cookie: adminCookie }
      );
      assert.equal(invAfterPay.status, 200);
      assert.equal(invAfterPay.data.invoice.paymentStatus, 'Partiellement payée');
      assert.equal(invAfterPay.data.invoice.remainingBalance, 2000);

      // Tax deadline due today + async reminder sweep + concurrent overlap protection
      const todayCasablanca = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Casablanca',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      const dlRes = await apiCall(baseUrl, '/api/admin/deadlines', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId,
          isGlobal: false,
          title: 'TVA Mensuelle C5',
          taxCategory: 'TVA',
          dueDate: todayCasablanca,
          periodLabel: '2026-04',
        },
      });
      assert.equal(dlRes.status, 201);

      const [sweep1, sweep2] = await Promise.all([
        runReminderAutomationAsync({ referenceDate: todayCasablanca }),
        runReminderAutomationAsync({ referenceDate: todayCasablanca }),
      ]);
      // Total created across concurrent sweeps is idempotent & non-overlapping
      assert.ok(sweep1.remindersCreated + sweep2.remindersCreated >= 1);
      const sweep3 = await runReminderAutomationAsync({
        referenceDate: todayCasablanca,
      });
      assert.equal(sweep3.remindersCreated, 0);

      // Verify reminder logs have strictly 1 DUE_DAY entry for this deadline
      const logsRes = await apiCall(
        baseUrl,
        '/api/admin/deadlines/reminder-logs',
        {
          cookie: adminCookie,
        }
      );
      assert.equal(logsRes.status, 200);
      const dueDayCount = logsRes.data.items.filter(
        (l: any) => l.deadlineId === dlRes.data.deadline.id && l.ruleKey === 'DUE_DAY'
      ).length;
      assert.equal(dueDayCount, 1);

      // Drive status read endpoint works cleanly
      const driveStatus = await apiCall(baseUrl, '/api/admin/google-drive/status', {
        cookie: adminCookie,
      });
      assert.equal(driveStatus.status, 200);
      assert.equal(driveStatus.data.connected, false);
    } finally {
      const code = await srv.shutdown();
      assert.equal(code, 0);
      assert.deepEqual(exits, [0]);
      assert.equal(isDatabasePhysicallyClosed(), true);
      assert.equal(isAsyncAdapterClosing(), false);
    }

    // 2b. Fast reminder interval test verifying non-overlapping interval execution & clean timer stop on shutdown
    const intervalDir = path.join(tempDir, 'interval-sqlite-server');
    const intervalDbPath = path.join(intervalDir, 'interval-c5.sqlite');
    process.env.DATA_DIR = intervalDir;
    process.env.DB_PATH = intervalDbPath;
    resetCachedDbResolution();

    const intervalSrv = await startServer({
      host: '127.0.0.1',
      port: 0,
      customDbPath: intervalDbPath,
      disableVite: true,
      registerSignals: false,
      onExit: () => {},
      reminderIntervalMs: 30,
      sessionPurgeIntervalMs: 40,
    });
    await sleep(130);
    const intervalExit = await intervalSrv.shutdown();
    assert.equal(intervalExit, 0);
    await sleep(60);
    assert.equal(isDatabasePhysicallyClosed(), true);
  });

  it('3. Refuse toute réouverture DB (sync/async) pendant la fermeture et confirme compatibilité native ESM Node 22 sur server.ts', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    const lifecycleDir = path.join(tempDir, 'reopen-guard');
    const dbPath = path.join(lifecycleDir, 'reopen.sqlite');
    process.env.DATA_DIR = lifecycleDir;
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    await initializeServerDatabase({ customDbPath: dbPath });
    const adapter = await getAsyncDb();

    const txEntered = createDeferred();
    const txHold = createDeferred();
    const txPromise = adapter.transaction(async () => {
      txEntered.resolve();
      await txHold.promise;
    });
    await txEntered.promise;

    let closeErr: unknown = null;
    try {
      await closeAsyncDb({ timeoutMs: 25 });
    } catch (err) {
      closeErr = err;
    }
    assert.ok(closeErr);
    assert.equal(isAsyncAdapterClosing(), true);

    // Sync initDatabase, async getAsyncDb, and initializeServerDatabase MUST refuse reopening during shutdown
    assert.throws(() => initDatabase(dbPath), DatabaseBusyError);
    await assert.rejects(() => getAsyncDb(), DatabaseBusyError);
    await assert.rejects(
      () => initializeServerDatabase({ customDbPath: dbPath }),
      DatabaseBusyError
    );

    txHold.resolve();
    await txPromise;
    await closeAsyncDb({ timeoutMs: 1000 });
    assert.equal(isDatabasePhysicallyClosed(), true);

    // Native Node 22 ESM type-stripping import check + real child process startup/SIGTERM on SQLite
    const childDbPath = path.join(tempDir, 'native-esm-child.sqlite');
    const childScript = `
      import { startServer } from './server.ts';
      const srv = await startServer({
        host: '127.0.0.1',
        port: 0,
        customDbPath: process.env.CHILD_DB_PATH,
        disableVite: true,
        httpTimeoutMs: 500,
        dbTimeoutMs: 500,
        failsafeTimeoutMs: 2000,
      });
      console.log('NATIVE_SERVER_PORT:' + srv.port + ':ENGINE:' + srv.engine);
    `;

    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', childScript],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'test',
          CHILD_DB_PATH: childDbPath,
        },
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

    const startedPort = await new Promise<number>((resolve, reject) => {
      const deadline = setTimeout(
        () =>
          reject(
            new Error(`Timeout démarrage server.ts natif: stdout=${stdout} stderr=${stderr}`)
          ),
        8000
      );
      child.stdout.on('data', () => {
        const m = stdout.match(/NATIVE_SERVER_PORT:(\d+):ENGINE:sqlite/);
        if (m) {
          clearTimeout(deadline);
          resolve(Number(m[1]));
        }
      });
      child.once('exit', (code, signal) => {
        clearTimeout(deadline);
        reject(
          new Error(
            `Child exited avant démarrage: code=${code} signal=${signal} stdout=${stdout} stderr=${stderr}`
          )
        );
      });
    });

    const healthRes = await apiCall(`http://127.0.0.1:${startedPort}`, '/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.data.status, 'ok');

    const exitPromise = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.kill('SIGTERM');
    const exitRes = await exitPromise;
    assert.equal(exitRes.signal, null);
    assert.equal(exitRes.code, 0);
  });

  it('4. Vérifie qu’aucune route, middleware ou server.ts n’importe de pont SQLite synchrone', () => {
    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    assert.equal(/\binitDatabase\b/.test(serverSrc), false);
    assert.equal(/\brunMigrations\b/.test(serverSrc), false);
    assert.equal(/\brunReminderAutomation\s*\(/.test(serverSrc), false);
    assert.equal(/\brunReminderAutomationAsync\b/.test(serverSrc), true);
    assert.equal(/\binitializeServerDatabase\b/.test(serverSrc), true);

    const routeFiles = fs
      .readdirSync(path.resolve('backend/src/routes'))
      .filter((f) => f.endsWith('.ts'));
    for (const rf of routeFiles) {
      const content = fs.readFileSync(
        path.resolve('backend/src/routes', rf),
        'utf8'
      );
      assert.equal(
        /\b(getDb|initDatabase|closeDb)\b/.test(content),
        false,
        `La route ${rf} ne doit jamais importer de pont synchrone getDb/initDatabase/closeDb`
      );
    }

    const mwFiles = fs
      .readdirSync(path.resolve('backend/src/middleware'))
      .filter((f) => f.endsWith('.ts'));
    for (const mf of mwFiles) {
      const content = fs.readFileSync(
        path.resolve('backend/src/middleware', mf),
        'utf8'
      );
      assert.equal(
        /\b(getDb|initDatabase|closeDb)\b/.test(content),
        false,
        `Le middleware ${mf} ne doit jamais importer de pont synchrone getDb/initDatabase/closeDb`
      );
    }
  });

  it('5. Vérifie le journal de diagnostic PostgreSQL sans fuite de mot de passe, la réutilisation d’adaptateur et le mode production statique (si dist présent)', async () => {
    // 5a. Production static frontend serving verification if dist/index.html is built
    const distIndexPath = path.resolve('dist', 'index.html');
    if (fs.existsSync(distIndexPath)) {
      delete process.env.DATABASE_URL;
      delete process.env.DB_ENGINE;
      const prodDir = path.join(tempDir, 'prod-static');
      const prodDbPath = path.join(prodDir, 'prod-c5.sqlite');
      process.env.NODE_ENV = 'production';
      process.env.DATA_DIR = prodDir;
      process.env.DB_PATH = prodDbPath;
      resetCachedDbResolution();

      const prodSrv = await startServer({
        host: '127.0.0.1',
        port: 0,
        customDbPath: prodDbPath,
        disableVite: true,
        registerSignals: false,
        onExit: () => {},
      });
      try {
        const htmlRes = await fetch(`http://127.0.0.1:${prodSrv.port}/`);
        assert.equal(htmlRes.status, 200);
        const body = await htmlRes.text();
        assert.ok(body.includes('<!doctype html>') || body.includes('<!DOCTYPE html>'));

        const healthRes = await apiCall(`http://127.0.0.1:${prodSrv.port}`, '/api/health');
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.data.status, 'ok');
      } finally {
        await prodSrv.shutdown();
        process.env.NODE_ENV = 'test';
        resetCachedDbResolution();
        assert.equal(isDatabasePhysicallyClosed(), true);
      }
    }

    // 5b. Simulated PostgreSQL startup/migrations/close via initializeServerDatabase (without live network PG)
    const pgSecret = 'PgSuperSecretToken2026!';
    const pgNeverSqlite = path.join(tempDir, 'pg-sim-never-sqlite.sqlite');
    process.env.DATABASE_URL = `postgresql://pg_user:${pgSecret}@db-postgres-db-6b1320b0:5432/smartcompta_sim`;
    process.env.DB_ENGINE = 'postgres';
    process.env.DB_PATH = pgNeverSqlite;
    resetCachedDbResolution();

    const adapter = await initAsyncDatabase({ engine: 'postgres' });
    const internalPool = (adapter as any).pool;
    internalPool.query = async (sql: string) => {
      if (/SELECT 1 AS ok/i.test(sql)) {
        return { rows: [{ ok: 1 }], rowCount: 1 };
      }
      if (/SELECT version FROM schema_migrations/i.test(sql)) {
        return {
          rows: Array.from({ length: 12 }, (_, idx) => ({ version: idx + 1 })),
          rowCount: 12,
        };
      }
      return { rows: [], rowCount: 0 };
    };
    internalPool.end = async () => {};

    try {
      const result = await initializeServerDatabase({ engine: 'postgres' });
      assert.equal(result.engine, 'postgres');
      assert.equal(result.diagnostics.engine, 'postgres');
      assert.equal(result.diagnostics.dbPath, null);
      assert.equal(result.pgMigrations?.totalMigrations, 12);
      assert.equal(result.pgMigrations?.appliedVersions.length, 0);
      assert.ok(result.diagnostics.targetDescription?.includes('postgresql://***:***@db-postgres-db-6b1320b0:5432/smartcompta_sim'));
      assert.equal(result.diagnostics.targetDescription?.includes(pgSecret), false);
      assert.equal(fs.existsSync(pgNeverSqlite), false);
    } finally {
      await closeAsyncDb({ timeoutMs: 1000 });
      assert.equal(isDatabasePhysicallyClosed(), true);
      delete process.env.DATABASE_URL;
      delete process.env.DB_ENGINE;
      resetCachedDbResolution();
    }
  });

  it(
    '6. Test complet bout-en-bout PostgreSQL 16 (démarrage serveur, migrations 001–012, rappels async, isolation, finance, Drive & fermeture pool)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `sc_c5_live_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      assert.equal(isValidPgIdentifier(schemaName), true);

      const adminPool = new Pool({
        connectionString: livePgUrl,
        ssl: resolvePgSslOption(livePgUrl, getAppConfig().pgSslMode),
      });

      let schemaCreated = false;
      let srv: Awaited<ReturnType<typeof startServer>> | null = null;
      let shutdownError: unknown = null;
      let envResetError: unknown = null;
      let schemaDropError: unknown = null;
      let poolEndError: unknown = null;
      const exits: number[] = [];

      try {
        await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
        schemaCreated = true;

        process.env.DATABASE_URL = livePgUrl;
        process.env.DB_ENGINE = 'postgres';
        process.env.GOOGLE_CLIENT_ID = 'c5-pg-client.apps.googleusercontent.com';
        process.env.GOOGLE_CLIENT_SECRET = 'c5-pg-secret';
        process.env.DRIVE_TOKEN_ENCRYPTION_KEY = crypto
          .randomBytes(32)
          .toString('hex');
        resetCachedDbResolution();

        const nonExistentSqlite = path.join(tempDir, 'pg-must-not-open.sqlite');
        process.env.DB_PATH = nonExistentSqlite;

        srv = await startServer({
          host: '127.0.0.1',
          port: 0,
          schemaName,
          disableVite: true,
          registerSignals: false,
          onExit: (code) => exits.push(code),
        });

        const baseUrl = `http://127.0.0.1:${srv.port}`;
        assert.equal(srv.engine, 'postgres');
        assert.equal(fs.existsSync(nonExistentSqlite), false);
        assert.equal(getDatabaseDiagnostics().engine, 'postgres');
        assert.equal(getDatabaseDiagnostics().dbPath, null);

        const health = await apiCall(baseUrl, '/api/health');
        assert.equal(health.status, 200);
        assert.equal(health.data.status, 'ok');

        const adapter = await getAsyncDb();
        const migCount = await adapter.queryOne<{ total: number }>(
          'SELECT COUNT(*) AS total FROM schema_migrations'
        );
        assert.equal(migCount?.total, 12);

        const boot = await apiCall(baseUrl, '/api/auth/bootstrap', {
          method: 'POST',
          body: {
            email: 'admin@c5-pg.ma',
            fullName: 'PG C5 Admin',
            password: 'StrongPgC5Password!',
          },
        });
        assert.equal(boot.status, 201);
        const cookie = boot.cookie;

        const cRes = await apiCall(baseUrl, '/api/admin/clients', {
          method: 'POST',
          cookie,
          body: {
            companyName: 'MAGHREB PG C5 SARL',
            legalForm: 'SARL',
            ifNumber: '99881122',
            city: 'Rabat',
            taxRegime: 'IS - Droit commun',
            accessCode: generateAccessCode(),
          },
        });
        assert.equal(cRes.status, 201);
        const companyId = Number(cRes.data.company.id);

        const dlRes = await apiCall(baseUrl, '/api/admin/deadlines', {
          method: 'POST',
          cookie,
          body: {
            companyId,
            isGlobal: false,
            title: 'IS Acompte PG C5',
            taxCategory: 'IS',
            dueDate: new Intl.DateTimeFormat('en-CA', {
              timeZone: 'Africa/Casablanca',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(new Date()),
          },
        });
        assert.equal(dlRes.status, 201);

        const sweep = await runReminderAutomationAsync();
        assert.ok(sweep.remindersCreated >= 1);

        const invRes = await apiCall(baseUrl, '/api/admin/finance/invoices', {
          method: 'POST',
          cookie,
          body: {
            companyId,
            issueDate: '2026-04-05',
            status: 'Envoyée',
            items: [
              {
                label: 'Audit comptable PG C5',
                quantity: 1,
                unitPrice: 5000,
                tvaRate: 20,
              },
            ],
          },
        });
        assert.equal(invRes.status, 201);

        const bkpRes = await apiCall(baseUrl, '/api/admin/backups', {
          cookie,
        });
        assert.equal(bkpRes.status, 501);
      } finally {
        if (srv) {
          try {
            const code = await srv.shutdown();
            assert.equal(code, 0);
            assert.deepEqual(exits, [0]);
            assert.equal(isDatabasePhysicallyClosed(), true);
          } catch (err) {
            shutdownError = err;
            try {
              await closeAsyncDb({ timeoutMs: 1500 });
            } catch {
              // Ignore fallback cleanup error if async DB is already closed or timed out
            }
          }
        } else {
          try {
            await closeAsyncDb({ timeoutMs: 1500 });
          } catch {
            // Ignore cleanup error if async DB was not opened
          }
        }

        try {
          delete process.env.DATABASE_URL;
          delete process.env.DB_ENGINE;
          resetCachedDbResolution();
        } catch (err) {
          envResetError = err;
        }

        if (schemaCreated) {
          try {
            await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
          } catch (err) {
            schemaDropError = err;
          }
        }

        try {
          await adminPool.end();
        } catch (err) {
          poolEndError = err;
        }
      }

      if (shutdownError) throw shutdownError;
      if (envResetError) throw envResetError;
      if (schemaDropError) throw schemaDropError;
      if (poolEndError) throw poolEndError;
    }
  );
});
