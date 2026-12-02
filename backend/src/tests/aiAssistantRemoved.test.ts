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

describe('SMART COMPTA — Suppression définitive de l’Assistant Comptable IA', () => {
  let adminCookie = '';
  let clientCookie = '';
  let companyId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-no-ai-'));
    const dbPath = path.join(tempDir, 'test.sqlite');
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
        email: 'admin.noai@smartcompta.ma',
        fullName: 'Expert Comptable',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    const comp = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'SOCIO FISCAL MAROC SARL',
        legalForm: 'SARL',
        ifNumber: '77889900',
        city: 'Casablanca',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-NOAI-1',
      },
    });
    assert.equal(comp.status, 201);
    companyId = comp.data.company.id;

    const clientLogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '77889900', accessCode: 'ACCESS-NOAI-1' },
    });
    assert.equal(clientLogin.status, 200);
    clientCookie = clientLogin.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Toutes les routes Assistant IA (Admin, Client, Public) répondent 404 et ne sont plus accessibles', async () => {
    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/ai/status' },
      { method: 'GET', path: '/api/ai/settings' },
      { method: 'PUT', path: '/api/ai/settings', body: { clientAccessEnabled: true } },
      { method: 'GET', path: '/api/ai/usage' },
      { method: 'GET', path: '/api/ai/conversations' },
      { method: 'POST', path: '/api/ai/conversations', body: { title: 'Test' } },
      { method: 'GET', path: '/api/ai/conversations/1' },
      { method: 'DELETE', path: '/api/ai/conversations/1' },
      { method: 'POST', path: '/api/ai/conversations/1/messages', body: { message: 'Bonjour' } },
      { method: 'GET', path: '/api/ai/suggestions' },
      { method: 'POST', path: '/api/ai/attachments', body: {} },
      { method: 'GET', path: '/api/admin/ai/settings' },
      { method: 'PUT', path: '/api/admin/ai/settings', body: { dailyUsageLimit: 50 } },
      { method: 'GET', path: '/api/admin/ai/quotas' },
      { method: 'GET', path: '/api/admin/ai/conversations' },
      { method: 'GET', path: '/api/admin/ai/usage' },
      { method: 'GET', path: '/api/client/ai/status' },
      { method: 'GET', path: '/api/client/ai/usage' },
      { method: 'GET', path: '/api/client/ai/conversations' },
      { method: 'POST', path: '/api/client/ai/conversations', body: { message: 'TVA' } },
      { method: 'GET', path: '/api/assistant/status' },
    ];

    for (const ep of endpoints) {
      for (const cookie of ['', adminCookie, clientCookie]) {
        const res = await apiCall(ep.path, {
          method: ep.method,
          body: ep.body,
          cookie: cookie || undefined,
        });
        assert.equal(
          res.status,
          404,
          `Expected 404 for ${ep.method} ${ep.path} (cookie=${Boolean(cookie)}), got ${res.status}`
        );
      }
    }
  });

  it('2. Aucune référence Gemini, GEMINI_API_KEY, gemini-4-hydrogen ni @google/genai dans le projet actif', () => {
    const rootDir = process.cwd();
    const pkgRaw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    assert.equal(pkg.dependencies?.['@google/genai'], undefined);
    assert.equal(pkg.devDependencies?.['@google/genai'], undefined);

    for (const relPath of [
      '.env.example',
      'metadata.json',
      'fly.toml',
      'Dockerfile',
      'index.html',
      'server.ts',
    ]) {
      const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      assert.equal(
        /gemini|@google\/genai|aiAssistant|ai-assistant|Assistant Comptable/i.test(content),
        false,
        `Unexpected AI/Gemini reference in ${relPath}`
      );
    }

    const appTs = fs.readFileSync(path.join(rootDir, 'backend/src/app.ts'), 'utf8');
    assert.equal(/ai\.routes|aiRouter|assistant/i.test(appTs), false);

    for (const relPath of [
      'frontend/src/App.tsx',
      'frontend/src/components/Layout.tsx',
      'frontend/src/pages/AdminSettingsPage.tsx',
      'frontend/src/pages/AdminDashboardPage.tsx',
      'frontend/src/pages/ClientPortalPage.tsx',
    ]) {
      const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      assert.equal(
        /AiAssistant|ai-assistant|Assistant Comptable|gemini|@google\/genai/i.test(content),
        false,
        `Unexpected AI UI reference in ${relPath}`
      );
    }
  });

  it('3. Les paramètres, santé et endpoints métier restent intacts sans fuite de config IA et sans suppression de tables SQLite', async () => {
    const [healthRes, overviewRes, businessRes, clientOverview] = await Promise.all([
      apiCall('/api/health'),
      apiCall('/api/admin/settings/overview', { cookie: adminCookie }),
      apiCall('/api/admin/settings/business', { cookie: adminCookie }),
      apiCall('/api/client/overview', { cookie: clientCookie }),
    ]);

    assert.equal(healthRes.status, 200);
    assert.equal(overviewRes.status, 200);
    assert.equal(businessRes.status, 200);
    assert.equal(clientOverview.status, 200);
    assert.equal(clientOverview.data.company.id, companyId);

    const serialized = JSON.stringify({
      health: healthRes.data,
      overview: overviewRes.data,
      business: businessRes.data,
    });
    assert.equal(/gemini|aiSettings|geminiApiKey|gemini-4-hydrogen/i.test(serialized), false);

    // Non-destructive SQLite schema check: historical tables were not dropped
    const db = getDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((t) => t.name));

    for (const coreTable of [
      'companies',
      'documents',
      'quotations',
      'invoices',
      'payments',
      'notifications',
      'settings',
      'ai_conversations',
    ]) {
      assert.ok(tableNames.has(coreTable), `Table ${coreTable} must be preserved`);
    }
  });
});
