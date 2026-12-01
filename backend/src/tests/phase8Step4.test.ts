import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import Database from 'better-sqlite3';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import { getCasablancaToday } from '../services/deadlines.service.ts';
import { getPersistentBackupsDir } from '../services/backup.service.ts';

let tempDir: string;
let server: Server;
let baseUrl: string;

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

async function apiCall(
  endpoint: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
  } = {}
): Promise<{ status: number; data: any; cookie: string }> {
  const headers: Record<string, string> = {};
  if (options.method && options.method !== 'GET') {
    headers['X-Requested-With'] = 'SmartCompta';
  }
  if (options.cookie) {
    headers['Cookie'] = options.cookie;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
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
  return { status: res.status, data, cookie: extractCookie(res) };
}

async function fetchBinary(
  endpoint: string,
  cookie: string
): Promise<{
  status: number;
  contentType: string;
  contentDisposition: string;
  buffer: Buffer;
}> {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: 'GET',
    headers: { Cookie: cookie },
  });
  const arr = await res.arrayBuffer();
  return {
    status: res.status,
    contentType: res.headers.get('content-type') || '',
    contentDisposition: res.headers.get('content-disposition') || '',
    buffer: Buffer.from(arr),
  };
}

async function uploadRestoreCall(
  cookie: string,
  fileBuffer: Buffer,
  filename: string,
  confirmation: string
): Promise<{ status: number; data: any }> {
  const formData = new FormData();
  formData.append(
    'file',
    new Blob([new Uint8Array(fileBuffer)], {
      type: 'application/octet-stream',
    }),
    filename
  );
  formData.append('confirmation', confirmation);

  const res = await fetch(`${baseUrl}/api/admin/backups/restore-upload`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'X-Requested-With': 'SmartCompta',
    },
    body: formData,
  });

  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

