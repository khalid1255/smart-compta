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

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

describe('SMART COMPTA — Phase 8 Step 2: Conversion Devis -> Facture', () => {
  let adminCookie = '';
  let clientACookie = '';
  let clientBCookie = '';
  let companyAId = 0;
  let companyBId = 0;
  let convertedQuotationId = 0;
  let convertedInvoiceId = 0;
  let convertedInvoiceRef = '';

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p8s2-'));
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
        email: 'admin.p8s2@smartcompta.ma',
        fullName: 'Expert Comptable Step 2',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootstrap.status, 201);
    adminCookie = bootstrap.cookie;

    const cA = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'ATLAS CONSEIL SARL',
        legalForm: 'SARL',
        ifNumber: '99110011',
        iceNumber: '001122334455667',
        city: 'Casablanca',
        address: '24 Bd d’Anfa',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-P8S2-A',
      },
    });
    assert.equal(cA.status, 201);
    companyAId = cA.data.company.id;

    const cB = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'MARRAKECH EXPORT SAS',
        legalForm: 'SAS',
        ifNumber: '99220022',
        city: 'Marrakech',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-P8S2-B',
      },
    });
    assert.equal(cB.status, 201);
    companyBId = cB.data.company.id;

    const loginA = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '99110011', accessCode: 'ACCESS-P8S2-A' },
    });
    assert.equal(loginA.status, 200);
    clientACookie = loginA.cookie;

    const loginB = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '99220022', accessCode: 'ACCESS-P8S2-B' },
    });
    assert.equal(loginB.status, 200);
    clientBCookie = loginB.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 008 appliquée avec colonne quotation_id et index unique partiel', () => {
    const db = getDb();
    const mig = db
      .prepare(
        "SELECT version, name FROM schema_migrations WHERE name = '008_quotation_to_invoice'"
      )
      .get() as { version: number; name: string } | undefined;
    assert.ok(mig);
    assert.equal(mig.version, 8);

    const cols = db.prepare('PRAGMA table_info(invoices)').all() as Array<{
      name: string;
    }>;
    assert.ok(cols.some((c) => c.name === 'quotation_id'));

    const idx = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_invoices_quotation_unique'"
      )
      .get() as { name: string } | undefined;
    assert.ok(idx);
  });

  it('2. Conversion réussie d’un devis Accepté avec calculs TVA mixtes, remises, frais et conditions', async () => {
    const today = getCasablancaToday();
    const validUntil = addDaysIso(today, 30);
    const dueDate = addDaysIso(today, 20);

    // Create quotation in Envoyé status with mixed TVA rates, discounts, fees & custom payment terms
    const createQuoteRes = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        issueDate: today,
        validUntil,
        status: 'Envoyé',
        discountPercent: 10,
        additionalFees: 300,
        additionalFeesTvaRate: 20,
        additionalFeesIsTvaExempt: false,
        additionalFeesLabel: 'Frais de dossier',
        paymentTerms: 'Virement à 20 jours fin de mois',
        notes: 'Pack annuel comptabilité et fiscalité',
        items: [
          {
            label: 'Tenue comptable mensuelle',
            description: 'Saisie, lettrage et déclarations TVA',
            quantity: 2,
            unitLabel: 'Mois',
            unitPrice: 1000,
            discountPercent: 10,
            tvaRate: 20,
            isTvaExempt: false,
          },
          {
            label: 'Assistance juridique',
            description: 'Secrétariat juridique annuel',
            quantity: 1,
            unitLabel: 'Forfait',
            unitPrice: 500,
            discountPercent: 0,
            tvaRate: 10,
            isTvaExempt: false,
          },
          {
            label: 'Droits timbres exonérés',
            description: 'Débours administratifs exonérés de TVA',
            quantity: 3,
            unitLabel: 'Unité',
            unitPrice: 100,
            discountPercent: 0,
            tvaRate: 0,
            isTvaExempt: true,
          },
        ],
      },
    });
    assert.equal(createQuoteRes.status, 201);
    const quotation = createQuoteRes.data.quotation;
    convertedQuotationId = quotation.id;
    assert.equal(quotation.linkedInvoice, null);

    // Accept the quotation
    const acceptRes = await apiCall(
      `/api/admin/quotations/${convertedQuotationId}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'Accepté' },
      }
    );
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.data.quotation.status, 'Accepté');

    // Convert to invoice
    const convRes = await apiCall(
      `/api/admin/quotations/${convertedQuotationId}/convert-to-invoice`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: {
          status: 'Émise',
          issueDate: today,
          dueDate,
        },
      }
    );
    assert.equal(convRes.status, 201);
    const { invoice, quotation: updatedQuote } = convRes.data;
    assert.ok(invoice);
    assert.ok(updatedQuote);

    convertedInvoiceId = invoice.id;
    convertedInvoiceRef = invoice.reference;

    // Verify metadata and links
    assert.match(invoice.reference, /^FAC-\d{4}-\d{4}$/);
    assert.equal(invoice.quotationId, convertedQuotationId);
    assert.equal(invoice.quotationReference, quotation.reference);
    assert.equal(invoice.companyId, companyAId);
    assert.equal(invoice.companyName, 'ATLAS CONSEIL SARL');
    assert.equal(invoice.status, 'Émise');
    assert.equal(invoice.issueDate, today);
    assert.equal(invoice.dueDate, dueDate);
    assert.equal(invoice.paymentTerms, 'Virement à 20 jours fin de mois');
    assert.ok(invoice.observations?.includes(quotation.reference));
    assert.ok(invoice.observations?.includes('Pack annuel comptabilité et fiscalité'));
    assert.equal(invoice.clientSnapshot.ifNumber, '99110011');
    assert.equal(invoice.clientSnapshot.iceNumber, '001122334455667');

    // Verify exact arithmetic:
    // Line 1: 2 * 1000 = 2000; -10% line discount (-200) = 1800
    // Line 2: 1 * 500 = 500
    // Line 3: 3 * 100 = 300
    // Gross lines = 2800; line discounts = 200; lines after line discount = 2600
    // Global discount 10% of 2600 = 260 -> total discount = 460
    // Taxable lines HT = 2600 - 260 = 2340:
    //   Line 1 taxable = 1800 - 180 = 1620 -> TVA 20% = 324 -> TTC = 1944
    //   Line 2 taxable = 500 - 50 = 450 -> TVA 10% = 45 -> TTC = 495
    //   Line 3 taxable = 300 - 30 = 270 -> TVA 0% (exempt) = 0 -> TTC = 270
    // Additional fees = 300 -> TVA 20% = 60
    // Taxable base = 2340 + 300 = 2640
    // Total TVA = 324 + 45 + 0 + 60 = 429
    // Total TTC = 2640 + 429 = 3069
    assert.equal(invoice.subtotalHt, 2800);
    assert.equal(invoice.discountPercent, 10);
    assert.equal(invoice.discountAmount, 460);
    assert.equal(invoice.additionalFees, 300);
    assert.equal(invoice.additionalFeesTvaRate, 20);
    assert.equal(invoice.additionalFeesIsTvaExempt, false);
    assert.equal(invoice.additionalFeesLabel, 'Frais de dossier');
    assert.equal(invoice.taxableBase, 2640);
    assert.equal(invoice.tvaAmount, 429);
    assert.equal(invoice.totalTtc, 3069);
    assert.equal(invoice.amountPaid, 0);
    assert.equal(invoice.remainingBalance, 3069);

    assert.equal(invoice.items.length, 3);
    assert.equal(invoice.items[0].label, 'Tenue comptable mensuelle');
    assert.equal(invoice.items[0].quantity, 2);
    assert.equal(invoice.items[0].unitPrice, 1000);
    assert.equal(invoice.items[0].discountPercent, 10);
    assert.equal(invoice.items[0].tvaRate, 20);
    assert.equal(invoice.items[0].lineTvaAmount, 324);
    assert.equal(invoice.items[1].tvaRate, 10);
    assert.equal(invoice.items[1].lineTvaAmount, 45);
    assert.equal(invoice.items[2].isTvaExempt, true);
    assert.equal(invoice.items[2].lineTvaAmount, 0);

    // Linked invoice on quotation DTO
    assert.deepEqual(updatedQuote.linkedInvoice, {
      id: convertedInvoiceId,
      reference: convertedInvoiceRef,
      status: 'Émise',
      totalTtc: 3069,
      issueDate: today,
    });

    // List & detail endpoints preserve linkage
    const quoteListRes = await apiCall(
      `/api/admin/quotations?companyId=${companyAId}`,
      { cookie: adminCookie }
    );
    assert.equal(quoteListRes.status, 200);
    const listedQuote = quoteListRes.data.items.find(
      (q: any) => q.id === convertedQuotationId
    );
    assert.ok(listedQuote?.linkedInvoice);
    assert.equal(listedQuote.linkedInvoice.reference, convertedInvoiceRef);

    const invDetailRes = await apiCall(
      `/api/admin/finance/invoices/${convertedInvoiceId}`,
      { cookie: adminCookie }
    );
    assert.equal(invDetailRes.status, 200);
    assert.equal(invDetailRes.data.invoice.quotationId, convertedQuotationId);
    assert.equal(invDetailRes.data.invoice.quotationReference, quotation.reference);

    // Audit log & invoice history recorded
    const db = getDb();
    const auditRow = db
      .prepare(
        "SELECT action, target_type, target_id, details_json FROM audit_logs WHERE action = 'QUOTATION_CONVERT_TO_INVOICE' AND target_id = ?"
      )
      .get(convertedQuotationId) as
      | { action: string; target_type: string; target_id: number; details_json: string }
      | undefined;
    assert.ok(auditRow);
    assert.equal(auditRow.target_type, 'QUOTATION');
    const details = JSON.parse(auditRow.details_json);
    assert.equal(details.invoiceId, convertedInvoiceId);
    assert.equal(details.invoiceReference, convertedInvoiceRef);

    const historyRow = db
      .prepare(
        "SELECT action FROM invoice_history WHERE invoice_id = ? AND action = 'INVOICE_CREATE_FROM_QUOTATION'"
      )
      .get(convertedInvoiceId) as { action: string } | undefined;
    assert.ok(historyRow);
  });

  it('3. Rejet de la conversion pour les devis non acceptés et paramètres invalides', async () => {
    const today = getCasablancaToday();
    const pastDate = addDaysIso(today, -5);
    const futureDate = addDaysIso(today, 15);

    const createDraftQuote = async (status: 'Brouillon' | 'Envoyé') => {
      const res = await apiCall('/api/admin/quotations', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: companyAId,
          issueDate: today,
          validUntil: futureDate,
          status,
          items: [{ label: 'Prestation test', quantity: 1, unitPrice: 400, tvaRate: 20 }],
        },
      });
      assert.equal(res.status, 201);
      return res.data.quotation.id as number;
    };

    const draftId = await createDraftQuote('Brouillon');
    const sentId = await createDraftQuote('Envoyé');
    const refusedId = await createDraftQuote('Envoyé');
    await apiCall(`/api/admin/quotations/${refusedId}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'Refusé' },
    });
    const expiredId = await createDraftQuote('Envoyé');
    await apiCall(`/api/admin/quotations/${expiredId}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'Expiré' },
    });

    for (const qId of [draftId, sentId, refusedId, expiredId]) {
      const res = await apiCall(
        `/api/admin/quotations/${qId}/convert-to-invoice`,
        { method: 'POST', cookie: adminCookie, body: {} }
      );
      assert.equal(res.status, 409);
    }

    const db = getDb();
    const count = db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM invoices WHERE quotation_id IN (?, ?, ?, ?)'
      )
      .get(draftId, sentId, refusedId, expiredId) as { cnt: number };
    assert.equal(count.cnt, 0);

    // Non-existent & invalid IDs
    const notFoundRes = await apiCall(
      '/api/admin/quotations/999999/convert-to-invoice',
      { method: 'POST', cookie: adminCookie, body: {} }
    );
    assert.equal(notFoundRes.status, 404);

    const badIdRes = await apiCall(
      '/api/admin/quotations/abc/convert-to-invoice',
      { method: 'POST', cookie: adminCookie, body: {} }
    );
    assert.equal(badIdRes.status, 400);

    // Invalid dueDate < issueDate on accepted quotation
    const acceptedId = await createDraftQuote('Envoyé');
    await apiCall(`/api/admin/quotations/${acceptedId}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'Accepté' },
    });
    const badDatesRes = await apiCall(
      `/api/admin/quotations/${acceptedId}/convert-to-invoice`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { issueDate: today, dueDate: pastDate },
      }
    );
    assert.equal(badDatesRes.status, 400);
  });

  it('4. Prévention des conversions en double (API et contrainte unique SQLite)', async () => {
    const db = getDb();
    const year = Number(getCasablancaToday().slice(0, 4));
    const seqBefore = db
      .prepare('SELECT last_number FROM invoice_sequences WHERE year = ?')
      .get(year) as { last_number: number };

    const dupAttempt = await apiCall(
      `/api/admin/quotations/${convertedQuotationId}/convert-to-invoice`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { status: 'Émise' },
      }
    );
    assert.equal(dupAttempt.status, 409);
    assert.ok(String(dupAttempt.data.error).includes(convertedInvoiceRef));

    const linkedCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM invoices WHERE quotation_id = ?')
      .get(convertedQuotationId) as { cnt: number };
    assert.equal(linkedCount.cnt, 1);

    const seqAfter = db
      .prepare('SELECT last_number FROM invoice_sequences WHERE year = ?')
      .get(year) as { last_number: number };
    assert.equal(seqAfter.last_number, seqBefore.last_number);
  });

  it('5. Atomicité et rollback complet en cas d’erreur lors de la conversion', async () => {
    const today = getCasablancaToday();
    const createQuote = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyBId,
        issueDate: today,
        validUntil: addDaysIso(today, 30),
        status: 'Envoyé',
        items: [{ label: 'Audit annuel', quantity: 1, unitPrice: 1500, tvaRate: 20 }],
      },
    });
    assert.equal(createQuote.status, 201);
    const quoteId = createQuote.data.quotation.id as number;

    const acceptRes = await apiCall(`/api/admin/quotations/${quoteId}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'Accepté' },
    });
    assert.equal(acceptRes.status, 200);

    const db = getDb();
    const year = Number(today.slice(0, 4));
    const seqBefore = (
      db
        .prepare('SELECT last_number FROM invoice_sequences WHERE year = ?')
        .get(year) as { last_number: number }
    ).last_number;
    const invoicesCountBefore = (
      db.prepare('SELECT COUNT(*) AS cnt FROM invoices').get() as { cnt: number }
    ).cnt;
    const itemsCountBefore = (
      db.prepare('SELECT COUNT(*) AS cnt FROM invoice_items').get() as { cnt: number }
    ).cnt;
    const auditCountBefore = (
      db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'QUOTATION_CONVERT_TO_INVOICE'"
        )
        .get() as { cnt: number }
    ).cnt;

    // Force mid-transaction DB failure when inserting invoice_items
    db.exec(`
      CREATE TRIGGER test_fail_invoice_items_insert
      BEFORE INSERT ON invoice_items
      BEGIN
        SELECT RAISE(ABORT, 'Simulated DB failure during conversion');
      END;
    `);

    try {
      const failedRes = await apiCall(
        `/api/admin/quotations/${quoteId}/convert-to-invoice`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { status: 'Émise' },
        }
      );
      assert.equal(failedRes.status, 500);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS test_fail_invoice_items_insert;');
    }

    // Verify complete rollback: no orphan invoice, item, sequence increment, or audit log
    const seqAfterFail = (
      db
        .prepare('SELECT last_number FROM invoice_sequences WHERE year = ?')
        .get(year) as { last_number: number }
    ).last_number;
    const invoicesCountAfterFail = (
      db.prepare('SELECT COUNT(*) AS cnt FROM invoices').get() as { cnt: number }
    ).cnt;
    const itemsCountAfterFail = (
      db.prepare('SELECT COUNT(*) AS cnt FROM invoice_items').get() as { cnt: number }
    ).cnt;
    const auditCountAfterFail = (
      db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'QUOTATION_CONVERT_TO_INVOICE'"
        )
        .get() as { cnt: number }
    ).cnt;

    assert.equal(seqAfterFail, seqBefore);
    assert.equal(invoicesCountAfterFail, invoicesCountBefore);
    assert.equal(itemsCountAfterFail, itemsCountBefore);
    assert.equal(auditCountAfterFail, auditCountBefore);

    // Retry succeeds cleanly with contiguous reference number
    const retryRes = await apiCall(
      `/api/admin/quotations/${quoteId}/convert-to-invoice`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { status: 'Émise' },
      }
    );
    assert.equal(retryRes.status, 201);
    const expectedRef = `FAC-${year}-${String(seqBefore + 1).padStart(4, '0')}`;
    assert.equal(retryRes.data.invoice.reference, expectedRef);
  });

  it('6. Autorisation admin et isolation client (brouillons masqués côté client)', async () => {
    const today = getCasablancaToday();
    // Create accepted quotation for Company A converted as 'Brouillon'
    const qDraftConv = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        issueDate: today,
        validUntil: addDaysIso(today, 30),
        status: 'Envoyé',
        items: [{ label: 'Mission brouillon', quantity: 1, unitPrice: 800, tvaRate: 20 }],
      },
    });
    assert.equal(qDraftConv.status, 201);
    const qDraftId = qDraftConv.data.quotation.id as number;
    await apiCall(`/api/admin/quotations/${qDraftId}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'Accepté' },
    });

    // Unauthenticated call -> 401
    const unauth = await apiCall(
      `/api/admin/quotations/${qDraftId}/convert-to-invoice`,
      { method: 'POST', body: {} }
    );
    assert.equal(unauth.status, 401);

    // Client A and Client B attempting admin conversion -> 403
    const clientAAttempt = await apiCall(
      `/api/admin/quotations/${qDraftId}/convert-to-invoice`,
      { method: 'POST', cookie: clientACookie, body: {} }
    );
    assert.equal(clientAAttempt.status, 403);

    const clientBAttempt = await apiCall(
      `/api/admin/quotations/${qDraftId}/convert-to-invoice`,
      { method: 'POST', cookie: clientBCookie, body: {} }
    );
    assert.equal(clientBAttempt.status, 403);

    // Admin converts as 'Brouillon'
    const draftInvRes = await apiCall(
      `/api/admin/quotations/${qDraftId}/convert-to-invoice`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { status: 'Brouillon' },
      }
    );
    assert.equal(draftInvRes.status, 201);
    assert.equal(draftInvRes.data.invoice.status, 'Brouillon');

    // Client B cannot view Company A's quotation
    const crossCompany = await apiCall(`/api/client/quotations/${qDraftId}`, {
      cookie: clientBCookie,
    });
    assert.equal(crossCompany.status, 403);

    // Client A sees issued linkedInvoice on first quotation, but draft linkedInvoice is hidden
    const clientAList = await apiCall('/api/client/quotations', {
      cookie: clientACookie,
    });
    assert.equal(clientAList.status, 200);
    const qIssuedItem = clientAList.data.items.find(
      (q: any) => q.id === convertedQuotationId
    );
    const qDraftItem = clientAList.data.items.find((q: any) => q.id === qDraftId);
    assert.ok(qIssuedItem?.linkedInvoice);
    assert.equal(qIssuedItem.linkedInvoice.reference, convertedInvoiceRef);
    assert.equal(qDraftItem.linkedInvoice, null);
  });

  it('7. Fonctionnalités existantes de facturation inchangées (création, duplication, paiement)', async () => {
    const today = getCasablancaToday();
    // Standalone invoice still works with quotationId === null
    const standalone = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Émise',
        issueDate: today,
        dueDate: addDaysIso(today, 15),
        items: [{ label: 'Prestation directe', quantity: 1, unitPrice: 600, tvaRate: 20 }],
      },
    });
    assert.equal(standalone.status, 201);
    assert.equal(standalone.data.invoice.quotationId, null);

    // Duplicating a converted invoice does NOT violate idx_invoices_quotation_unique and leaves quotationId = null
    const dupInv = await apiCall(
      `/api/admin/finance/invoices/${convertedInvoiceId}/duplicate`,
      { method: 'POST', cookie: adminCookie }
    );
    assert.equal(dupInv.status, 201);
    assert.equal(dupInv.data.invoice.quotationId, null);
    assert.equal(dupInv.data.invoice.status, 'Brouillon');

    // Partial payment on converted invoice updates linkedInvoice.status on the quotation
    const payRes = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: convertedInvoiceId,
        amount: 1000,
        paymentDate: today,
        paymentMethod: 'Virement bancaire',
      },
    });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.data.payment.amount, 1000);

    const invAfterPay = await apiCall(
      `/api/admin/finance/invoices/${convertedInvoiceId}`,
      { cookie: adminCookie }
    );
    assert.equal(invAfterPay.status, 200);
    assert.equal(invAfterPay.data.invoice.status, 'Partiellement payée');
    assert.equal(invAfterPay.data.invoice.remainingBalance, 2069);

    const quoteAfterPay = await apiCall(
      `/api/admin/quotations/${convertedQuotationId}`,
      { cookie: adminCookie }
    );
    assert.equal(quoteAfterPay.status, 200);
    assert.equal(
      quoteAfterPay.data.quotation.linkedInvoice.status,
      'Partiellement payée'
    );
  });

  it('8. Suppression d’un devis brouillon : disparition persistante après rechargement, en-têtes anti-cache et préservation des factures et clients', async () => {
    const today = getCasablancaToday();
    const db = getDb();

    // Create a draft quotation for companyA (which already has convertedInvoiceId & standalone invoices)
    const draftRes = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        issueDate: today,
        validUntil: addDaysIso(today, 15),
        status: 'Brouillon',
        items: [
          {
            label: 'Mission ponctuelle à supprimer',
            quantity: 1,
            unitPrice: 750,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(draftRes.status, 201);
    const draftId = draftRes.data.quotation.id as number;
    const draftRef = draftRes.data.quotation.reference as string;

    // Verify it is visible before deletion and GET uses Cache-Control: no-store
    const beforeRawRes = await fetch(`${baseUrl}/api/admin/quotations?page=1&pageSize=50`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(beforeRawRes.status, 200);
    const cacheControl = beforeRawRes.headers.get('cache-control') || '';
    assert.ok(cacheControl.includes('no-store'), `Expected no-store Cache-Control, got: ${cacheControl}`);
    const beforeData = await beforeRawRes.json() as { items: Array<{ id: number }> };
    assert.ok(beforeData.items.some((q) => q.id === draftId));

    // Delete the draft quotation
    const deleteRes = await apiCall(`/api/admin/quotations/${draftId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.data.ok, true);
    assert.equal(deleteRes.data.deletedId, draftId);
    assert.equal(deleteRes.data.reference, draftRef);

    // Repeating delete on the same ID must return 404 (never false success)
    const repeatDeleteRes = await apiCall(`/api/admin/quotations/${draftId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(repeatDeleteRes.status, 404);

    // Simulate page refresh: re-fetch admin list, search, detail, and client list
    const afterListRes = await apiCall('/api/admin/quotations?page=1&pageSize=50', {
      cookie: adminCookie,
    });
    assert.equal(afterListRes.status, 200);
    assert.equal(
      afterListRes.data.items.some((q: { id: number }) => q.id === draftId),
      false
    );

    const afterSearchRes = await apiCall(
      `/api/admin/quotations?search=${encodeURIComponent(draftRef)}`,
      { cookie: adminCookie }
    );
    assert.equal(afterSearchRes.status, 200);
    assert.equal(afterSearchRes.data.items.length, 0);

    const afterDetailRes = await apiCall(`/api/admin/quotations/${draftId}`, {
      cookie: adminCookie,
    });
    assert.equal(afterDetailRes.status, 404);

    const clientListAfter = await apiCall('/api/client/quotations?page=1&pageSize=50', {
      cookie: clientACookie,
    });
    assert.equal(clientListAfter.status, 200);
    assert.equal(
      clientListAfter.data.items.some((q: { id: number }) => q.id === draftId),
      false
    );

    // Verify SQLite rows (quotations & quotation_items) are truly deleted
    const dbQuote = db
      .prepare('SELECT id FROM quotations WHERE id = ?')
      .get(draftId);
    assert.equal(dbQuote, undefined);
    const dbQuoteItems = db
      .prepare('SELECT COUNT(*) as total FROM quotation_items WHERE quotation_id = ?')
      .get(draftId) as { total: number };
    assert.equal(dbQuoteItems.total, 0);

    // Verify companyA and its linked invoice remain completely intact
    const companyRow = db
      .prepare('SELECT id, company_name FROM companies WHERE id = ?')
      .get(companyAId) as { id: number; company_name: string } | undefined;
    assert.ok(companyRow);

    const linkedInvRes = await apiCall(
      `/api/admin/finance/invoices/${convertedInvoiceId}`,
      { cookie: adminCookie }
    );
    assert.equal(linkedInvRes.status, 200);
    assert.equal(linkedInvRes.data.invoice.reference, convertedInvoiceRef);
    assert.equal(linkedInvRes.data.invoice.quotationId, convertedQuotationId);

    // Converted quotation CANNOT be reverted to Brouillon or deleted, protecting invoice linkage
    const revertConvertedRes = await apiCall(
      `/api/admin/quotations/${convertedQuotationId}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'Brouillon' },
      }
    );
    assert.equal(revertConvertedRes.status, 409);

    const deleteConvertedRes = await apiCall(
      `/api/admin/quotations/${convertedQuotationId}`,
      {
        method: 'DELETE',
        cookie: adminCookie,
      }
    );
    assert.equal(deleteConvertedRes.status, 409);

    const invStillIntact = db
      .prepare('SELECT id, quotation_id, reference FROM invoices WHERE id = ?')
      .get(convertedInvoiceId) as
      | { id: number; quotation_id: number | null; reference: string }
      | undefined;
    assert.ok(invStillIntact);
    assert.equal(invStillIntact.quotation_id, convertedQuotationId);
  });
});
