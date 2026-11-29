import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import {
  generateAccessCode,
  hashSecret,
} from '../services/auth.service.ts';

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

describe('SMART COMPTA — Phase 1: Architecture, Base de données, Authentification & Tableau de bord', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-test-'));
    const dbPath = path.join(tempDir, 'test.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);
    // Re-run migrations to verify idempotency
    runMigrations(db);

    const app = createApiApp({ loginMaxAttempts: 25, loginWindowMs: 60_000 });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  let adminCookie = '';
  let clientACookie = '';
  let clientBCookie = '';
  let companyAId = 0;
  let companyBId = 0;
  const companyAAccessCode = generateAccessCode();
  const companyBAccessCode = generateAccessCode();

  it('1. Health check & migration idempotency', async () => {
    const res = await apiCall('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.timezone, 'Africa/Casablanca');

    const db = getDb();
    const migrations = db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number; name: string }>;
    assert.ok(migrations.length >= 1);
    assert.equal(migrations[0].version, 1);

    const settings = db
      .prepare('SELECT cabinet_name, currency, timezone FROM settings WHERE id = 1')
      .get() as { cabinet_name: string; currency: string; timezone: string };
    assert.equal(settings.cabinet_name, 'SMART COMPTA');
    assert.equal(settings.currency, 'MAD');
  });

  it('2. Protection CSRF sur les requêtes mutantes', async () => {
    const res = await apiCall('/api/auth/admin/login', {
      method: 'POST',
      body: { email: 'test@cabinet.ma', password: 'Password123!' },
      csrf: false,
    });
    assert.equal(res.status, 403);
  });

  it('3. Configuration initiale Admin (bootstrap) avec hachage bcrypt et verrouillage', async () => {
    const statusBefore = await apiCall('/api/auth/status');
    assert.equal(statusBefore.status, 200);
    assert.equal(statusBefore.data.requiresBootstrap, true);

    const bootstrapRes = await apiCall('/api/auth/bootstrap', {
      method: 'POST',
      body: {
        email: 'expert@smartcompta.ma',
        fullName: 'Cabinet Expertise Casablanca',
        password: 'SuperSecurePassword2026!',
      },
    });
    assert.equal(bootstrapRes.status, 201);
    assert.equal(bootstrapRes.data.role, 'ADMIN');
    assert.ok(bootstrapRes.headers.get('set-cookie')?.includes('HttpOnly'));

    // Verify password is stored as bcrypt hash, never plaintext
    const db = getDb();
    const adminRow = db
      .prepare('SELECT password_hash FROM admins WHERE email = ?')
      .get('expert@smartcompta.ma') as { password_hash: string };
    assert.ok(adminRow.password_hash.startsWith('$2'));
    assert.notEqual(adminRow.password_hash, 'SuperSecurePassword2026!');

    // Second bootstrap attempt must be rejected
    const secondBootstrap = await apiCall('/api/auth/bootstrap', {
      method: 'POST',
      body: {
        email: 'attacker@example.com',
        fullName: 'Attacker',
        password: 'AnotherPassword123!',
      },
    });
    assert.equal(secondBootstrap.status, 403);

    const statusAfter = await apiCall('/api/auth/status');
    assert.equal(statusAfter.data.requiresBootstrap, false);
  });

  it('4. Authentification Admin valide et rejet mot de passe erroné', async () => {
    const badLogin = await apiCall('/api/auth/admin/login', {
      method: 'POST',
      body: {
        email: 'expert@smartcompta.ma',
        password: 'MauvaisMotDePasse',
      },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await apiCall('/api/auth/admin/login', {
      method: 'POST',
      body: {
        email: 'expert@smartcompta.ma',
        password: 'SuperSecurePassword2026!',
      },
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.role, 'ADMIN');
    assert.ok(goodLogin.cookie);
    adminCookie = goodLogin.cookie;
  });

  it('5. Unicité IF/ICE, hachage bcrypt des codes d’accès et authentification Client', async () => {
    const db = getDb();
    const hashA = await hashSecret(companyAAccessCode);
    const hashB = await hashSecret(companyBAccessCode);

    const resA = db
      .prepare(
        `INSERT INTO companies (
          company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
          main_activity, tax_regime, accounting_notes, status, access_code_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'ATLAS NEGOCE SARL',
        'SARL',
        '40123456',
        '001234567000089',
        'RC-11223',
        'CNSS-9988',
        'Import-Export',
        'Régime du Résultat Net Réel (RNR)',
        'NOTE CONFIDENTIELLE CABINET',
        'ACTIVE',
        hashA
      );
    companyAId = Number(resA.lastInsertRowid);

    const resB = db
      .prepare(
        `INSERT INTO companies (
          company_name, legal_form, if_number, ice_number, status, access_code_hash
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        'MAGHREB TECH SAS',
        'SAS',
        '50987654',
        '009876543000012',
        'ACTIVE',
        hashB
      );
    companyBId = Number(resB.lastInsertRowid);

    // Verify IF uniqueness constraint
    assert.throws(() => {
      db.prepare(
        `INSERT INTO companies (company_name, if_number, status) VALUES (?, ?, ?)`
      ).run('DOUBLON SARL', '40123456', 'ACTIVE');
    }, /UNIQUE constraint failed/);

    // Verify stored hash is bcrypt and not plaintext
    const storedA = db
      .prepare('SELECT access_code_hash FROM companies WHERE id = ?')
      .get(companyAId) as { access_code_hash: string };
    assert.ok(storedA.access_code_hash.startsWith('$2'));
    assert.notEqual(storedA.access_code_hash, companyAAccessCode);

    // Client login with wrong code fails
    const badClient = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '40123456', accessCode: 'WRONG-CODE' },
    });
    assert.equal(badClient.status, 401);

    // Client A login succeeds
    const loginA = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '40123456', accessCode: companyAAccessCode },
    });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.data.role, 'CLIENT');
    assert.equal(loginA.data.user.companyName, 'ATLAS NEGOCE SARL');
    assert.equal(loginA.data.user.accounting_notes, undefined);
    assert.equal(loginA.data.user.access_code_hash, undefined);
    clientACookie = loginA.cookie;

    // Client B login succeeds independently
    const loginB = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '50987654', accessCode: companyBAccessCode },
    });
    assert.equal(loginB.status, 200);
    clientBCookie = loginB.cookie;
  });

  it('6. Autorisation par rôle et isolation stricte des données clients', async () => {
    // Unauthenticated access rejected
    const noAuthAdmin = await apiCall('/api/admin/dashboard');
    assert.equal(noAuthAdmin.status, 401);

    const noAuthClient = await apiCall('/api/client/overview');
    assert.equal(noAuthClient.status, 401);

    // Client cannot access Admin endpoints
    const clientToAdmin = await apiCall('/api/admin/dashboard', {
      cookie: clientACookie,
    });
    assert.equal(clientToAdmin.status, 403);

    const clientToAudit = await apiCall('/api/admin/audit-logs', {
      cookie: clientACookie,
    });
    assert.equal(clientToAudit.status, 403);

    // Admin cannot access Client-only overview endpoint
    const adminToClient = await apiCall('/api/client/overview', {
      cookie: adminCookie,
    });
    assert.equal(adminToClient.status, 403);

    // Client A gets ONLY Company A even if spoofed query param is passed
    const overviewA = await apiCall(`/api/client/overview?companyId=${companyBId}`, {
      cookie: clientACookie,
    });
    assert.equal(overviewA.status, 200);
    assert.equal(overviewA.data.company.id, companyAId);
    assert.equal(overviewA.data.company.ifNumber, '40123456');
    assert.equal((overviewA.data.company as any).accounting_notes, undefined);

    // Client B gets ONLY Company B
    const overviewB = await apiCall('/api/client/overview', {
      cookie: clientBCookie,
    });
    assert.equal(overviewB.status, 200);
    assert.equal(overviewB.data.company.id, companyBId);
    assert.equal(overviewB.data.company.ifNumber, '50987654');
  });

  it('7. Suspension client bloque immédiatement la session active et toute nouvelle connexion', async () => {
    const db = getDb();
    db.prepare(`UPDATE companies SET status = 'SUSPENDED' WHERE id = ?`).run(
      companyBId
    );

    // Existing session is immediately rejected
    const activeAfterSuspend = await apiCall('/api/client/overview', {
      cookie: clientBCookie,
    });
    assert.equal(activeAfterSuspend.status, 401);

    // New login attempt returns 403 suspended
    const loginSuspended = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '50987654', accessCode: companyBAccessCode },
    });
    assert.equal(loginSuspended.status, 403);
  });

  it('8. Statistiques du tableau de bord Admin issues des données réelles SQLite', async () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO tax_deadlines (company_id, is_global, title, tax_category, due_date, status)
       VALUES (?, 0, ?, ?, date('now', '+10 days'), 'À venir')`
    ).run(companyAId, 'Déclaration TVA Mensuelle', 'TVA');

    db.prepare(
      `INSERT INTO tax_deadlines (company_id, is_global, title, tax_category, due_date, status)
       VALUES (?, 0, ?, ?, date('now', '-5 days'), 'En retard')`
    ).run(companyAId, 'Acompte IS T1', 'IS');

    const dashRes = await apiCall('/api/admin/dashboard', {
      cookie: adminCookie,
    });
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.totalClients, 2);
    assert.equal(dashRes.data.activeClients, 1);
    assert.equal(dashRes.data.suspendedClients, 1);
    assert.equal(dashRes.data.upcomingDeadlines, 1);
    assert.equal(dashRes.data.overdueDeadlines, 1);
    assert.ok(Array.isArray(dashRes.data.recentActivities));
    assert.ok(dashRes.data.recentActivities.length > 0);
  });

  it('9. Expiration de session et déconnexion sécurisée', async () => {
    const db = getDb();
    // Force expiration on all existing sessions for Client A
    db.prepare(
      `UPDATE sessions SET expires_at = datetime('now', '-1 hour') WHERE company_id = ?`
    ).run(companyAId);

    const expiredRes = await apiCall('/api/client/overview', {
      cookie: clientACookie,
    });
    assert.equal(expiredRes.status, 401);

    // Admin logout invalidates session immediately
    const logoutRes = await apiCall('/api/auth/logout', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await apiCall('/api/admin/dashboard', {
      cookie: adminCookie,
    });
    assert.equal(afterLogout.status, 401);
  });

  it('10. Limitation du débit (Rate Limiting) sur la connexion', async () => {
    const limitedApp = createApiApp({ loginMaxAttempts: 3, loginWindowMs: 60_000 });
    let limitedServer!: Server;
    let limitedUrl = '';

    await new Promise<void>((resolve) => {
      limitedServer = limitedApp.listen(0, '127.0.0.1', () => {
        const addr = limitedServer.address();
        if (addr && typeof addr === 'object') {
          limitedUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    try {
      for (let i = 0; i < 3; i++) {
        const res = await fetch(`${limitedUrl}/api/auth/admin/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'SmartCompta',
          },
          body: JSON.stringify({
            email: 'expert@smartcompta.ma',
            password: 'wrong',
          }),
        });
        assert.equal(res.status, 401);
      }

      const fourthRes = await fetch(`${limitedUrl}/api/auth/admin/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SmartCompta',
        },
        body: JSON.stringify({
          email: 'expert@smartcompta.ma',
          password: 'wrong',
        }),
      });
      assert.equal(fourthRes.status, 429);
    } finally {
      await new Promise<void>((resolve) => limitedServer.close(() => resolve()));
    }
  });
});