describe('SMART COMPTA — Phase 8 Step 4: Advanced Settings, CSV Exports & Database Backup', () => {
  let adminCookie = '';
  let clientCookie = '';
  let companyId = 0;
  let initialBackupFilename = '';

  const fakeGeminiSecret = 'AIzaSyFakeSecretGeminiKeyForMaskingCheck9876';
  const fakeAdminPassSecret = 'AdminSecretPasswordCheck!2026';

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.GEMINI_API_KEY = fakeGeminiSecret;
    process.env.ADMIN_EMAIL = 'admin.cabinet@smartcompta.ma';
    process.env.ADMIN_PASSWORD = fakeAdminPassSecret;
    delete process.env.BACKUP_DIR;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcompta-p8s4-'));
    const dbPath = path.join(tempDir, 'smart_compta.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);

    const app = createApiApp({ loginMaxAttempts: 200, aiMaxRequests: 200 });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // Login as admin (via env credentials)
    const loginRes = await apiCall('/api/auth/admin/login', {
      method: 'POST',
      body: {
        email: 'admin.cabinet@smartcompta.ma',
        password: fakeAdminPassSecret,
      },
    });
    assert.equal(loginRes.status, 200);
    adminCookie = loginRes.cookie;

    // Create a client with special characters & CSV formula-injection payload
    const clientRes = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: '=CMD|\' /C calc\'!A0 "Atlas, Conseil"\nLigne2',
        legalForm: 'SARL',
        ifNumber: '99887766',
        iceNumber: '001122334455667',
        city: 'Casablanca',
        email: 'atlas@conseil.ma',
        notes: '+SUM(1;2) test note',
        customAccessCode: 'ClientAtlas2026!',
      },
    });
    assert.equal(clientRes.status, 201);
    companyId = clientRes.data.company.id;

    // Login as client
    const clientLoginRes = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '99887766', accessCode: 'ClientAtlas2026!' },
    });
    assert.equal(clientLoginRes.status, 200);
    clientCookie = clientLoginRes.cookie;

    // Create quotation, invoice, payment, expense & cash correction for CSV exports
    const today = getCasablancaToday();

    const quoteRes = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId,
        issueDate: today,
        validUntil: today,
        notes: '-100+evil\tformula',
        items: [
          {
            label: '@Prestation "Comptable", mensuelle',
            quantity: 1,
            unitLabel: 'mois',
            pricingMode: 'FIXED',
            unitPrice: 2500,
            discountPercent: 0,
            tvaRate: 20,
            isTvaExempt: false,
          },
        ],
      },
    });
    assert.equal(quoteRes.status, 201);

    const invRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId,
        observations: '=2+2 Facture "Spéciale", 2026',
        issueDate: today,
        dueDate: today,
        status: 'Émise',
        items: [
          {
            label: 'Tenue comptable mensuelle',
            quantity: 1,
            unitLabel: 'mois',
            unitPrice: 3000,
            discountPercent: 0,
            tvaRate: 20,
            isTvaExempt: false,
          },
        ],
      },
    });
    assert.equal(invRes.status, 201);
    const invoiceId = invRes.data.invoice.id;

    const payRes = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId,
        amount: 1800,
        paymentDate: today,
        paymentMethod: 'Virement bancaire',
        paymentReference: '+VIR-2026-001',
        observation: 'Acompte initial',
      },
    });
    assert.equal(payRes.status, 201);

    const catRes = await apiCall('/api/admin/finance/settings', {
      cookie: adminCookie,
    });
    assert.equal(catRes.status, 200);
    const categoryId = catRes.data.expenseCategories[0].id;

    const expRes = await apiCall('/api/admin/finance/expenses', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryId,
        description: '@Fourniture "Bureau", urgent',
        supplier: '=SupplierEvil()',
        expenseDate: today,
        amount: 450,
        paymentMethod: 'Espèces',
        paymentStatus: 'PAYÉE',
      },
    });
    assert.equal(expRes.status, 201);

    const corrRes = await apiCall('/api/admin/finance/treasury/corrections', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        movementDate: today,
        direction: 'IN',
        amount: 1000,
        label: '=Apport "Caisse"',
        notes: 'Correction test Phase 8 Step 4',
      },
    });
    assert.equal(corrRes.status, 201);
  });

  after(async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
    delete process.env.BACKUP_DIR;
    delete process.env.DB_PATH;
    delete process.env.DATA_DIR;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Enforces admin-only settings access and strictly masks server secrets', async () => {
    // Unauthenticated
    const unauth = await apiCall('/api/admin/settings/overview');
    assert.equal(unauth.status, 401);

    // Client forbidden on all admin settings routes
    const clientOverview = await apiCall('/api/admin/settings/overview', {
      cookie: clientCookie,
    });
    assert.equal(clientOverview.status, 403);

    const clientSecurity = await apiCall('/api/admin/settings/security', {
      method: 'PUT',
      cookie: clientCookie,
      body: { sessionTtlHours: 24 },
    });
    assert.equal(clientSecurity.status, 403);

    const clientBiz = await apiCall('/api/admin/settings/business', {
      method: 'PUT',
      cookie: clientCookie,
      body: {
        cabinetName: 'Hacked',
        defaultTvaRate: 20,
        quotationPrefix: 'DEV',
        quotationValidityDays: 30,
      },
    });
    assert.equal(clientBiz.status, 403);

    // Admin access succeeds and never leaks secrets
    const adminOverview = await apiCall('/api/admin/settings/overview', {
      cookie: adminCookie,
    });
    assert.equal(adminOverview.status, 200);
    assert.equal(adminOverview.data.ai.apiKeyConfigured, true);
    assert.equal(adminOverview.data.security.envControlled, true);

    const serialized = JSON.stringify(adminOverview.data);
    assert.equal(serialized.includes(fakeGeminiSecret), false);
    assert.equal(serialized.includes(fakeAdminPassSecret), false);
    assert.equal(serialized.toLowerCase().includes('apikey"'), false);
    assert.equal(serialized.toLowerCase().includes('passwordhash'), false);
  });

  it('2. Persists unified cabinet, currency, timezone, security TTL, AI & tax reminder settings', async () => {
    // Invalid currency/timezone rejected
    const badCurrency = await apiCall('/api/admin/settings/business', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        cabinetName: 'Cabinet Maroc Expertise',
        currency: '123',
        defaultTvaRate: 20,
        quotationPrefix: 'DEV',
        quotationValidityDays: 30,
      },
    });
    assert.equal(badCurrency.status, 400);

    const badTz = await apiCall('/api/admin/settings/business', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        cabinetName: 'Cabinet Maroc Expertise',
        timezone: 'Mars/Olympus',
        defaultTvaRate: 20,
        quotationPrefix: 'DEV',
        quotationValidityDays: 30,
      },
    });
    assert.equal(badTz.status, 400);

    // Valid update
    const saveBiz = await apiCall('/api/admin/settings/business', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        cabinetName: 'Cabinet Maroc Expertise',
        city: 'Rabat',
        email: 'direction@maroc-expertise.ma',
        currency: 'MAD',
        timezone: 'Africa/Casablanca',
        defaultTvaRate: 14,
        quotationPrefix: 'DEVX',
        quotationValidityDays: 45,
        defaultPaymentTerms: 'Paiement à 30 jours',
        defaultConditions: 'Selon lettre de mission',
      },
    });
    assert.equal(saveBiz.status, 200);
    assert.equal(saveBiz.data.settings.cabinetName, 'Cabinet Maroc Expertise');
    assert.equal(saveBiz.data.settings.defaultTvaRate, 14);
    assert.equal(saveBiz.data.settings.quotationPrefix, 'DEVX');

    // Update security session TTL and verify new login uses updated TTL
    const badTtl = await apiCall('/api/admin/settings/security', {
      method: 'PUT',
      cookie: adminCookie,
      body: { sessionTtlHours: 500 },
    });
    assert.equal(badTtl.status, 400);

    const saveSec = await apiCall('/api/admin/settings/security', {
      method: 'PUT',
      cookie: adminCookie,
      body: { sessionTtlHours: 24 },
    });
    assert.equal(saveSec.status, 200);
    assert.equal(saveSec.data.security.sessionTtlHours, 24);

    // Fresh login should create a 24h session
    const relogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '99887766', accessCode: 'ClientAtlas2026!' },
    });
    assert.equal(relogin.status, 200);
    const db = getDb();
    const latestSession = db
      .prepare(
        `SELECT (julianday(expires_at) - julianday(created_at)) * 24 AS ttl_hours
         FROM sessions
         ORDER BY id DESC
         LIMIT 1`
      )
      .get() as { ttl_hours: number };
    assert.ok(Math.abs(latestSession.ttl_hours - 24) < 0.05);

    // Update AI & Reminder rules
    const saveAi = await apiCall('/api/admin/ai/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        clientAccessEnabled: true,
        maxMessagesPerUser: 150,
        maxMessageLength: 3500,
        dailyUsageLimit: 30,
        enableWebSearch: false,
      },
    });
    assert.equal(saveAi.status, 200);

    const overviewAfter = await apiCall('/api/admin/settings/overview', {
      cookie: adminCookie,
    });
    assert.equal(overviewAfter.status, 200);
    assert.equal(overviewAfter.data.security.sessionTtlHours, 24);
    assert.equal(overviewAfter.data.ai.settings.clientAccessEnabled, true);
    assert.equal(overviewAfter.data.ai.settings.enableWebSearch, false);

    if (overviewAfter.data.reminders.length > 0) {
      const rule = overviewAfter.data.reminders[0];
      const updRule = await apiCall(
        `/api/admin/deadlines/reminder-settings/${encodeURIComponent(rule.ruleKey)}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            enabled: rule.enabled,
            offsetDays: 5,
            channelInternal: true,
            channelEmailPrepared: true,
          },
        }
      );
      assert.equal(updRule.status, 200);
      assert.equal(updRule.data.setting.offsetDays, 5);
    }
  });

  it('3. Exports all 7 CSV datasets with UTF-8 BOM, RFC 4180 escaping, formula injection protection & admin auth', async () => {
    const endpoints = [
      '/api/admin/exports/clients.csv',
      '/api/admin/exports/quotations.csv',
      '/api/admin/exports/invoices.csv',
      '/api/admin/exports/payments.csv',
      '/api/admin/exports/expenses.csv',
      '/api/admin/exports/cash-movements.csv',
      '/api/admin/exports/audit-logs.csv',
    ];

    for (const ep of endpoints) {
      const clientForbidden = await fetchBinary(ep, clientCookie);
      assert.equal(clientForbidden.status, 403, `Expected 403 for client on ${ep}`);

      const adminRes = await fetchBinary(ep, adminCookie);
      assert.equal(adminRes.status, 200, `Expected 200 for admin on ${ep}`);
      assert.ok(adminRes.contentType.includes('text/csv'));
      assert.ok(adminRes.contentDisposition.includes('attachment;'));

      // UTF-8 BOM check: EF BB BF
      assert.equal(adminRes.buffer[0], 0xef);
      assert.equal(adminRes.buffer[1], 0xbb);
      assert.equal(adminRes.buffer[2], 0xbf);
    }

    // Verify escaping & formula neutralization on clients.csv
    const clientsCsvRes = await fetchBinary(
      '/api/admin/exports/clients.csv',
      adminCookie
    );
    const clientsText = clientsCsvRes.buffer.toString('utf8').slice(1);
    assert.ok(clientsText.startsWith('ID,Raison sociale,Forme juridique,'));
    // Dangerous leading '=' neutralized with leading single quote, quotes doubled
    assert.ok(clientsText.includes("'=CMD|' /C calc'!A0 \"\"Atlas, Conseil\"\"\nLigne2"));

    // Verify quotations.csv neutralizes leading '-' and '@'
    const quotationsRes = await fetchBinary(
      '/api/admin/exports/quotations.csv',
      adminCookie
    );
    const quotationsText = quotationsRes.buffer.toString('utf8').slice(1);
    assert.ok(quotationsText.includes('Total TTC (MAD)'));
    assert.ok(quotationsText.includes("'-100+evil\tformula"));
    assert.ok(quotationsText.includes('3000.00')); // 2500 * 1.20

    // Verify invoices.csv date filtering & MAD totals
    const invoicesRes = await fetchBinary(
      `/api/admin/exports/invoices.csv?dateFrom=${getCasablancaToday()}&dateTo=${getCasablancaToday()}`,
      adminCookie
    );
    const invoicesText = invoicesRes.buffer.toString('utf8').slice(1);
    assert.ok(invoicesText.includes("'=2+2 Facture \"\"Spéciale\"\", 2026"));
    assert.ok(invoicesText.includes('3600.00'));
    assert.ok(invoicesText.includes('1800.00'));

    const emptyWindowInvoices = await fetchBinary(
      '/api/admin/exports/invoices.csv?dateFrom=2000-01-01&dateTo=2000-01-02',
      adminCookie
    );
    const emptyLines = emptyWindowInvoices.buffer
      .toString('utf8')
      .slice(1)
      .trim()
      .split('\r\n');
    assert.equal(emptyLines.length, 1); // Header only

    // Verify payments.csv neutralizes leading '+'
    const paymentsRes = await fetchBinary(
      '/api/admin/exports/payments.csv',
      adminCookie
    );
    const paymentsText = paymentsRes.buffer.toString('utf8').slice(1);
    assert.ok(paymentsText.includes("'+VIR-2026-001"));

    // Verify expenses & cash movements
    const expensesRes = await fetchBinary(
      '/api/admin/exports/expenses.csv',
      adminCookie
    );
    const expensesText = expensesRes.buffer.toString('utf8').slice(1);
    assert.ok(expensesText.includes("'@Fourniture \"\"Bureau\"\", urgent"));
    assert.ok(expensesText.includes("'=SupplierEvil()"));

    const cashRes = await fetchBinary(
      '/api/admin/exports/cash-movements.csv',
      adminCookie
    );
    const cashText = cashRes.buffer.toString('utf8').slice(1);
    assert.ok(cashText.includes("'=Apport \"\"Caisse\"\""));
  });

  it('4. Creates WAL-safe verified SQLite backups, enforces non-/tmp policy, lists & downloads securely', async () => {
    // Verify explicit BACKUP_DIR=/tmp is strictly rejected
    const prevBackupDir = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = path.join(os.tmpdir(), 'forbidden-backups');
    assert.throws(() => getPersistentBackupsDir());
    if (prevBackupDir === undefined) {
      delete process.env.BACKUP_DIR;
    } else {
      process.env.BACKUP_DIR = prevBackupDir;
    }

    // Confirm active DB is in WAL mode and write a fresh row directly so WAL has uncheckpointed data
    const db = getDb();
    const jm = db.pragma('journal_mode', { simple: true }) as string;
    assert.equal(jm.toLowerCase(), 'wal');

    db.prepare(
      `INSERT INTO companies (company_name, legal_form, if_number, city, status, access_code_hash)
       VALUES (?, 'SAS', ?, 'Tanger', 'ACTIVE', 'hash')`
    ).run('WAL Capture SARL', '77665544');

    // Client forbidden on backup endpoints
    const clientList = await apiCall('/api/admin/backups', {
      cookie: clientCookie,
    });
    assert.equal(clientList.status, 403);

    const clientCreate = await apiCall('/api/admin/backups', {
      method: 'POST',
      cookie: clientCookie,
      body: {},
    });
    assert.equal(clientCreate.status, 403);

    // Admin creates backup
    const createRes = await apiCall('/api/admin/backups', {
      method: 'POST',
      cookie: adminCookie,
      body: { notes: 'Snapshot avant test restauration' },
    });
    assert.equal(createRes.status, 201);
    initialBackupFilename = createRes.data.backup.filename;
    assert.equal(createRes.data.backup.status, 'VALID');
    assert.equal(createRes.data.backup.integrityResult, 'ok');
    assert.ok(createRes.data.backup.sizeBytes > 1024);

    // Inspect created backup file directly with SQLite readonly
    const backupFilePath = path.join(
      getPersistentBackupsDir(),
      initialBackupFilename
    );
    assert.equal(fs.existsSync(backupFilePath), true);

    const checkDb = new Database(backupFilePath, { readonly: true });
    try {
      const integrity = checkDb.pragma('integrity_check', {
        simple: true,
      }) as string;
      assert.equal(integrity, 'ok');

      const walCompany = checkDb
        .prepare('SELECT company_name FROM companies WHERE if_number = ?')
        .get('77665544') as { company_name: string } | undefined;
      assert.equal(walCompany?.company_name, 'WAL Capture SARL');
    } finally {
      checkDb.close();
    }

    // List backups
    const listRes = await apiCall('/api/admin/backups', {
      cookie: adminCookie,
    });
    assert.equal(listRes.status, 200);
    assert.ok(
      listRes.data.backups.some(
        (b: any) =>
          b.filename === initialBackupFilename && b.status === 'VALID'
      )
    );

    // Secure download
    const dlRes = await fetchBinary(
      `/api/admin/backups/${encodeURIComponent(initialBackupFilename)}/download`,
      adminCookie
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.contentType, 'application/octet-stream');
    assert.deepEqual(dlRes.buffer, fs.readFileSync(backupFilePath));

    // Path traversal & invalid filename rejection
    for (const badName of [
      '..%2Fsmart_compta.sqlite',
      'evil..sqlite',
      'not_sqlite.txt',
      'sub/file.sqlite',
    ]) {
      const travRes = await fetchBinary(
        `/api/admin/backups/${badName}/download`,
        adminCookie
      );
      assert.ok(
        travRes.status === 400 || travRes.status === 404,
        `Expected 400/404 for traversal ${badName}, got ${travRes.status}`
      );
    }
  });

  it('5. Rejects invalid backups, creates automatic pre-restore safety backup, restores safely & preserves existing data/backups', async () => {
    // 1. Confirmation required
    const noConfirm = await apiCall(
      `/api/admin/backups/${encodeURIComponent(initialBackupFilename)}/restore`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { confirmation: 'OUI' },
      }
    );
    assert.equal(noConfirm.status, 400);

    // 2. Reject invalid non-SQLite upload
    const corruptRes = await uploadRestoreCall(
      adminCookie,
      Buffer.from('NOT_A_SQLITE_FILE_CORRUPT_DATA', 'utf8'),
      'corrupt.sqlite',
      'RESTAURER'
    );
    assert.equal(corruptRes.status, 400);

    // 3. Reject incompatible SQLite DB (missing SMART COMPTA tables)
    const foreignDbPath = path.join(tempDir, 'foreign.sqlite');
    const foreignDb = new Database(foreignDbPath);
    foreignDb.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY, name TEXT);');
    foreignDb.close();
    const foreignBuffer = fs.readFileSync(foreignDbPath);

    const incompatibleRes = await uploadRestoreCall(
      adminCookie,
      foreignBuffer,
      'foreign.sqlite',
      'RESTAURER'
    );
    assert.equal(incompatibleRes.status, 400);

    // 4. Add a post-backup client, then restore initialBackupFilename
    const postClientRes = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Post Backup Client SARL',
        legalForm: 'SARL',
        ifNumber: '55443322',
        city: 'Fès',
        customAccessCode: 'PostBackup2026!',
      },
    });
    assert.equal(postClientRes.status, 201);

    // Client forbidden on restore
    const clientRestore = await apiCall(
      `/api/admin/backups/${encodeURIComponent(initialBackupFilename)}/restore`,
      {
        method: 'POST',
        cookie: clientCookie,
        body: { confirmation: 'RESTAURER' },
      }
    );
    assert.equal(clientRestore.status, 403);

    // Admin restores initial backup
    const restoreRes = await apiCall(
      `/api/admin/backups/${encodeURIComponent(initialBackupFilename)}/restore`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { confirmation: 'RESTAURER' },
      }
    );
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.ok, true);
    assert.equal(restoreRes.data.safetyBackup.kind, 'PRE_RESTORE');
    assert.equal(restoreRes.data.safetyBackup.status, 'VALID');
    assert.equal(restoreRes.data.journalMode?.toLowerCase(), 'wal');

    // Verify pre-backup data is preserved and post-backup row is reverted
    const activeDb = getDb();
    const preClient = activeDb
      .prepare('SELECT id FROM companies WHERE if_number = ?')
      .get('99887766') as { id: number } | undefined;
    assert.ok(preClient && preClient.id === companyId);

    const revertedPostClient = activeDb
      .prepare('SELECT id FROM companies WHERE if_number = ?')
      .get('55443322');
    assert.equal(revertedPostClient, undefined);

    // Verify automatic safety backup contains the post-backup client & existing backups were NOT deleted
    const backupsAfter = await apiCall('/api/admin/backups', {
      cookie: adminCookie,
    });
    assert.equal(backupsAfter.status, 200);
    const names = backupsAfter.data.backups.map((b: any) => b.filename);
    assert.ok(names.includes(initialBackupFilename));
    assert.ok(names.includes(restoreRes.data.safetyBackup.filename));

    const safetyDb = new Database(
      path.join(
        getPersistentBackupsDir(),
        restoreRes.data.safetyBackup.filename
      ),
      { readonly: true }
    );
    try {
      const captured = safetyDb
        .prepare('SELECT company_name FROM companies WHERE if_number = ?')
        .get('55443322') as { company_name: string } | undefined;
      assert.equal(captured?.company_name, 'Post Backup Client SARL');
    } finally {
      safetyDb.close();
    }
  });

  it('6. Issues Secure; SameSite=None; Partitioned session cookies behind HTTPS reverse proxy and authenticates all backup endpoints', async () => {
    // Unauthenticated POST backup -> 401
    const unauthBackup = await apiCall('/api/admin/backups', {
      method: 'POST',
      body: {},
    });
    assert.equal(unauthBackup.status, 401);

    // HTTP localhost login stays SameSite=Lax (no Secure)
    const localLoginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SmartCompta',
      },
      body: JSON.stringify({
        email: 'admin.cabinet@smartcompta.ma',
        password: fakeAdminPassSecret,
      }),
    });
    assert.equal(localLoginRes.status, 200);
    const localSetCookie = localLoginRes.headers.get('set-cookie') || '';
    assert.ok(localSetCookie.includes('SameSite=Lax'));
    assert.equal(localSetCookie.includes('SameSite=None'), false);

    // Simulated Cloud Run + Nginx HTTPS iframe proxy where Nginx overwrote X-Forwarded-Proto to http
    const proxyHost = 'ais-dev-example.europe-west3.run.app';
    const proxyOrigin = `https://${proxyHost}`;
    const proxyLoginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SmartCompta',
        'X-Forwarded-Proto': 'http',
        'X-Forwarded-Host': proxyHost,
        Origin: proxyOrigin,
        Referer: `${proxyOrigin}/`,
      },
      body: JSON.stringify({
        email: 'admin.cabinet@smartcompta.ma',
        password: fakeAdminPassSecret,
      }),
    });
    assert.equal(proxyLoginRes.status, 200);
    const proxySetCookie = proxyLoginRes.headers.get('set-cookie') || '';
    assert.ok(proxySetCookie.includes('HttpOnly'));
    assert.ok(proxySetCookie.includes('Secure'));
    assert.ok(proxySetCookie.includes('SameSite=None'));
    assert.ok(proxySetCookie.includes('Partitioned'));
    assert.equal(proxySetCookie.includes('SameSite=Lax'), false);

    const proxyCookie = proxySetCookie.split(';')[0];

    // Missing CSRF header on POST /api/admin/backups -> 403 even with valid admin session
    const missingCsrf = await fetch(`${baseUrl}/api/admin/backups`, {
      method: 'POST',
      headers: {
        Cookie: proxyCookie,
        'Content-Type': 'application/json',
        'X-Forwarded-Host': proxyHost,
        Origin: proxyOrigin,
      },
      body: JSON.stringify({ notes: 'Sans en-tête CSRF' }),
    });
    assert.equal(missingCsrf.status, 403);

    // Authenticated POST /api/admin/backups behind HTTPS proxy succeeds -> 201
    const createRes = await fetch(`${baseUrl}/api/admin/backups`, {
      method: 'POST',
      headers: {
        Cookie: proxyCookie,
        'Content-Type': 'application/json',
        'X-Requested-With': 'SmartCompta',
        'X-Forwarded-Proto': 'http',
        'X-Forwarded-Host': proxyHost,
        Origin: proxyOrigin,
      },
      body: JSON.stringify({ notes: 'Sauvegarde via proxy HTTPS' }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      backup: { filename: string; status: string };
    };
    assert.equal(createdJson.backup.status, 'VALID');

    // Listing, download and restore all succeed using the same session cookie
    const listRes = await fetch(`${baseUrl}/api/admin/backups`, {
      method: 'GET',
      headers: {
        Cookie: proxyCookie,
        'X-Requested-With': 'SmartCompta',
      },
    });
    assert.equal(listRes.status, 200);

    const dlRes = await fetch(
      `${baseUrl}/api/admin/backups/${encodeURIComponent(createdJson.backup.filename)}/download`,
      {
        method: 'GET',
        headers: {
          Cookie: proxyCookie,
          'X-Requested-With': 'SmartCompta',
        },
      }
    );
    assert.equal(dlRes.status, 200);

    const restoreRes = await fetch(
      `${baseUrl}/api/admin/backups/${encodeURIComponent(createdJson.backup.filename)}/restore`,
      {
        method: 'POST',
        headers: {
          Cookie: proxyCookie,
          'Content-Type': 'application/json',
          'X-Requested-With': 'SmartCompta',
          'X-Forwarded-Proto': 'http',
          'X-Forwarded-Host': proxyHost,
          Origin: proxyOrigin,
        },
        body: JSON.stringify({ confirmation: 'RESTAURER' }),
      }
    );
    assert.equal(restoreRes.status, 200);

    // Logout clears cookie with matching Secure; SameSite=None; Partitioned attributes
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: proxyCookie,
        'X-Requested-With': 'SmartCompta',
        'X-Forwarded-Proto': 'http',
        'X-Forwarded-Host': proxyHost,
        Origin: proxyOrigin,
      },
    });
    assert.equal(logoutRes.status, 200);
    const clearCookie = logoutRes.headers.get('set-cookie') || '';
    assert.ok(clearCookie.includes('Max-Age=0'));
    assert.ok(clearCookie.includes('Secure'));
    assert.ok(clearCookie.includes('SameSite=None'));
    assert.ok(clearCookie.includes('Partitioned'));
  });
});
