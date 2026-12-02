import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import { getClientPaymentById } from '../services/payments.service.ts';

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
): Promise<{ status: number; data: any; rawBuffer?: Buffer; cookie: string }> {
  const headers: Record<string, string> = {};
  if (options.method && options.method !== 'GET') {
    headers['X-Requested-With'] = 'SmartCompta';
  }
  if (options.cookie) {
    headers['Cookie'] = options.cookie;
  }

  let fetchBody: BodyInit | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    fetchBody = JSON.stringify(options.body);
  }

  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: fetchBody,
  });

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/pdf')) {
    const ab = await res.arrayBuffer();
    return {
      status: res.status,
      data: null,
      rawBuffer: Buffer.from(ab),
      cookie: extractCookie(res),
    };
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, cookie: extractCookie(res) };
}

describe('SMART COMPTA — Suivi des règlements clients (Admin, Portail Client, PDF & Audit)', () => {
  let adminCookie = '';
  let client1Cookie = '';
  let client2Cookie = '';
  let company1Id = 0;
  let company2Id = 0;

  let inv1Id = 0; // Client 1: 1000.00 TTC (decimal partial + completion)
  let inv2Id = 0; // Client 1: 600.00 TTC (remains Unpaid)
  let inv3Id = 0; // Client 2: 2400.00 TTC (Client 2 isolated)

  let pay1Id = 0;
  let pay2Id = 0;
  let pay3Id = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p10-pay-'));
    const dbPath = path.join(tempDir, 'test.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);
    runMigrations(db); // Verify migration idempotency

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
        email: 'admin.reglements@smartcompta.ma',
        fullName: 'Expert Comptable',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootstrap.status, 201);
    adminCookie = bootstrap.cookie;

    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Casablanca Négoce SARL',
        legalForm: 'SARL',
        ifNumber: '99110011',
        iceNumber: '009911001122334',
        city: 'Casablanca',
        customAccessCode: 'CASA-9911',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Marrakech Tours SA',
        legalForm: 'SA',
        ifNumber: '99220022',
        city: 'Marrakech',
        customAccessCode: 'KECH-9922',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    const l1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '99110011', accessCode: c1.data.generatedAccessCode },
    });
    assert.equal(l1.status, 200);
    client1Cookie = l1.cookie;

    const l2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '99220022', accessCode: c2.data.generatedAccessCode },
    });
    assert.equal(l2.status, 200);
    client2Cookie = l2.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 012 appliquée sans conflit avec 009/010/011 et idempotente', () => {
    const db = getDb();
    const versions = (
      db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as Array<{
        version: number;
        name: string;
      }>
    );
    assert.ok(versions.some((v) => v.version === 9 && v.name === '009_client_portal_interactive'));
    assert.ok(versions.some((v) => v.version === 10 && v.name === '010_document_management'));
    assert.ok(versions.some((v) => v.version === 11 && v.name === '011_legal_dossier_google_drive'));
    assert.ok(versions.some((v) => v.version === 12 && v.name === '012_payment_tracking_enhancements'));

    const paymentCols = (
      db.prepare('PRAGMA table_info(payments)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    for (const col of ['updated_at', 'corrected_at', 'last_correction_reason']) {
      assert.ok(paymentCols.includes(col), `Column ${col} missing in payments`);
    }
  });

  it('2. Paiements partiels multiples, précision en centimes (333.33 + 666.67 = 1000.00) et statuts automatiques', async () => {
    // Invoice 1: 833.33 HT + 20% TVA => 83333 + 16667 = 100000 cents = 1000.00 TTC
    const r1 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Émise',
        issueDate: '2026-11-05',
        dueDate: '2026-12-25',
        internalNotes: 'SECRET_ADMIN_INV_NOTE',
        items: [
          {
            label: 'Assistance comptable trimestrielle',
            quantity: 1,
            unitPrice: 833.33,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(r1.status, 201);
    inv1Id = r1.data.invoice.id;
    assert.equal(r1.data.invoice.totalTtc, 1000);
    assert.equal(r1.data.invoice.amountPaid, 0);
    assert.equal(r1.data.invoice.remainingBalance, 1000);
    assert.equal(r1.data.invoice.paymentStatus, 'Non payée');
    assert.equal(r1.data.invoice.paymentProgressPercent, 0);

    // Invoice 2 (Client 1): 500 HT + 20% = 600 TTC
    const r2 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Émise',
        issueDate: '2026-11-10',
        dueDate: '2026-12-28',
        items: [{ label: 'Déclaration TVA', quantity: 1, unitPrice: 500, tvaRate: 20 }],
      },
    });
    assert.equal(r2.status, 201);
    inv2Id = r2.data.invoice.id;

    // Invoice 3 (Client 2): 2000 HT + 20% = 2400 TTC
    const r3 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company2Id,
        status: 'Émise',
        issueDate: '2026-11-12',
        dueDate: '2026-12-30',
        items: [{ label: 'Audit annuel', quantity: 1, unitPrice: 2000, tvaRate: 20 }],
      },
    });
    assert.equal(r3.status, 201);
    inv3Id = r3.data.invoice.id;

    // Partial payment 1: 333.33 MAD (with sensitive admin internal observation)
    const p1 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv1Id,
        amount: 333.33,
        paymentDate: '2026-11-14',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-333',
        observation: 'SECRET_ADMIN_PAY_OBS',
      },
    });
    assert.equal(p1.status, 201);
    pay1Id = p1.data.payment.id;
    assert.equal(p1.data.payment.invoicePaymentStatus, 'Partiellement payée');
    assert.equal(p1.data.payment.invoiceRemainingBalance, 666.67);

    // Partial payment 2: 300.00 MAD (not enough to settle)
    const p2 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv1Id,
        amount: 300,
        paymentDate: '2026-11-16',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-300',
      },
    });
    assert.equal(p2.status, 201);
    pay2Id = p2.data.payment.id;

    const invAfterTwo = await apiCall(`/api/admin/finance/invoices/${inv1Id}`, {
      cookie: adminCookie,
    });
    assert.equal(invAfterTwo.status, 200);
    assert.equal(invAfterTwo.data.invoice.amountPaid, 633.33);
    assert.equal(invAfterTwo.data.invoice.remainingBalance, 366.67);
    assert.equal(invAfterTwo.data.invoice.paymentStatus, 'Partiellement payée');
    assert.equal(invAfterTwo.data.invoice.paymentProgressPercent, 63);

    // Overpayment without confirmation must be blocked (366.68 > 366.67)
    const overBlocked = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv1Id,
        amount: 366.68,
        paymentDate: '2026-11-18',
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(overBlocked.status, 400);

    // Exact balance 366.67 completes the invoice cleanly (0.00 remaining)
    const p3 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv1Id,
        amount: 366.67,
        paymentDate: '2026-11-18',
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(p3.status, 201);
    pay3Id = p3.data.payment.id;
    assert.equal(p3.data.payment.invoicePaymentStatus, 'Payée');
    assert.equal(p3.data.payment.invoiceRemainingBalance, 0);
  });

  it('3. Correction auditée d’un paiement, synchronisation trésorerie, annulation et recalcul automatique', async () => {
    // Missing editReason must fail
    const badReason = await apiCall(`/api/admin/finance/payments/${pay2Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        amount: 250,
        editReason: 'ok',
      },
    });
    assert.equal(badReason.status, 400);

    // Overpayment on edit without confirmation must fail (max is 300 + 0 = 300)
    const overEdit = await apiCall(`/api/admin/finance/payments/${pay2Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        amount: 450,
        editReason: 'Tentative dépassement',
      },
    });
    assert.equal(overEdit.status, 400);

    // Valid correction: reduce pay2Id from 300 -> 200 (now total paid = 333.33 + 200 + 366.67 = 900.00, remaining = 100.00)
    const corrected = await apiCall(`/api/admin/finance/payments/${pay2Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        amount: 200,
        paymentMethod: 'Versement',
        paymentReference: 'VER-CORR-200',
        editReason: 'Rectification bordereau bancaire reçu',
      },
    });
    assert.equal(corrected.status, 200);
    assert.equal(corrected.data.payment.amount, 200);
    assert.equal(corrected.data.payment.paymentMethod, 'Versement');
    assert.equal(corrected.data.payment.invoicePaymentStatus, 'Partiellement payée');
    assert.equal(corrected.data.payment.invoiceAmountPaid, 900);
    assert.equal(corrected.data.payment.invoiceRemainingBalance, 100);
    assert.equal(
      corrected.data.payment.lastCorrectionReason,
      'Rectification bordereau bancaire reçu'
    );

    // Verify treasury cash_movements did NOT duplicate and reflects 20000 cents
    const db = getDb();
    const cmRows = db
      .prepare(
        "SELECT amount_cents, payment_method FROM cash_movements WHERE source_type = 'PAYMENT' AND source_id = ?"
      )
      .all(pay2Id) as Array<{ amount_cents: number; payment_method: string }>;
    assert.equal(cmRows.length, 1);
    assert.equal(cmRows[0].amount_cents, 20000);
    assert.equal(cmRows[0].payment_method, 'Versement');

    // Verify audit history for pay2Id has UPDATE + CREATE
    const histRes = await apiCall(`/api/admin/finance/payments/${pay2Id}/history`, {
      cookie: adminCookie,
    });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.data.history.length, 2);
    assert.equal(histRes.data.history[0].action, 'UPDATE');
    assert.equal(histRes.data.history[0].amount, 200);
    assert.equal(
      histRes.data.history[0].reason,
      'Rectification bordereau bancaire reçu'
    );
    assert.equal(histRes.data.history[1].action, 'CREATE');
    assert.equal(histRes.data.history[1].amount, 300);

    // Void pay2Id -> invoice remaining goes from 100 to 300; cash movement removed; VOID added to history
    const voidRes = await apiCall(`/api/admin/finance/payments/${pay2Id}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'Versement annulé par la banque' },
    });
    assert.equal(voidRes.status, 200);
    assert.equal(voidRes.data.payment.isVoided, true);
    assert.equal(voidRes.data.payment.invoiceAmountPaid, 700);
    assert.equal(voidRes.data.payment.invoiceRemainingBalance, 300);

    // Cannot edit a voided payment
    const editVoided = await apiCall(`/api/admin/finance/payments/${pay2Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { amount: 150, editReason: 'Tentative sur annulé' },
    });
    assert.equal(editVoided.status, 400);

    // Now pay remaining 300 on inv1Id cleanly so inv1Id is Payée (333.33 + 366.67 + 300 = 1000)
    const payFinal = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv1Id,
        amount: 300,
        paymentDate: '2026-11-20',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-SOLDE',
      },
    });
    assert.equal(payFinal.status, 201);
    assert.equal(payFinal.data.payment.invoicePaymentStatus, 'Payée');
    assert.equal(payFinal.data.payment.invoiceRemainingBalance, 0);

    // Partial payment on inv3Id (Client 2): 1000 out of 2400
    const payClient2 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv3Id,
        amount: 1000,
        paymentDate: '2026-11-21',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-KECH-01',
      },
    });
    assert.equal(payClient2.status, 201);
  });

  it('4. Synthèse Admin par client et filtres avancés (client, date, statut de paiement)', async () => {
    const ov = await apiCall('/api/admin/finance/payments/overview', {
      cookie: adminCookie,
    });
    assert.equal(ov.status, 200);
    // Global: Client1 (1000 + 600 = 1600 invoiced, 1000 paid, 600 due) + Client2 (2400 invoiced, 1000 paid, 1400 due)
    assert.equal(ov.data.totals.totalInvoiced, 4000);
    assert.equal(ov.data.totals.totalCollected, 2000);
    assert.equal(ov.data.totals.outstandingBalance, 2000);
    assert.equal(ov.data.totals.paymentProgressPercent, 50);

    const c1Summary = ov.data.clients.find((c: any) => c.companyId === company1Id);
    assert.ok(c1Summary);
    assert.equal(c1Summary.totalInvoiced, 1600);
    assert.equal(c1Summary.totalCollected, 1000);
    assert.equal(c1Summary.outstandingBalance, 600);
    assert.equal(c1Summary.paidCount, 1);
    assert.equal(c1Summary.unpaidCount, 1);

    // Filter payments by paymentStatus=Payée & companyId=company1Id
    const paidOnly = await apiCall(
      `/api/admin/finance/payments?companyId=${company1Id}&paymentStatus=Pay%C3%A9e&dateFrom=2026-11-15&dateTo=2026-11-22`,
      { cookie: adminCookie }
    );
    assert.equal(paidOnly.status, 200);
    assert.equal(paidOnly.data.items.length, 2); // pay3Id (18/11) + payFinal (20/11); pay1Id is 14/11 outside range

    // Filter voided payments explicitly
    const voidedOnly = await apiCall(
      `/api/admin/finance/payments?paymentStatus=VOIDED`,
      { cookie: adminCookie }
    );
    assert.equal(voidedOnly.status, 200);
    assert.equal(voidedOnly.data.items.length, 1);
    assert.equal(voidedOnly.data.items[0].id, pay2Id);
  });

  it('5. Espace Client : synthèse financière, historique règlements, lecture seule et zéro fuite de notes internes', async () => {
    const c1Ov = await apiCall('/api/client/payments/overview', {
      cookie: client1Cookie,
    });
    assert.equal(c1Ov.status, 200);
    assert.equal(c1Ov.data.summary.totalInvoiced, 1600);
    assert.equal(c1Ov.data.summary.totalPaid, 1000);
    assert.equal(c1Ov.data.summary.outstandingBalance, 600);
    assert.equal(c1Ov.data.summary.paymentProgressPercent, 63);
    assert.equal(c1Ov.data.payments.length, 3); // 3 active payments on inv1Id (voided pay2Id excluded)
    assert.equal(
      c1Ov.data.payments.some((p: any) => p.id === pay2Id),
      false
    );

    const rawOvJson = JSON.stringify(c1Ov.data);
    assert.equal(rawOvJson.includes('SECRET_ADMIN_PAY_OBS'), false);
    assert.equal(rawOvJson.includes('SECRET_ADMIN_INV_NOTE'), false);
    assert.equal(rawOvJson.includes('Versement annulé'), false);

    // Check client invoices include paymentStatus & sanitized payments
    const c1Invs = await apiCall('/api/client/invoices', {
      cookie: client1Cookie,
    });
    assert.equal(c1Invs.status, 200);
    assert.equal(c1Invs.data.items.length, 2);
    const serializedInvs = JSON.stringify(c1Invs.data);
    assert.equal(serializedInvs.includes('SECRET_ADMIN_PAY_OBS'), false);
    assert.equal(serializedInvs.includes('SECRET_ADMIN_INV_NOTE'), false);

    // Check sanitized getClientPaymentById strips internal notes before receipt PDF
    const clientPaymentObj = getClientPaymentById(company1Id, pay1Id);
    assert.equal(clientPaymentObj.observation, null);
    assert.equal(clientPaymentObj.createdByAdminId, null);

    // Client 2 cannot view Client 1's overview data or receipt PDF
    const c2Ov = await apiCall('/api/client/payments/overview', {
      cookie: client2Cookie,
    });
    assert.equal(c2Ov.status, 200);
    assert.equal(c2Ov.data.summary.totalInvoiced, 2400);
    assert.equal(c2Ov.data.summary.totalPaid, 1000);
    assert.equal(c2Ov.data.payments.length, 1);

    const crossRec = await apiCall(
      `/api/client/payments/${pay1Id}/receipt-pdf`,
      { cookie: client2Cookie }
    );
    assert.equal(crossRec.status, 404);

    // Client blocked from Admin payment routes
    for (const forbiddenCall of [
      apiCall('/api/admin/finance/payments/overview', { cookie: client1Cookie }),
      apiCall(`/api/admin/finance/payments/${pay1Id}`, {
        method: 'PUT',
        cookie: client1Cookie,
        body: { amount: 1, editReason: 'Hack' },
      }),
      apiCall(`/api/admin/finance/payments/${pay1Id}/history`, {
        cookie: client1Cookie,
      }),
    ]) {
      const r = await forbiddenCall;
      assert.equal(r.status, 403);
    }
  });

  it('6. Génération PDF facture incluant montants payés, solde restant, statut règlement et historique', async () => {
    const [paidPdf, unpaidPdf, clientPdf] = await Promise.all([
      apiCall(`/api/admin/finance/invoices/${inv1Id}/pdf`, {
        cookie: adminCookie,
      }),
      apiCall(`/api/admin/finance/invoices/${inv2Id}/pdf`, {
        cookie: adminCookie,
      }),
      apiCall(`/api/client/invoices/${inv1Id}/pdf`, {
        cookie: client1Cookie,
      }),
    ]);

    for (const res of [paidPdf, unpaidPdf, clientPdf]) {
      assert.equal(res.status, 200);
      assert.ok(res.rawBuffer && res.rawBuffer.length > 500);
      assert.equal(res.rawBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
      assert.ok(res.rawBuffer.toString('latin1').includes('%%EOF'));
    }

    // Invoice with 3 active payments should contain more PDF content than unpaid invoice without payments table
    assert.ok(paidPdf.rawBuffer!.length > unpaidPdf.rawBuffer!.length);
  });
});
