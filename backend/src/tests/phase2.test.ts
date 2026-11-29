import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';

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

describe('SMART COMPTA — Phase 2: Gestion complète des Clients & Portail Entreprise', () => {
  let adminCookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company1Code = '';
  let company2Code = '';
  let company1Cookie = '';

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p2-'));
    const dbPath = path.join(tempDir, 'test-p2.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);

    const app = createApiApp({ loginMaxAttempts: 50, loginWindowMs: 60_000 });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const boot = await apiCall('/api/auth/bootstrap', {
      method: 'POST',
      body: {
        email: 'cabinet@smartcompta.ma',
        fullName: 'Cabinet Maroc',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 002 appliquée (city, is_archived, archived_at)', () => {
    const db = getDb();
    const migrations = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number }>;
    const versions = migrations.map((m) => m.version);
    assert.ok(versions.includes(1) && versions.includes(2));
  });

  it('2. Création de sociétés avec notes internes Admin et code d’accès haché bcrypt', async () => {
    const create1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'CASABLANCA IMPORT SARL',
        legalForm: 'SARL',
        ifNumber: '11223344',
        iceNumber: '001122334000055',
        rcNumber: 'RC-90812',
        cnssNumber: '4455667',
        address: "15 Bd d'Anfa",
        city: 'Casablanca',
        phone: '+212 522 11 22 33',
        email: 'contact@casaimport.ma',
        mainActivity: 'Import-Export',
        taxRegime: 'Régime du Résultat Net Réel (RNR)',
        accountingNotes: 'NOTE SECRETE ADMIN: TVA trimestrielle à vérifier',
        status: 'ACTIVE',
      },
    });

    assert.equal(create1.status, 201);
    assert.equal(create1.data.company.companyName, 'CASABLANCA IMPORT SARL');
    assert.equal(create1.data.company.city, 'Casablanca');
    assert.ok(create1.data.generatedAccessCode.startsWith('SC-'));
    company1Id = create1.data.company.id;
    company1Code = create1.data.generatedAccessCode;

    // Verify stored hash is bcrypt and not plaintext
    const db = getDb();
    const row = db
      .prepare('SELECT access_code_hash FROM companies WHERE id = ?')
      .get(company1Id) as { access_code_hash: string };
    assert.ok(row.access_code_hash.startsWith('$2'));
    assert.notEqual(row.access_code_hash, company1Code);

    const create2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'RABAT CONSEIL SAS',
        legalForm: 'SAS',
        ifNumber: '99887766',
        iceNumber: '009988776000011',
        rcNumber: 'RC-55441',
        city: 'Rabat',
        mainActivity: 'Conseil juridique et financier',
        accountingNotes: 'NOTE SECRETE SOCIETE 2',
      },
    });
    assert.equal(create2.status, 201);
    company2Id = create2.data.company.id;
    company2Code = create2.data.generatedAccessCode;
    assert.notEqual(company1Code, company2Code);
  });

  it('3. Unicité stricte de l’IF et de l’ICE', async () => {
    const dupIf = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'AUTRE SOCIETE SARL',
        legalForm: 'SARL',
        ifNumber: '11223344',
        iceNumber: '007777777000077',
      },
    });
    assert.equal(dupIf.status, 409);

    const dupIce = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'AUTRE SOCIETE 2 SARL',
        legalForm: 'SARL',
        ifNumber: '77665544',
        iceNumber: '001122334000055',
      },
    });
    assert.equal(dupIce.status, 409);

    // Multiple companies without ICE (null) are allowed
    const noIceA = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'AUTO ENTREPRENEUR NORD',
        legalForm: 'Auto-entrepreneur',
        ifNumber: '66554433',
      },
    });
    assert.equal(noIceA.status, 201);
  });

  it('4. Modification d’une entreprise, liste paginée et recherche multi-critères', async () => {
    const editRes = await apiCall(`/api/admin/clients/${company1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        companyName: 'CASABLANCA IMPORT EXPORT SARL',
        legalForm: 'SARL',
        ifNumber: '11223344',
        iceNumber: '001122334000055',
        rcNumber: 'RC-90812',
        city: 'Tanger',
        mainActivity: 'Logistique & Import',
        accountingNotes: 'NOTE MISE A JOUR ADMIN',
        status: 'ACTIVE',
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.company.city, 'Tanger');

    // List with pagination
    const listPage1 = await apiCall('/api/admin/clients?page=1&pageSize=2', {
      cookie: adminCookie,
    });
    assert.equal(listPage1.status, 200);
    assert.equal(listPage1.data.items.length, 2);
    assert.equal(listPage1.data.total, 3);
    assert.equal(listPage1.data.totalPages, 2);

    // Search by IF, ICE, RC, and name
    const byIf = await apiCall('/api/admin/clients?search=99887766', {
      cookie: adminCookie,
    });
    assert.equal(byIf.data.items.length, 1);
    assert.equal(byIf.data.items[0].id, company2Id);

    const byIce = await apiCall('/api/admin/clients?search=001122334000055', {
      cookie: adminCookie,
    });
    assert.equal(byIce.data.items.length, 1);
    assert.equal(byIce.data.items[0].id, company1Id);

    const byRc = await apiCall('/api/admin/clients?search=RC-55441', {
      cookie: adminCookie,
    });
    assert.equal(byRc.data.items.length, 1);
    assert.equal(byRc.data.items[0].id, company2Id);

    // Filter by legal form
    const byForm = await apiCall('/api/admin/clients?legalForm=SAS', {
      cookie: adminCookie,
    });
    assert.equal(byForm.data.items.length, 1);
    assert.equal(byForm.data.items[0].id, company2Id);
  });

  it('5. Connexion client, isolation stricte et masquage des notes internes & journaux admin', async () => {
    const login1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '11223344', accessCode: company1Code },
    });
    assert.equal(login1.status, 200);
    company1Cookie = login1.cookie;

    // Ensure login response omits internal notes and access code hash
    assert.equal(login1.data.user.accountingNotes, undefined);
    assert.equal(login1.data.user.accounting_notes, undefined);
    assert.equal(login1.data.user.accessCodeHash, undefined);

    // Client overview returns ONLY Company 1 and NEVER internal notes or admin audit logs
    const overview = await apiCall(
      `/api/client/overview?companyId=${company2Id}`,
      { cookie: company1Cookie }
    );
    assert.equal(overview.status, 200);
    assert.equal(overview.data.company.id, company1Id);
    assert.equal(overview.data.company.city, 'Tanger');
    assert.equal(overview.data.company.accountingNotes, undefined);
    assert.equal(overview.data.company.accounting_notes, undefined);

    // Ensure no admin audit actions appear in client recentActivity
    const actions = (overview.data.recentActivity || []).map(
      (a: any) => a.action
    );
    assert.ok(!actions.includes('ADMIN_BOOTSTRAP'));
    assert.ok(!actions.includes('CLIENT_CREATE'));
    assert.ok(!actions.includes('CLIENT_UPDATE'));

    // Serialize whole payload and assert secret admin note never appears
    const serialized = JSON.stringify(overview.data);
    assert.ok(!serialized.includes('NOTE MISE A JOUR ADMIN'));
    assert.ok(!serialized.includes('NOTE SECRETE SOCIETE 2'));
    assert.ok(!serialized.includes('RABAT CONSEIL SAS'));
  });

  it('6. Blocage de l’accès Client aux routes Admin de gestion client', async () => {
    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/admin/clients' },
      { method: 'GET', path: `/api/admin/clients/${company1Id}` },
      { method: 'GET', path: `/api/admin/clients/${company2Id}` },
      {
        method: 'POST',
        path: '/api/admin/clients',
        body: { companyName: 'HACK', legalForm: 'SARL', ifNumber: '000011' },
      },
      {
        method: 'PUT',
        path: `/api/admin/clients/${company1Id}`,
        body: { companyName: 'HACK', legalForm: 'SARL', ifNumber: '11223344' },
      },
      {
        method: 'PATCH',
        path: `/api/admin/clients/${company1Id}/status`,
        body: { status: 'SUSPENDED' },
      },
      {
        method: 'POST',
        path: `/api/admin/clients/${company1Id}/reset-access-code`,
      },
      {
        method: 'POST',
        path: `/api/admin/clients/${company1Id}/archive`,
      },
      {
        method: 'DELETE',
        path: `/api/admin/clients/${company1Id}`,
        body: { confirmIfNumber: '11223344' },
      },
    ];

    for (const ep of endpoints) {
      const res = await apiCall(ep.path, {
        method: ep.method,
        body: ep.body,
        cookie: company1Cookie,
      });
      assert.equal(
        res.status,
        403,
        `Client must receive 403 on ${ep.method} ${ep.path}`
      );
    }
  });

  it('7. Réinitialisation du code d’accès client invalide l’ancien code et les sessions actives', async () => {
    const resetRes = await apiCall(
      `/api/admin/clients/${company1Id}/reset-access-code`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: {},
      }
    );
    assert.equal(resetRes.status, 200);
    const newCode = resetRes.data.generatedAccessCode;
    assert.ok(newCode && newCode !== company1Code);

    // Existing session for company 1 must be revoked
    const oldSessionCheck = await apiCall('/api/client/overview', {
      cookie: company1Cookie,
    });
    assert.equal(oldSessionCheck.status, 401);

    // Old access code must fail
    const oldCodeLogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '11223344', accessCode: company1Code },
    });
    assert.equal(oldCodeLogin.status, 401);

    // New access code works
    const newCodeLogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '11223344', accessCode: newCode },
    });
    assert.equal(newCodeLogin.status, 200);
    company1Cookie = newCodeLogin.cookie;
    company1Code = newCode;
  });

  it('8. Suspension et réactivation du compte client', async () => {
    const suspendRes = await apiCall(
      `/api/admin/clients/${company1Id}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'SUSPENDED' },
      }
    );
    assert.equal(suspendRes.status, 200);
    assert.equal(suspendRes.data.company.status, 'SUSPENDED');

    // Active session immediately blocked
    const sessionCheck = await apiCall('/api/client/overview', {
      cookie: company1Cookie,
    });
    assert.equal(sessionCheck.status, 401);

    // Login blocked with 403
    const blockedLogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '11223344', accessCode: company1Code },
    });
    assert.equal(blockedLogin.status, 403);

    // Reactivate
    const activateRes = await apiCall(
      `/api/admin/clients/${company1Id}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'ACTIVE' },
      }
    );
    assert.equal(activateRes.status, 200);
    assert.equal(activateRes.data.company.status, 'ACTIVE');

    const restoredLogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '11223344', accessCode: company1Code },
    });
    assert.equal(restoredLogin.status, 200);
  });

  it('9. Archivage et suppression sécurisée avec restrictions', async () => {
    // Link a tax deadline to company2 so hard delete must be blocked
    const db = getDb();
    db.prepare(
      `INSERT INTO tax_deadlines (company_id, is_global, title, tax_category, due_date, status)
       VALUES (?, 0, 'TVA Test', 'TVA', '2026-12-20', 'À venir')`
    ).run(company2Id);

    const blockedDelete = await apiCall(`/api/admin/clients/${company2Id}`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { confirmIfNumber: '99887766' },
    });
    assert.equal(blockedDelete.status, 409);

    // Archive company2 instead
    const archiveRes = await apiCall(
      `/api/admin/clients/${company2Id}/archive`,
      {
        method: 'POST',
        cookie: adminCookie,
      }
    );
    assert.equal(archiveRes.status, 200);
    assert.equal(archiveRes.data.company.isArchived, true);
    assert.equal(archiveRes.data.company.status, 'SUSPENDED');

    // Archived company appears under ARCHIVED filter, not ALL
    const archivedList = await apiCall('/api/admin/clients?status=ARCHIVED', {
      cookie: adminCookie,
    });
    assert.equal(archivedList.data.items.length, 1);
    assert.equal(archivedList.data.items[0].id, company2Id);

    // Company without linked records requires exact IF confirmation to delete
    const badConfirm = await apiCall(`/api/admin/clients/${company1Id}`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { confirmIfNumber: 'WRONG-IF' },
    });
    assert.equal(badConfirm.status, 400);

    const validDelete = await apiCall(`/api/admin/clients/${company1Id}`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { confirmIfNumber: '11223344' },
    });
    assert.equal(validDelete.status, 200);
  });
});
