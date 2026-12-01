import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import { getCasablancaToday } from '../services/deadlines.service.ts';
import {
  fetchAllFinanceClientOptions,
  mapAdminClientsToFinanceOptions,
} from '../../../frontend/src/services/financeClients.ts';
import { formatMad } from '../../../frontend/src/utils/format.ts';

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

function getPreviousMonthDateIso(todayIso: string): string {
  const [y, m] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 2, 15));
  return dt.toISOString().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

describe('SMART COMPTA — Phase 8 Step 1: Chargement clients Finance & KPIs exécutifs du tableau de bord', () => {
  let adminCookie = '';
  let clientCookie = '';
  let activeCompanyId = 0;
  let suspendedCompanyId = 0;
  let archivedCompanyId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p8s1-'));
    const dbPath = path.join(tempDir, 'test.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);

    const app = createApiApp({ loginMaxAttempts: 50, loginWindowMs: 60_000 });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });

    const bootstrap = await apiCall('/api/auth/bootstrap', {
      method: 'POST',
      body: {
        email: 'admin.p8@smartcompta.ma',
        fullName: 'Expert Comptable Phase 8',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootstrap.status, 201);
    adminCookie = bootstrap.cookie;

    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'CASABLANCA AUDIT SARL',
        legalForm: 'SARL',
        ifNumber: '88110011',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-P8-1111',
      },
    });
    assert.equal(c1.status, 201);
    activeCompanyId = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'RABAT SERVICES SAS',
        legalForm: 'SAS',
        ifNumber: '88220022',
        status: 'SUSPENDED',
        customAccessCode: 'ACCESS-P8-2222',
      },
    });
    assert.equal(c2.status, 201);
    suspendedCompanyId = c2.data.company.id;

    const c3 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'ANCIENNE SOCIETE ARCHIVEE',
        legalForm: 'SARL',
        ifNumber: '88330033',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-P8-3333',
      },
    });
    assert.equal(c3.status, 201);
    archivedCompanyId = c3.data.company.id;

    const archiveRes = await apiCall(
      `/api/admin/clients/${archivedCompanyId}/archive`,
      { method: 'POST', cookie: adminCookie }
    );
    assert.equal(archiveRes.status, 200);

    const clientLogin = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88110011', accessCode: 'ACCESS-P8-1111' },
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

  it('1. Chargement des clients Finance utilise GET /api/admin/clients et exclut les archivés', async () => {
    // Legacy broken endpoint does not exist (404)
    const legacy = await apiCall('/api/admin/companies?pageSize=200', {
      cookie: adminCookie,
    });
    assert.equal(legacy.status, 404);

    // Real endpoint via fetchAllFinanceClientOptions helper
    const requestedUrls: string[] = [];
    const options = await fetchAllFinanceClientOptions(async <T>(endpoint: string) => {
      requestedUrls.push(endpoint);
      const res = await apiCall(endpoint, { cookie: adminCookie });
      assert.equal(res.status, 200);
      return res.data as T;
    });

    assert.deepEqual(requestedUrls, ['/api/admin/clients?page=1&pageSize=50&status=ALL']);
    assert.equal(options.length, 2);
    assert.ok(options.some((c) => c.id === activeCompanyId && c.companyName === 'CASABLANCA AUDIT SARL'));
    assert.ok(options.some((c) => c.id === suspendedCompanyId && c.status === 'SUSPENDED'));
    assert.ok(!options.some((c) => c.id === archivedCompanyId));
    assert.ok(options.every((c) => c.isArchived === false && typeof c.ifNumber === 'string' && typeof c.legalForm === 'string'));

    // Client role cannot access /api/admin/clients (RBAC isolation preserved)
    const forbidden = await apiCall('/api/admin/clients?page=1&pageSize=50&status=ALL', {
      cookie: clientCookie,
    });
    assert.equal(forbidden.status, 403);
  });

  it('2. Pagination multi-pages (>50 clients) et déduplication dans fetchAllFinanceClientOptions', async () => {
    const requestedPages: string[] = [];
    const page1Items = Array.from({ length: 50 }, (_, idx) => ({
      id: idx + 1,
      companyName: `Entreprise ${idx + 1}`,
      ifNumber: `1000${String(idx + 1).padStart(4, '0')}`,
      legalForm: 'SARL',
      status: 'ACTIVE',
      isArchived: false,
    }));
    const page2Items = [
      // Duplicate ID defensively deduplicated
      page1Items[0],
      // Archived item defensively filtered
      {
        id: 999,
        companyName: 'Archivée Défensive',
        ifNumber: '99999999',
        legalForm: 'SARL',
        status: 'ACTIVE',
        isArchived: true,
      },
      {
        id: 51,
        companyName: 'Entreprise 51',
        ifNumber: '10000051',
        legalForm: 'SAS',
        status: 'ACTIVE',
        isArchived: false,
      },
    ];

    const loaded = await fetchAllFinanceClientOptions(async <T>(endpoint: string) => {
      requestedPages.push(endpoint);
      if (endpoint.includes('page=1')) {
        return {
          items: page1Items,
          page: 1,
          pageSize: 50,
          total: 51,
          totalPages: 2,
        } as T;
      }
      return {
        items: page2Items,
        page: 2,
        pageSize: 50,
        total: 51,
        totalPages: 2,
      } as T;
    });

    assert.deepEqual(requestedPages, [
      '/api/admin/clients?page=1&pageSize=50&status=ALL',
      '/api/admin/clients?page=2&pageSize=50&status=ALL',
    ]);
    assert.equal(loaded.length, 51);
    assert.equal(loaded[50].id, 51);
    assert.ok(!loaded.some((c) => c.id === 999));

    const mapped = mapAdminClientsToFinanceOptions(page2Items);
    assert.equal(mapped.length, 2);
  });

  it('3. KPIs financiers exécutifs sur /api/admin/dashboard et isolation client', async () => {
    const today = getCasablancaToday();
    const prevMonthDate = getPreviousMonthDateIso(today);
    const pastDueDate = addDaysIso(today, -10);
    const futureDueDate = addDaysIso(today, 15);
    const currentMonthStart = `${today.slice(0, 7)}-01`;

    // Configure initial treasury balance = 10 000 DH
    const settingsRes = await apiCall('/api/admin/finance/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: { initialCashBalance: 10000 },
    });
    assert.equal(settingsRes.status, 200);

    // Invoice A: Unpaid open invoice issued this month (1 200 DH TTC)
    const invARes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: activeCompanyId,
        status: 'Émise',
        issueDate: currentMonthStart,
        dueDate: futureDueDate,
        items: [
          { label: 'Honoraires mensuels', quantity: 1, unitPrice: 1000, tvaRate: 20 },
        ],
      },
    });
    assert.equal(invARes.status, 201);
    assert.equal(invARes.data.invoice.totalTtc, 1200);

    // Invoice B: Past due invoice (2 400 DH TTC) partially paid 900 DH this month -> overdue remaining 1 500 DH
    const invBRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: activeCompanyId,
        status: 'Envoyée',
        issueDate: prevMonthDate,
        dueDate: pastDueDate,
        items: [
          { label: 'Mission bilan', quantity: 1, unitPrice: 2000, tvaRate: 20 },
        ],
      },
    });
    assert.equal(invBRes.status, 201);
    const invBId = invBRes.data.invoice.id;

    const payBRes = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invBId,
        amount: 900,
        paymentDate: today,
        paymentMethod: 'Virement bancaire',
      },
    });
    assert.equal(payBRes.status, 201);

    // Payment recorded then voided this month (400 DH) -> must NOT count
    const voidTargetPay = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invBId,
        amount: 400,
        paymentDate: today,
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(voidTargetPay.status, 201);
    const voidRes = await apiCall(
      `/api/admin/finance/payments/${voidTargetPay.data.payment.id}/void`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { reason: 'Erreur de saisie caisse' },
      }
    );
    assert.equal(voidRes.status, 200);

    // Invoice C: Past due unpaid invoice (600 DH TTC) -> overdue remaining 600 DH
    const invCRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: suspendedCompanyId,
        status: 'Émise',
        issueDate: prevMonthDate,
        dueDate: pastDueDate,
        items: [
          { label: 'Déclaration fiscale', quantity: 1, unitPrice: 500, tvaRate: 20 },
        ],
      },
    });
    assert.equal(invCRes.status, 201);
    const invCId = invCRes.data.invoice.id;

    // Invoice D: Draft (3 000 DH TTC) -> must be excluded from receivables & overdue
    const invDRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: activeCompanyId,
        status: 'Brouillon',
        issueDate: prevMonthDate,
        dueDate: pastDueDate,
        items: [
          { label: 'Brouillon audit', quantity: 1, unitPrice: 2500, tvaRate: 20 },
        ],
      },
    });
    assert.equal(invDRes.status, 201);

    // Invoice E: Cancelled (1 800 DH TTC) -> must be excluded
    const invERes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: activeCompanyId,
        status: 'Émise',
        issueDate: prevMonthDate,
        dueDate: pastDueDate,
        items: [
          { label: 'Prestation annulée', quantity: 1, unitPrice: 1500, tvaRate: 20 },
        ],
      },
    });
    assert.equal(invERes.status, 201);
    const cancelERes = await apiCall(
      `/api/admin/finance/invoices/${invERes.data.invoice.id}/cancel`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { reason: 'Double facturation' },
      }
    );
    assert.equal(cancelERes.status, 200);

    // Invoice F: Paid in previous month (500 DH) -> treasury +500 DH, current month collected +0 DH
    const invFRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: activeCompanyId,
        status: 'Émise',
        issueDate: prevMonthDate,
        dueDate: prevMonthDate,
        items: [
          { label: 'Prestation mois précédent', quantity: 1, unitPrice: 500, tvaExempt: true, isTvaExempt: true, tvaRate: 0 },
        ],
      },
    });
    assert.equal(invFRes.status, 201);
    const payFRes = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invFRes.data.invoice.id,
        amount: 500,
        paymentDate: prevMonthDate,
        paymentMethod: 'Chèque',
      },
    });
    assert.equal(payFRes.status, 201);

    // Expenses: 350 DH PAYÉE + 200 DH NON PAYÉE
    const db = getDb();
    const catRow = db
      .prepare('SELECT id FROM expense_categories ORDER BY id ASC LIMIT 1')
      .get() as { id: number };

    const expPaidRes = await apiCall('/api/admin/finance/expenses', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryId: catRow.id,
        description: 'Fournitures bureau',
        amount: 350,
        expenseDate: today,
        paymentStatus: 'PAYÉE',
        paymentDate: today,
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(expPaidRes.status, 201);

    const expUnpaidRes = await apiCall('/api/admin/finance/expenses', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryId: catRow.id,
        description: 'Facture télécom en attente',
        amount: 200,
        expenseDate: today,
        paymentStatus: 'NON PAYÉE',
      },
    });
    assert.equal(expUnpaidRes.status, 201);

    // Manual treasury inflow (+150 DH)
    const corrRes = await apiCall('/api/admin/finance/treasury/corrections', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        direction: 'IN',
        amount: 150,
        movementDate: today,
        label: 'Ajustement caisse ouverture',
        notes: 'Apport caisse documenté pour test',
      },
    });
    assert.equal(corrRes.status, 201);

    // Fetch /api/admin/dashboard and validate financialSummary
    const dashRes = await apiCall('/api/admin/dashboard', {
      cookie: adminCookie,
    });
    assert.equal(dashRes.status, 200);
    const fsSummary = dashRes.data.financialSummary;
    assert.ok(fsSummary);

    assert.equal(fsSummary.monthCollectedRevenue, 900);
    assert.equal(fsSummary.monthCollectedRevenueCents, 90000);
    assert.equal(fsSummary.unpaidReceivables, 3300);
    assert.equal(fsSummary.unpaidReceivablesCents, 330000);
    assert.equal(fsSummary.unpaidInvoicesCount, 2);
    assert.equal(fsSummary.partiallyPaidInvoicesCount, 1);
    assert.equal(fsSummary.overdueInvoicesCount, 2);
    assert.equal(fsSummary.overdueInvoicesAmount, 2100);
    assert.equal(fsSummary.overdueInvoicesAmountCents, 210000);
    // 10 000 + 900 + 500 - 350 + 150 = 11 200
    assert.equal(fsSummary.treasuryBalance, 11200);
    assert.equal(fsSummary.treasuryBalanceCents, 1120000);

    // Settle overdue Invoice C (600 DH) this month -> overdue drops to 1 invoice (1 500 DH)
    const payCRes = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invCId,
        amount: 600,
        paymentDate: today,
        paymentMethod: 'Virement bancaire',
      },
    });
    assert.equal(payCRes.status, 201);

    const dashAfter = await apiCall('/api/admin/dashboard', {
      cookie: adminCookie,
    });
    assert.equal(dashAfter.status, 200);
    assert.equal(dashAfter.data.financialSummary.monthCollectedRevenue, 1500);
    assert.equal(dashAfter.data.financialSummary.unpaidReceivables, 2700);
    assert.equal(dashAfter.data.financialSummary.overdueInvoicesCount, 1);
    assert.equal(dashAfter.data.financialSummary.overdueInvoicesAmount, 1500);
    assert.equal(dashAfter.data.financialSummary.treasuryBalance, 11800);

    // MAD formatting validation
    assert.ok(formatMad(dashAfter.data.financialSummary.monthCollectedRevenue).endsWith('DH'));
    assert.ok(formatMad(dashAfter.data.financialSummary.treasuryBalance).includes('11'));

    // RBAC isolation: CLIENT session must be denied
    const clientDash = await apiCall('/api/admin/dashboard', {
      cookie: clientCookie,
    });
    assert.equal(clientDash.status, 403);
  });
});
