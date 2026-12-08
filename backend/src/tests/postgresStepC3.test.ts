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
import { createFinanceRouter } from '../routes/finance.routes.ts';
import { createQuotationsRouter } from '../routes/quotations.routes.ts';
import { getRecentAuditLogs } from '../services/audit.service.ts';
import { listClientFees } from '../services/clientFees.service.ts';
import { listExpenses } from '../services/expenses.service.ts';
import { getFinancialDashboard } from '../services/financialDashboard.service.ts';
import {
  getFinancialSettings,
  listExpenseCategories,
} from '../services/financialSettings.service.ts';
import {
  createInvoiceAsync,
  listAdminInvoices,
  syncOverdueInvoices,
} from '../services/invoices.service.ts';
import { getPaymentRemindersOverview } from '../services/paymentReminders.service.ts';
import {
  listAdminPayments,
  recordPaymentAsync,
} from '../services/payments.service.ts';
import {
  createQuotationAsync,
  listAdminQuotations,
  syncExpiredQuotations,
} from '../services/quotations.service.ts';
import { getTreasuryOverview } from '../services/treasury.service.ts';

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

function makePdfBuffer(label = 'SMART COMPTA STAGE C3'): Buffer {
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

describe('SMART COMPTA — Étape C3 : Devis, Facturation, Paiements, Honoraires, Dépenses, Trésorerie & Relances (SQLite + PostgreSQL 16)', () => {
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-c3-'));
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

  it('1. Exécute le cycle complet Stage C3 sur SQLite (Paramètres, Honoraires, Devis, Factures, Paiements, Dépenses, Trésorerie, Relances, Tableau de bord & ponts sync)', async () => {
    const dataDir = path.join(tempDir, 'sqlite-c3-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'c3-sqlite.sqlite');
    process.env.DATA_DIR = dataDir;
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
          email: 'admin-c3@smartcompta.ma',
          fullName: 'Expert C3',
          password: 'StageC3Password2026!',
        },
      });
      assert.equal(boot.status, 201);
      const adminCookie = boot.cookie;

      // Create 2 client companies
      const comp1 = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'ATLAS FINANCE C3 SARL',
          legalForm: 'SARL',
          ifNumber: '77112233',
          iceNumber: '007711223344556',
          city: 'Casablanca',
          email: 'atlas-c3@smartcompta.ma',
        },
      });
      assert.equal(comp1.status, 201);
      const company1Id = comp1.data.company.id;

      const comp2 = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'BETA FINANCE C3 SAS',
          legalForm: 'SAS',
          ifNumber: '77445566',
          iceNumber: '007744556677889',
          city: 'Rabat',
        },
      });
      assert.equal(comp2.status, 201);
      const company2Id = comp2.data.company.id;

      const login1 = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: {
          ifNumber: '77112233',
          accessCode: comp1.data.generatedAccessCode,
        },
      });
      assert.equal(login1.status, 200);
      const client1Cookie = login1.cookie;

      const login2 = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: {
          ifNumber: '77445566',
          accessCode: comp2.data.generatedAccessCode,
        },
      });
      assert.equal(login2.status, 200);
      const client2Cookie = login2.cookie;

      // ---- 1A. FINANCIAL SETTINGS & EXPENSE CATEGORIES ----
      const finSettingsGet = await apiCall(baseUrl, '/api/admin/finance/settings', {
        cookie: adminCookie,
      });
      assert.equal(finSettingsGet.status, 200);
      assert.equal(finSettingsGet.data.settings.invoicePrefix, 'FAC');
      assert.ok(finSettingsGet.data.expenseCategories.length >= 1);

      const finSettingsPut = await apiCall(baseUrl, '/api/admin/finance/settings', {
        method: 'PUT',
        cookie: adminCookie,
        body: {
          invoicePrefix: 'FC3',
          receiptPrefix: 'RC3',
          bankName: 'Attijariwafa Bank',
          initialCashBalance: 10000,
          allowOverpaymentWithConfirmation: true,
        },
      });
      assert.equal(finSettingsPut.status, 200);
      assert.equal(finSettingsPut.data.settings.invoicePrefix, 'FC3');
      assert.equal(finSettingsPut.data.settings.initialCashBalance, 10000);

      const expCatCreate = await apiCall(
        baseUrl,
        '/api/admin/finance/expense-categories',
        {
          method: 'POST',
          cookie: adminCookie,
          body: { name: 'Logiciels Audit C3' },
        }
      );
      assert.equal(expCatCreate.status, 201);
      const customExpCatId = expCatCreate.data.category.id;

      const expCatDup = await apiCall(
        baseUrl,
        '/api/admin/finance/expense-categories',
        {
          method: 'POST',
          cookie: adminCookie,
          body: { name: 'logiciels audit c3' },
        }
      );
      assert.equal(expCatDup.status, 409);

      const expCatRename = await apiCall(
        baseUrl,
        `/api/admin/finance/expense-categories/${customExpCatId}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: { name: 'Abonnements Cloud C3' },
        }
      );
      assert.equal(expCatRename.status, 200);
      assert.equal(expCatRename.data.category.name, 'Abonnements Cloud C3');

      // ---- 1B. CLIENT FEES + HISTORY + FEES PDF ----
      const feeCreate = await apiCall(baseUrl, '/api/admin/finance/fees', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          label: 'Tenue comptable mensuelle',
          billingFrequency: 'MONTHLY',
          amountHt: 2500,
          tvaRate: 20,
          startDate: '2026-01-01',
          internalNotes: 'Note interne honoraire',
        },
      });
      assert.equal(feeCreate.status, 201);
      const feeId = feeCreate.data.fee.id;
      assert.equal(feeCreate.data.fee.amountTtc, 3000);

      const feeUpdate = await apiCall(baseUrl, `/api/admin/finance/fees/${feeId}`, {
        method: 'PUT',
        cookie: adminCookie,
        body: { amountHt: 3000, isTvaExempt: false },
      });
      assert.equal(feeUpdate.status, 200);
      assert.equal(feeUpdate.data.fee.amountTtc, 3600);

      const feeHistory = await apiCall(
        baseUrl,
        `/api/admin/finance/fees/${feeId}/history`,
        { cookie: adminCookie }
      );
      assert.equal(feeHistory.status, 200);
      assert.ok(feeHistory.data.history.length >= 2);

      const feesPdf = await apiCall(
        baseUrl,
        `/api/admin/finance/companies/${company1Id}/fees-pdf?inline=1`,
        { cookie: adminCookie }
      );
      assert.equal(feesPdf.status, 200);
      assert.ok(feesPdf.buffer.toString('utf8').includes('%PDF-'));

      // ---- 1C. QUOTATIONS LIFECYCLE, ISOLATION, CLIENT DECISION & CONVERSION ----
      const svcCat = await apiCall(baseUrl, '/api/admin/catalog/categories', {
        method: 'POST',
        cookie: adminCookie,
        body: { name: 'Conseil C3' },
      });
      assert.equal(svcCat.status, 201);
      const svc = await apiCall(baseUrl, '/api/admin/catalog/services', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          categoryId: svcCat.data.category.id,
          name: 'Bilan Annuel',
          pricingMode: 'FIXED',
          defaultPrice: 5000,
          unitLabel: 'forfait',
        },
      });
      assert.equal(svc.status, 201);
      const serviceId = svc.data.service.id;

      const qDraft = await apiCall(baseUrl, '/api/admin/quotations', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          issueDate: '2026-06-01',
          validUntil: '2026-12-31',
          status: 'Brouillon',
          discountPercent: 0,
          additionalFees: 200,
          additionalFeesTvaRate: 20,
          additionalFeesLabel: 'Frais de dossier',
          items: [
            {
              serviceId,
              label: 'Bilan Annuel 2026',
              quantity: 1,
              unitPrice: 5000,
              tvaRate: 20,
            },
          ],
        },
      });
      assert.equal(qDraft.status, 201);
      const quotationId = qDraft.data.quotation.id;

      // Update draft quotation
      const qUpd = await apiCall(baseUrl, `/api/admin/quotations/${quotationId}`, {
        method: 'PUT',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          issueDate: '2026-06-01',
          validUntil: '2026-12-31',
          items: [
            {
              serviceId,
              label: 'Bilan Annuel + Liasse',
              quantity: 1,
              unitPrice: 6000,
              tvaRate: 20,
            },
          ],
        },
      });
      assert.equal(qUpd.status, 200);
      assert.equal(qUpd.data.quotation.totalTtc, 7200);

      // Duplicate draft and delete duplicate
      const qDup = await apiCall(
        baseUrl,
        `/api/admin/quotations/${quotationId}/duplicate`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(qDup.status, 201);
      const qDupId = qDup.data.quotation.id;

      const qDelDup = await apiCall(baseUrl, `/api/admin/quotations/${qDupId}`, {
        method: 'DELETE',
        cookie: adminCookie,
      });
      assert.equal(qDelDup.status, 200);

      // Client2 (other company) cannot see Client1's quotation; Client1 sees only its own
      const c1DraftList = await apiCall(baseUrl, '/api/client/quotations', {
        cookie: client1Cookie,
      });
      assert.equal(c1DraftList.status, 200);
      assert.equal(c1DraftList.data.items.length, 1);

      const c2DraftList = await apiCall(baseUrl, '/api/client/quotations', {
        cookie: client2Cookie,
      });
      assert.equal(c2DraftList.status, 200);
      assert.equal(c2DraftList.data.items.length, 0);

      // Send quotation
      const qSend = await apiCall(
        baseUrl,
        `/api/admin/quotations/${quotationId}/status`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { status: 'Envoyé' },
        }
      );
      assert.equal(qSend.status, 200);
      assert.equal(qSend.data.quotation.status, 'Envoyé');

      // Cross-company isolation on quotation
      const c2ForbiddenQ = await apiCall(
        baseUrl,
        `/api/client/quotations/${quotationId}`,
        { cookie: client2Cookie }
      );
      assert.ok([403, 404].includes(c2ForbiddenQ.status));

      // Client1 views & accepts quotation
      const c1QPdf = await apiCall(
        baseUrl,
        `/api/client/quotations/${quotationId}/pdf`,
        { cookie: client1Cookie }
      );
      assert.equal(c1QPdf.status, 200);
      assert.ok(c1QPdf.buffer.toString('utf8').includes('%PDF-'));

      const c1Accept = await apiCall(
        baseUrl,
        `/api/client/quotations/${quotationId}/decision`,
        {
          method: 'POST',
          cookie: client1Cookie,
          body: { decision: 'Accepté' },
        }
      );
      assert.equal(c1Accept.status, 200);
      assert.equal(c1Accept.data.quotation.status, 'Accepté');

      // Convert accepted quotation -> invoice
      const conv1 = await apiCall(
        baseUrl,
        `/api/admin/quotations/${quotationId}/convert-to-invoice`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            status: 'Émise',
            issueDate: '2026-06-05',
            dueDate: '2026-06-25',
          },
        }
      );
      assert.equal(conv1.status, 201);
      const convertedInvoiceId = conv1.data.invoice.id;
      assert.equal(conv1.data.invoice.totalTtc, 7200);
      assert.ok(conv1.data.invoice.reference.startsWith('FC3-'));

      // Double conversion returns 409
      const conv2 = await apiCall(
        baseUrl,
        `/api/admin/quotations/${quotationId}/convert-to-invoice`,
        { method: 'POST', cookie: adminCookie, body: {} }
      );
      assert.equal(conv2.status, 409);

      // ---- 1D. INVOICES CRUD, CONTROLLED EDIT, DUPLICATE, CANCEL, PDFs ----
      const invDraft = await apiCall(baseUrl, '/api/admin/finance/invoices', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          status: 'Brouillon',
          issueDate: '2026-06-06',
          dueDate: '2028-06-30',
          internalNotes: 'Note interne facture strictement cabinet',
          observations: 'Merci pour votre confiance',
          items: [
            {
              feeId,
              label: 'Honoraires Juin 2026',
              quantity: 1,
              unitPrice: 2000,
              tvaRate: 20,
            },
          ],
        },
      });
      assert.equal(invDraft.status, 201);
      const inv2Id = invDraft.data.invoice.id;
      assert.equal(invDraft.data.invoice.totalTtc, 2400);

      // Draft hidden from client1
      const c1DraftInv = await apiCall(
        baseUrl,
        `/api/client/invoices/${inv2Id}`,
        { cookie: client1Cookie }
      );
      assert.equal(c1DraftInv.status, 404);

      // Emit inv2, then controlled edit with editReason
      const inv2Emit = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${inv2Id}/status`,
        { method: 'PATCH', cookie: adminCookie, body: { status: 'Envoyée' } }
      );
      assert.equal(inv2Emit.status, 200);

      const inv2Upd = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${inv2Id}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            issueDate: '2026-06-06',
            dueDate: '2028-06-30',
            editReason: 'Ajustement volume dossier',
            items: [
              {
                label: 'Honoraires Juin 2026 (ajusté)',
                quantity: 1,
                unitPrice: 2500,
                tvaRate: 20,
              },
            ],
          },
        }
      );
      assert.equal(inv2Upd.status, 200);
      assert.equal(inv2Upd.data.invoice.totalTtc, 3000);

      // Duplicate & Cancel duplicated draft
      const invDup = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${inv2Id}/duplicate`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(invDup.status, 201);
      const invCancel = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${invDup.data.invoice.id}/cancel`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { reason: 'Erreur de duplication' },
        }
      );
      assert.equal(invCancel.status, 200);
      assert.equal(invCancel.data.invoice.status, 'Annulée');

      // Client1 checks invoice & sees no internalNotes
      const c1InvView = await apiCall(
        baseUrl,
        `/api/client/invoices/${inv2Id}`,
        { cookie: client1Cookie }
      );
      assert.equal(c1InvView.status, 200);
      assert.equal(c1InvView.data.invoice.internalNotes, undefined);

      // Client2 cross-company blocked on invoice
      const c2InvBlocked = await apiCall(
        baseUrl,
        `/api/client/invoices/${inv2Id}`,
        { cookie: client2Cookie }
      );
      assert.equal(c2InvBlocked.status, 404);

      const invPdf = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${convertedInvoiceId}/pdf`,
        { cookie: adminCookie }
      );
      assert.equal(invPdf.status, 200);
      assert.ok(invPdf.buffer.toString('utf8').includes('%PDF-'));

      // ---- 1E. PAYMENTS: PARTIAL, IDEMPOTENCY, OVERPAYMENT GUARD, CORRECTION, VOID, SANITIZATION ----
      // Invoice inv2 totalTtc = 3000. Pay 1200 first.
      const pay1 = await apiCall(baseUrl, '/api/admin/finance/payments', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          invoiceId: inv2Id,
          amount: 1200,
          paymentDate: '2026-06-08',
          paymentMethod: 'Virement bancaire',
          paymentReference: 'VIR-C3-001',
          observation: 'Note secrète paiement admin',
          idempotencyKey: 'step-c3-idem-1',
        },
      });
      assert.equal(pay1.status, 201);
      const pay1Id = pay1.data.payment.id;
      assert.ok(pay1.data.payment.receiptReference.startsWith('RC3-'));

      // Idempotency retry -> 409
      const pay1Dup = await apiCall(baseUrl, '/api/admin/finance/payments', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          invoiceId: inv2Id,
          amount: 1200,
          paymentDate: '2026-06-08',
          paymentMethod: 'Virement bancaire',
          paymentReference: 'VIR-C3-001',
          idempotencyKey: 'step-c3-idem-1',
        },
      });
      assert.equal(pay1Dup.status, 409);

      // Check invoice is Partiellement payée (1200 / 3000)
      const inv2AfterPay1 = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${inv2Id}`,
        { cookie: adminCookie }
      );
      assert.equal(inv2AfterPay1.data.invoice.status, 'Partiellement payée');
      assert.equal(inv2AfterPay1.data.invoice.amountPaid, 1200);
      assert.equal(inv2AfterPay1.data.invoice.remainingBalance, 1800);

      // Overpayment without confirmation -> 400
      const payOverRejected = await apiCall(
        baseUrl,
        '/api/admin/finance/payments',
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            invoiceId: inv2Id,
            amount: 2500,
            paymentDate: '2026-06-09',
            paymentMethod: 'Chèque',
            paymentReference: 'CHQ-OVER-1',
            allowOverpaymentConfirmed: false,
          },
        }
      );
      assert.equal(payOverRejected.status, 400);

      // Correction of pay1: 1200 -> 1500
      const pay1Upd = await apiCall(
        baseUrl,
        `/api/admin/finance/payments/${pay1Id}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            amount: 1500,
            editReason: 'Erreur de saisie montant reçu',
          },
        }
      );
      assert.equal(pay1Upd.status, 200);
      assert.equal(pay1Upd.data.payment.amount, 1500);

      const pay1Hist = await apiCall(
        baseUrl,
        `/api/admin/finance/payments/${pay1Id}/history`,
        { cookie: adminCookie }
      );
      assert.equal(pay1Hist.status, 200);
      assert.equal(pay1Hist.data.history.length, 2);

      // Pay remaining 1500 -> invoice becomes Payée
      const pay2 = await apiCall(baseUrl, '/api/admin/finance/payments', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          invoiceId: inv2Id,
          amount: 1500,
          paymentDate: '2026-06-10',
          paymentMethod: 'Espèces',
          paymentReference: 'ESP-C3-002',
        },
      });
      assert.equal(pay2.status, 201);
      const pay2Id = pay2.data.payment.id;

      const inv2Paid = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${inv2Id}`,
        { cookie: adminCookie }
      );
      assert.equal(inv2Paid.data.invoice.status, 'Payée');
      assert.equal(inv2Paid.data.invoice.remainingBalance, 0);

      // Void pay2 -> invoice goes back to Partiellement payée
      const pay2Void = await apiCall(
        baseUrl,
        `/api/admin/finance/payments/${pay2Id}/void`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { reason: 'Paiement annulé pour doublon caisse' },
        }
      );
      assert.equal(pay2Void.status, 200);
      assert.equal(pay2Void.data.payment.isVoided, true);

      const inv2AfterVoid = await apiCall(
        baseUrl,
        `/api/admin/finance/invoices/${inv2Id}`,
        { cookie: adminCookie }
      );
      assert.equal(inv2AfterVoid.data.invoice.status, 'Partiellement payée');
      assert.equal(inv2AfterVoid.data.invoice.amountPaid, 1500);

      // Client receipt PDF & admin-only notes check
      const c1ReceiptPdf = await apiCall(
        baseUrl,
        `/api/client/payments/${pay1Id}/receipt-pdf`,
        { cookie: client1Cookie }
      );
      assert.equal(c1ReceiptPdf.status, 200);
      assert.ok(c1ReceiptPdf.buffer.toString('utf8').includes('%PDF-'));

      // Voided payment blocked for client
      const c1VoidReceipt = await apiCall(
        baseUrl,
        `/api/client/payments/${pay2Id}/receipt-pdf`,
        { cookie: client1Cookie }
      );
      assert.equal(c1VoidReceipt.status, 404);

      const c1PayOverview = await apiCall(
        baseUrl,
        '/api/client/payments/overview',
        { cookie: client1Cookie }
      );
      assert.equal(c1PayOverview.status, 200);
      assert.equal(c1PayOverview.data.summary.totalPaid, 1500);

      const stmtPdf = await apiCall(
        baseUrl,
        `/api/admin/finance/companies/${company1Id}/statement-pdf`,
        { cookie: adminCookie }
      );
      assert.equal(stmtPdf.status, 200);
      assert.ok(stmtPdf.buffer.toString('utf8').includes('%PDF-'));

      // ---- 1F. EXPENSES & ATTACHMENT DOWNLOAD ----
      const expForm = new FormData();
      expForm.append('categoryId', String(customExpCatId));
      expForm.append('description', 'Licence logiciel comptable 2026');
      expForm.append('supplier', 'Sage Maroc');
      expForm.append('amount', '600');
      expForm.append('expenseDate', '2026-06-09');
      expForm.append('paymentStatus', 'PAYÉE');
      expForm.append('paymentDate', '2026-06-09');
      expForm.append('paymentMethod', 'Virement bancaire');
      expForm.append(
        'file',
        toBlob(makePdfBuffer('FACTURE SAGE C3'), 'application/pdf'),
        'sage-2026.pdf'
      );

      const expCreate = await apiCall(baseUrl, '/api/admin/finance/expenses', {
        method: 'POST',
        cookie: adminCookie,
        formData: expForm,
      });
      assert.equal(expCreate.status, 201);
      const expenseId = expCreate.data.expense.id;
      assert.equal(expCreate.data.expense.hasAttachment, true);

      const expDl = await apiCall(
        baseUrl,
        `/api/admin/finance/expenses/${expenseId}/attachment?inline=1`,
        { cookie: adminCookie }
      );
      assert.equal(expDl.status, 200);
      assert.ok(expDl.buffer.toString('utf8').includes('%PDF-1.4'));

      // Also create a second unpaid expense that gets deleted later
      const exp2Create = await apiCall(baseUrl, '/api/admin/finance/expenses', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          categoryName: 'Fournitures C3',
          description: 'Papeterie bureau',
          amount: 100,
          expenseDate: '2026-06-10',
          paymentStatus: 'NON PAYÉE',
        },
      });
      assert.equal(exp2Create.status, 201);
      const exp2Del = await apiCall(
        baseUrl,
        `/api/admin/finance/expenses/${exp2Create.data.expense.id}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(exp2Del.status, 200);

      // ---- 1G. TREASURY & CASH CORRECTION ----
      const corrCreate = await apiCall(
        baseUrl,
        '/api/admin/finance/treasury/corrections',
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            direction: 'OUT',
            amount: 200,
            movementDate: '2026-06-11',
            paymentMethod: 'Espèces',
            label: 'Régularisation caisse',
            notes: 'Timbre fiscal et frais divers',
          },
        }
      );
      assert.equal(corrCreate.status, 201);

      const treasuryRes = await apiCall(baseUrl, '/api/admin/finance/treasury', {
        cookie: adminCookie,
      });
      assert.equal(treasuryRes.status, 200);
      // Initial 10000 + Payment 1500 - Paid Expense 600 - Correction OUT 200 = 10700
      assert.equal(treasuryRes.data.initialBalance, 10000);
      assert.equal(treasuryRes.data.totalInflows, 1500);
      assert.equal(treasuryRes.data.totalOutflows, 800);
      assert.equal(treasuryRes.data.theoreticalBalance, 10700);

      // ---- 1H. PAYMENT REMINDERS ----
      const remOver = await apiCall(
        baseUrl,
        '/api/admin/finance/reminders?referenceDate=2026-07-05',
        { cookie: adminCookie }
      );
      assert.equal(remOver.status, 200);
      assert.ok(remOver.data.candidates.length >= 1);

      const remPrep = await apiCall(baseUrl, '/api/admin/finance/reminders', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          invoiceId: convertedInvoiceId,
          reminderType: 'OVERDUE',
          channel: 'EMAIL_PREPARED',
        },
      });
      assert.equal(remPrep.status, 201);
      const reminderId = remPrep.data.reminder.id;

      const remDone = await apiCall(
        baseUrl,
        `/api/admin/finance/reminders/${reminderId}/complete`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(remDone.status, 200);
      assert.equal(remDone.data.reminder.status, 'COMPLETED');

      // ---- 1I. FINANCIAL DASHBOARD ----
      const finDash = await apiCall(
        baseUrl,
        '/api/admin/finance/dashboard?preset=ALL&referenceDate=2026-06-15',
        { cookie: adminCookie }
      );
      assert.equal(finDash.status, 200);
      assert.equal(typeof finDash.data.kpis.invoicedTotal, 'number');
      assert.equal(finDash.data.kpis.invoicedTotal, 10200); // 7200 + 3000
      assert.equal(finDash.data.kpis.paymentsReceivedTotal, 1500);
      assert.equal(finDash.data.kpis.totalExpenses, 600);
      assert.equal(finDash.data.kpis.theoreticalCashBalance, 10700);
      assert.ok(finDash.data.charts.monthlySeries.length >= 1);
      assert.ok(finDash.data.charts.expensesByCategory.length >= 1);
      assert.ok(finDash.data.charts.paymentsByClient.length >= 1);

      // ---- 1J. SYNC BRIDGES PRESERVED FOR STAGE C4/C5 ----
      assert.equal(getFinancialSettings().invoicePrefix, 'FC3');
      assert.ok(listExpenseCategories().length >= 1);
      assert.ok(listClientFees({ companyId: company1Id }).length >= 1);
      assert.ok(listExpenses({}).length >= 1);
      assert.ok(listAdminQuotations({}).items.length >= 1);
      assert.ok(listAdminInvoices({}).length >= 2);
      assert.ok(listAdminPayments({ includeVoided: true }).length >= 2);
      assert.equal(getTreasuryOverview({}).theoreticalBalance, 10700);
      assert.ok(getPaymentRemindersOverview('2026-07-05').candidates.length >= 1);
      assert.equal(
        getFinancialDashboard({ preset: 'ALL', referenceDate: '2026-06-15' }).kpis
          .paymentsReceivedTotal,
        1500
      );
      syncExpiredQuotations();
      syncOverdueInvoices('2026-07-05');

      // Audit log check
      const actions = getRecentAuditLogs(100).map((a) => a.action);
      for (const expected of [
        'FIN_SETTINGS_UPDATE',
        'CLIENT_FEE_CREATE',
        'QUOTATION_CREATE',
        'QUOTATION_CLIENT_ACCEPT',
        'QUOTATION_CONVERT_TO_INVOICE',
        'INVOICE_CREATE',
        'PAYMENT_RECORD',
        'PAYMENT_UPDATE',
        'PAYMENT_VOID',
        'EXPENSE_CREATE',
        'CASH_CORRECTION',
        'PAYMENT_REMINDER_PREPARE',
        'PAYMENT_REMINDER_COMPLETE',
      ]) {
        assert.ok(
          actions.includes(expected),
          `Action audit Stage C3 manquante: ${expected}`
        );
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeAsyncDb({ timeoutMs: 1000 });
    }
  });

  it('2. Garantit la numérotation atomique sans collision sous concurrence (Promise.all) et l’idempotence paiement', async () => {
    const dbPath = path.join(tempDir, 'c3-concurrency.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;
    resetCachedDbResolution();

    const db = initDatabase(dbPath);
    runMigrations(db);
    await initAsyncDatabase({ engine: 'sqlite', customDbPath: dbPath });

    try {
      const insertComp = db.prepare(
        `INSERT INTO companies (company_name, legal_form, if_number, status) VALUES (?, ?, ?, 'ACTIVE')`
      );
      const compRes = insertComp.run('CONCUR C3 SARL', 'SARL', '66112233');
      const companyId = Number(compRes.lastInsertRowid);

      const qCalls = Array.from({ length: 5 }, (_, i) =>
        createQuotationAsync({
          companyId,
          issueDate: '2026-06-10',
          items: [
            {
              label: `Mission ${i + 1}`,
              quantity: 1,
              unitPrice: 1000,
            },
          ],
          actorId: null,
          actorLabel: 'admin@c3.ma',
          ipAddress: null,
        })
      );
      const createdQuotes = await Promise.all(qCalls);
      const qRefs = createdQuotes.map((q) => q.reference);
      assert.equal(new Set(qRefs).size, 5);

      const invCalls = Array.from({ length: 5 }, (_, i) =>
        createInvoiceAsync({
          companyId,
          status: 'Émise',
          issueDate: '2026-06-10',
          items: [
            {
              label: `Honoraire ${i + 1}`,
              quantity: 1,
              unitPrice: 1500,
              tvaRate: 20,
            },
          ],
          actorId: null,
          actorLabel: 'admin@c3.ma',
          ipAddress: null,
        })
      );
      const createdInvoices = await Promise.all(invCalls);
      const invRefs = createdInvoices.map((inv) => inv.reference);
      assert.equal(new Set(invRefs).size, 5);

      const targetInvoiceId = createdInvoices[0].id;
      const paymentRace = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          recordPaymentAsync({
            invoiceId: targetInvoiceId,
            amount: 500,
            paymentDate: '2026-06-11',
            paymentMethod: 'Virement bancaire',
            paymentReference: 'VIR-RACE-1',
            idempotencyKey: 'race-idem-key-c3',
            actorId: null,
            actorLabel: 'admin@c3.ma',
            ipAddress: null,
          })
        )
      );
      const fulfilledCount = paymentRace.filter(
        (r) => r.status === 'fulfilled'
      ).length;
      const rejectedCount = paymentRace.filter(
        (r) => r.status === 'rejected'
      ).length;
      assert.equal(fulfilledCount, 1);
      assert.equal(rejectedCount, 3);
    } finally {
      await closeAsyncDb({ timeoutMs: 1000 });
    }
  });

  it('3. Retourne HTTP 503 sur DatabaseBusyError pour les routes quotations et finance', async () => {
    const dbPath = path.join(tempDir, 'c3-busy-503.sqlite');
    process.env.DATA_DIR = tempDir;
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
          companyName: 'Test C3',
          ifNumber: '99112233',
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
    directApp.use('/api', createQuotationsRouter());
    directApp.use('/api', createFinanceRouter());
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
        apiCall(directUrl, '/api/admin/quotations'),
        apiCall(directUrl, '/api/admin/quotations/1'),
        apiCall(directUrl, '/api/admin/quotations', {
          method: 'POST',
          body: {
            companyId: 1,
            items: [{ label: 'Test', quantity: 1, unitPrice: 100 }],
          },
        }),
        apiCall(directUrl, '/api/admin/quotations/1/convert-to-invoice', {
          method: 'POST',
          body: {},
        }),
        apiCall(directUrl, '/api/client/quotations'),
        apiCall(directUrl, '/api/client/quotations/1/decision', {
          method: 'POST',
          body: { decision: 'Accepté' },
        }),
        apiCall(directUrl, '/api/admin/finance/dashboard'),
        apiCall(directUrl, '/api/admin/finance/settings'),
        apiCall(directUrl, '/api/admin/finance/expense-categories'),
        apiCall(directUrl, '/api/admin/finance/fees'),
        apiCall(directUrl, '/api/admin/finance/invoices'),
        apiCall(directUrl, '/api/admin/finance/invoices', {
          method: 'POST',
          body: {
            companyId: 1,
            items: [{ label: 'Facture 503', quantity: 1, unitPrice: 100 }],
          },
        }),
        apiCall(directUrl, '/api/admin/finance/payments/overview'),
        apiCall(directUrl, '/api/admin/finance/payments'),
        apiCall(directUrl, '/api/admin/finance/payments', {
          method: 'POST',
          body: {
            invoiceId: 1,
            amount: 100,
            paymentMethod: 'Espèces',
          },
        }),
        apiCall(directUrl, '/api/admin/finance/reminders'),
        apiCall(directUrl, '/api/admin/finance/expenses'),
        apiCall(directUrl, '/api/admin/finance/treasury'),
        apiCall(directUrl, '/api/admin/finance/treasury/corrections', {
          method: 'POST',
          body: {
            direction: 'IN',
            amount: 50,
            label: 'Test 503',
            notes: 'Notes 503',
          },
        }),
        apiCall(directUrl, '/api/client/payments/overview'),
        apiCall(directUrl, '/api/client/invoices'),
        apiCall(directUrl, '/api/client/invoices/1'),
        apiCall(directUrl, '/api/client/payments/1/receipt-pdf'),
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

  it('4. Vérifie la compatibilité native Node.js 22 (sans tsx) sur tous les modules Stage C3', () => {
    const checkScript = `
      import './backend/src/services/financialSettings.service.ts';
      import './backend/src/services/clientFees.service.ts';
      import './backend/src/services/treasury.service.ts';
      import './backend/src/services/expenses.service.ts';
      import './backend/src/services/financialDashboard.service.ts';
      import './backend/src/services/quotations.service.ts';
      import './backend/src/services/invoices.service.ts';
      import './backend/src/services/payments.service.ts';
      import './backend/src/services/paymentReminders.service.ts';
      import './backend/src/routes/quotations.routes.ts';
      import './backend/src/routes/finance.routes.ts';
      console.log('STAGE_C3_NODE22_OK');
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', checkScript],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.ok(output.includes('STAGE_C3_NODE22_OK'));
  });

  const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  it(
    '5. Teste Stage C3 complet sur un schéma PostgreSQL 16 isolé (si TEST_POSTGRES_URL est fourni)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `test_step_c3_${crypto.randomBytes(6).toString('hex')}`;
      const pgDataDir = path.join(tempDir, 'pg-c3-data');
      fs.mkdirSync(pgDataDir, { recursive: true });
      process.env.DATA_DIR = pgDataDir;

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
              email: 'pg-c3@smartcompta.ma',
              fullName: 'PG C3 Admin',
              password: 'PgC3Password2026!',
            },
          });
          assert.equal(boot.status, 201);
          const adminCookie = boot.cookie;

          const comp = await apiCall(baseUrl, '/api/admin/clients', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              companyName: 'CASABLANCA PG C3 SARL',
              legalForm: 'SARL',
              ifNumber: '94001122',
              iceNumber: '009400112233445',
            },
          });
          assert.equal(comp.status, 201);
          const companyId = comp.data.company.id;

          const cLogin = await apiCall(baseUrl, '/api/auth/client/login', {
            method: 'POST',
            body: {
              ifNumber: '94001122',
              accessCode: comp.data.generatedAccessCode,
            },
          });
          assert.equal(cLogin.status, 200);
          const clientCookie = cLogin.cookie;

          // Update financial settings on PG 16
          const sUpd = await apiCall(baseUrl, '/api/admin/finance/settings', {
            method: 'PUT',
            cookie: adminCookie,
            body: { initialCashBalance: 5000 },
          });
          assert.equal(sUpd.status, 200);
          assert.equal(typeof sUpd.data.settings.initialCashBalance, 'number');

          // Create & accept quotation -> convert to invoice on PG 16
          const qCreate = await apiCall(baseUrl, '/api/admin/quotations', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              companyId,
              status: 'Envoyé',
              issueDate: '2026-06-05',
              validUntil: '2026-12-31',
              items: [{ label: 'Mission PG16', quantity: 1, unitPrice: 4000, tvaRate: 20 }],
            },
          });
          assert.equal(qCreate.status, 201);
          assert.equal(qCreate.data.quotation.totalTtc, 4800);

          const cDec = await apiCall(
            baseUrl,
            `/api/client/quotations/${qCreate.data.quotation.id}/decision`,
            {
              method: 'POST',
              cookie: clientCookie,
              body: { decision: 'Accepté' },
            }
          );
          assert.equal(cDec.status, 200);

          const invConv = await apiCall(
            baseUrl,
            `/api/admin/quotations/${qCreate.data.quotation.id}/convert-to-invoice`,
            {
              method: 'POST',
              cookie: adminCookie,
              body: { status: 'Émise', issueDate: '2026-06-06', dueDate: '2026-06-30' },
            }
          );
          assert.equal(invConv.status, 201);
          const invoiceId = invConv.data.invoice.id;

          // Concurrent invoice creation on PG 16
          const pgConcurrentInv = await Promise.all([
            createInvoiceAsync({
              companyId,
              status: 'Émise',
              items: [{ label: 'Lot A', quantity: 1, unitPrice: 1000 }],
              actorId: boot.data?.admin?.id ?? null,
              actorLabel: 'pg-c3',
              ipAddress: null,
            }),
            createInvoiceAsync({
              companyId,
              status: 'Émise',
              items: [{ label: 'Lot B', quantity: 1, unitPrice: 1000 }],
              actorId: boot.data?.admin?.id ?? null,
              actorLabel: 'pg-c3',
              ipAddress: null,
            }),
          ]);
          assert.notEqual(pgConcurrentInv[0].reference, pgConcurrentInv[1].reference);

          // Partial payment + void + treasury + dashboard on PG 16
          const p1 = await apiCall(baseUrl, '/api/admin/finance/payments', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              invoiceId,
              amount: 2000,
              paymentDate: '2026-06-10',
              paymentMethod: 'Virement bancaire',
              idempotencyKey: 'pg-c3-p1',
            },
          });
          assert.equal(p1.status, 201);
          assert.equal(typeof p1.data.payment.amount, 'number');

          const expRes = await apiCall(baseUrl, '/api/admin/finance/expenses', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              categoryName: 'Frais PG16',
              description: 'Frais bancaires PG',
              amount: 300,
              expenseDate: '2026-06-10',
              paymentStatus: 'PAYÉE',
              paymentDate: '2026-06-10',
            },
          });
          assert.equal(expRes.status, 201);

          const dashRes = await apiCall(
            baseUrl,
            '/api/admin/finance/dashboard?preset=ALL&referenceDate=2026-06-15',
            { cookie: adminCookie }
          );
          assert.equal(dashRes.status, 200);
          assert.equal(dashRes.data.kpis.paymentsReceivedTotal, 2000);
          assert.equal(dashRes.data.kpis.totalExpenses, 300);
          assert.equal(dashRes.data.kpis.theoreticalCashBalance, 6700);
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
