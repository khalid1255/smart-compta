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
    formData?: FormData;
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
  if (options.formData) {
    fetchBody = options.formData;
  } else if (options.body !== undefined) {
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

describe('SMART COMPTA — Phase 7: Gestion financière du cabinet & paiements clients', () => {
  let adminCookie = '';
  let client1Cookie = '';
  let client2Cookie = '';
  let company1Id = 0;
  let company2Id = 0;

  let fee1Id = 0;
  let invoice1Id = 0;
  let invoice2Id = 0;
  let draftInvoiceId = 0;
  let payment1Id = 0;
  let payment2Id = 0;
  let expense1Id = 0;
  let expenseUnpaidId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p7-'));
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

    // Bootstrap admin
    const bootstrap = await apiCall('/api/auth/bootstrap', {
      method: 'POST',
      body: {
        email: 'admin.finance@smartcompta.ma',
        fullName: 'Expert Comptable Principal',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootstrap.status, 201);
    adminCookie = bootstrap.cookie;

    // Create 2 client companies
    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Atlas Import SARL',
        legalForm: 'SARL',
        ifNumber: '77001122',
        iceNumber: '001122334455667',
        city: 'Casablanca',
        email: 'compta@atlas-import.ma',
        customAccessCode: 'ATLAS-7700',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Rabat Conseil SA',
        legalForm: 'SA',
        ifNumber: '88003344',
        city: 'Rabat',
        customAccessCode: 'RABAT-8800',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    // Login clients
    const login1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '77001122', accessCode: c1.data.generatedAccessCode },
    });
    assert.equal(login1.status, 200);
    client1Cookie = login1.cookie;

    const login2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88003344', accessCode: c2.data.generatedAccessCode },
    });
    assert.equal(login2.status, 200);
    client2Cookie = login2.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Configuration et mise à jour des honoraires client avec historique', async () => {
    const created = await apiCall('/api/admin/finance/fees', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        label: 'Tenue comptable mensuelle',
        description: 'Saisie, TVA et déclarations sociales',
        billingFrequency: 'MONTHLY',
        amountHt: 3500,
        tvaRate: 20,
        isTvaExempt: false,
        startDate: '2026-01-01',
        internalNotes: 'Accord tarifaire annuel confidentialisé',
      },
    });
    assert.equal(created.status, 201);
    fee1Id = created.data.fee.id;
    assert.equal(created.data.fee.amountHt, 3500);
    assert.equal(created.data.fee.amountTtc, 4200);

    const updated = await apiCall(`/api/admin/finance/fees/${fee1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { amountHt: 4000 },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.fee.amountHt, 4000);
    assert.equal(updated.data.fee.amountTtc, 4800);

    const history = await apiCall(`/api/admin/finance/fees/${fee1Id}/history`, {
      cookie: adminCookie,
    });
    assert.equal(history.status, 200);
    assert.equal(history.data.history.length, 2);
    assert.equal(history.data.history[0].action, 'UPDATE');
    assert.equal(history.data.history[1].action, 'CREATE');
  });

  it('2 & 3. Création facture avec numérotation séquentielle FAC-YYYY-XXXX et calcul serveur exact (HT, remise, TVA, TTC)', async () => {
    const res1 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Émise',
        issueDate: '2026-11-10',
        dueDate: '2026-12-10',
        discountPercent: 10,
        additionalFees: 100,
        additionalFeesLabel: 'Timbres fiscaux',
        additionalFeesIsTvaExempt: true,
        internalNotes: 'Note interne secrète facture 1',
        items: [
          {
            feeId: fee1Id,
            label: 'Honoraires comptables Novembre',
            quantity: 2,
            unitLabel: 'Mois',
            unitPrice: 1000, // 2000 HT brut
            discountPercent: 0,
            tvaRate: 20,
            isTvaExempt: false,
          },
        ],
      },
    });
    assert.equal(res1.status, 201);
    const inv = res1.data.invoice;
    invoice1Id = inv.id;

    assert.equal(inv.reference, 'FAC-2026-0001');
    // 2000 - 10% = 1800 taxable lines + 100 exempt fees => 1900 taxableBase
    // TVA = 20% of 1800 = 360; TTC = 1900 + 360 = 2260
    assert.equal(inv.subtotalHt, 2000);
    assert.equal(inv.discountAmount, 200);
    assert.equal(inv.taxableBase, 1900);
    assert.equal(inv.tvaAmount, 360);
    assert.equal(inv.totalTtc, 2260);
    assert.equal(inv.remainingBalance, 2260);
  });

  it('4. Prévention des collisions de numérotation séquentielle sur factures successives et duplication', async () => {
    const res2 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company2Id,
        status: 'Émise',
        issueDate: '2026-11-01',
        dueDate: '2026-11-15',
        items: [
          {
            label: 'Mission juridique création',
            quantity: 1,
            unitPrice: 1000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(res2.status, 201);
    invoice2Id = res2.data.invoice.id;
    assert.equal(res2.data.invoice.reference, 'FAC-2026-0002');

    const dup = await apiCall(
      `/api/admin/finance/invoices/${invoice2Id}/duplicate`,
      {
        method: 'POST',
        cookie: adminCookie,
      }
    );
    assert.equal(dup.status, 201);
    draftInvoiceId = dup.data.invoice.id;
    assert.equal(dup.data.invoice.status, 'Brouillon');
    assert.notEqual(dup.data.invoice.reference, 'FAC-2026-0002');
  });

  it('5. Paiement partiel et mise à jour automatique du statut (Partiellement payée)', async () => {
    const pay = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invoice1Id,
        amount: 1000,
        paymentDate: '2026-11-12',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-ATLAS-01',
        idempotencyKey: 'idem-pay-1',
      },
    });
    assert.equal(pay.status, 201);
    payment1Id = pay.data.payment.id;
    assert.equal(pay.data.payment.receiptReference, 'REC-2026-0001');

    const invAfter = await apiCall(`/api/admin/finance/invoices/${invoice1Id}`, {
      cookie: adminCookie,
    });
    assert.equal(invAfter.status, 200);
    assert.equal(invAfter.data.invoice.status, 'Partiellement payée');
    assert.equal(invAfter.data.invoice.amountPaid, 1000);
    assert.equal(invAfter.data.invoice.remainingBalance, 1260);
  });

  it('7 & 8. Blocage dépassement du reste à payer sans confirmation + prévention paiements en double', async () => {
    // Duplicate idempotencyKey
    const dupIdem = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invoice1Id,
        amount: 500,
        paymentDate: '2026-11-12',
        paymentMethod: 'Espèces',
        idempotencyKey: 'idem-pay-1',
      },
    });
    assert.equal(dupIdem.status, 409);

    // Duplicate exact entry without idempotencyKey
    const dupSame = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invoice1Id,
        amount: 1000,
        paymentDate: '2026-11-12',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-ATLAS-01',
      },
    });
    assert.equal(dupSame.status, 409);

    // Overpayment without confirmation
    const overNoConfirm = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invoice1Id,
        amount: 1500, // remaining is 1260
        paymentDate: '2026-11-13',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-999',
      },
    });
    assert.equal(overNoConfirm.status, 400);
  });

  it('6. Paiement final soldant la facture (Payée) et vérification confirmation trop-perçu sur facture brouillon bloquée', async () => {
    // Payment on draft invoice must fail
    const draftPay = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: draftInvoiceId,
        amount: 100,
        paymentDate: '2026-11-13',
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(draftPay.status, 400);

    const finalPay = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invoice1Id,
        amount: 1260,
        paymentDate: '2026-11-15',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-2026-12',
      },
    });
    assert.equal(finalPay.status, 201);
    payment2Id = finalPay.data.payment.id;

    const invAfter = await apiCall(`/api/admin/finance/invoices/${invoice1Id}`, {
      cookie: adminCookie,
    });
    assert.equal(invAfter.data.invoice.status, 'Payée');
    assert.equal(invAfter.data.invoice.amountPaid, 2260);
    assert.equal(invAfter.data.invoice.remainingBalance, 0);
  });

  it('9. Passage automatique au statut En retard pour factures échues', async () => {
    const res = await apiCall(
      `/api/admin/finance/invoices/${invoice2Id}?referenceDate=2026-11-20`,
      { cookie: adminCookie }
    );
    assert.equal(res.status, 200);
    assert.equal(res.data.invoice.status, 'En retard');
  });

  it('10. Création, modification, pièce justificative PDF sécurisée et suppression d’une dépense cabinet', async () => {
    const categories = await apiCall('/api/admin/finance/expense-categories', {
      cookie: adminCookie,
    });
    assert.equal(categories.status, 200);
    assert.ok(categories.data.categories.length >= 12);
    const loyerCat = categories.data.categories.find(
      (c: any) => c.name === 'Loyer'
    );
    assert.ok(loyerCat);

    // Create PAID expense with valid PDF attachment
    const fd = new FormData();
    fd.append('categoryId', String(loyerCat.id));
    fd.append('description', 'Loyer bureau cabinet Novembre 2026');
    fd.append('supplier', 'SCI Hassan II');
    fd.append('reference', 'QUI-2026-11');
    fd.append('amount', '500');
    fd.append('expenseDate', '2026-11-05');
    fd.append('paymentStatus', 'PAYÉE');
    fd.append('paymentMethod', 'Virement bancaire');
    fd.append(
      'file',
      new File([Buffer.from('%PDF-1.4\n%justificatif\n')], 'quittance.pdf', {
        type: 'application/pdf',
      })
    );

    const created = await apiCall('/api/admin/finance/expenses', {
      method: 'POST',
      cookie: adminCookie,
      formData: fd,
    });
    assert.equal(created.status, 201);
    expense1Id = created.data.expense.id;
    assert.equal(created.data.expense.hasAttachment, true);

    // Reject fake PDF magic bytes
    const badFd = new FormData();
    badFd.append('categoryId', String(loyerCat.id));
    badFd.append('description', 'Test faux PDF');
    badFd.append('amount', '100');
    badFd.append(
      'file',
      new File([Buffer.from('NOT_A_PDF_SCRIPT')], 'malicious.pdf', {
        type: 'application/pdf',
      })
    );
    const badRes = await apiCall('/api/admin/finance/expenses', {
      method: 'POST',
      cookie: adminCookie,
      formData: badFd,
    });
    assert.equal(badRes.status, 400);

    // Create an UNPAID expense then delete it
    const unpaid = await apiCall('/api/admin/finance/expenses', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryName: 'Honoraires sous-traitance',
        description: 'Dépense non encore réglée',
        amount: 260,
        expenseDate: '2026-11-18',
        paymentStatus: 'NON PAYÉE',
      },
    });
    assert.equal(unpaid.status, 201);
    expenseUnpaidId = unpaid.data.expense.id;

    // Modify paid expense amount from 500 to 600
    const updated = await apiCall(`/api/admin/finance/expenses/${expense1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { amount: 600 },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.expense.amount, 600);

    // Download attachment works
    const dl = await apiCall(
      `/api/admin/finance/expenses/${expense1Id}/attachment`,
      { cookie: adminCookie }
    );
    assert.equal(dl.status, 200);
    assert.ok(dl.rawBuffer?.subarray(0, 5).toString('ascii') === '%PDF-');
  });

  it('11 & 12. Mise à jour automatique trésorerie, solde initial et calcul exact du solde théorique + correction auditée', async () => {
    const setRes = await apiCall('/api/admin/finance/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        initialCashBalance: 10000,
        bankName: 'Attijariwafa Bank',
        bankRib: '007780000123456789012345',
      },
    });
    assert.equal(setRes.status, 200);

    // Inflows = 1000 + 1260 = 2260; Outflows = 600 (unpaid 260 must NOT be in treasury outflows!)
    // Theoretical balance = 10000 + 2260 - 600 = 11660
    const tr1 = await apiCall('/api/admin/finance/treasury', {
      cookie: adminCookie,
    });
    assert.equal(tr1.status, 200);
    assert.equal(tr1.data.initialBalance, 10000);
    assert.equal(tr1.data.totalInflows, 2260);
    assert.equal(tr1.data.totalOutflows, 600);
    assert.equal(tr1.data.theoreticalBalance, 11660);

    // Audited manual correction +340
    const corr = await apiCall('/api/admin/finance/treasury/corrections', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        direction: 'IN',
        amount: 340,
        movementDate: '2026-11-20',
        label: 'Régularisation caisse espèces',
        notes: 'Ajustement suite inventaire de caisse validé',
      },
    });
    assert.equal(corr.status, 201);

    const tr2 = await apiCall('/api/admin/finance/treasury', {
      cookie: adminCookie,
    });
    assert.equal(tr2.data.theoreticalBalance, 12000);

    // Deleting unpaid expense does not break treasury
    const del = await apiCall(`/api/admin/finance/expenses/${expenseUnpaidId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(del.status, 200);
  });

  it('13. Tableau de bord financier : distinction CA encaissé vs Factures émises vs Créances vs Dépenses vs Résultat', async () => {
    const dash = await apiCall(
      '/api/admin/finance/dashboard?preset=CUSTOM&dateFrom=2026-11-01&dateTo=2026-11-30&referenceDate=2026-11-20',
      { cookie: adminCookie }
    );
    assert.equal(dash.status, 200);

    const kpis = dash.data.kpis;
    // Collected revenue = 2260 (payments on invoice1); Invoiced total = 2260 (inv1) + 1200 (inv2) = 3460
    assert.equal(kpis.collectedRevenue, 2260);
    assert.equal(kpis.invoicedTotal, 3460);
    assert.equal(kpis.clientReceivables, 1200); // inv2 unpaid 1200 TTC
    assert.equal(kpis.totalExpenses, 600);
    assert.equal(kpis.simplifiedResult, 1660); // 2260 - 600
    assert.equal(kpis.overdueInvoicesCount, 1);
    assert.equal(kpis.overdueClientsCount, 1);
    assert.ok(dash.data.charts.monthlySeries.length >= 1);
    assert.ok(dash.data.charts.expensesByCategory.length >= 1);
    assert.ok(dash.data.charts.paymentsByClient.length >= 1);
  });

  it('14. Préparation et traçabilité des relances clients (impayés / retards)', async () => {
    const overview = await apiCall(
      '/api/admin/finance/reminders?referenceDate=2026-11-20',
      { cookie: adminCookie }
    );
    assert.equal(overview.status, 200);
    assert.equal(overview.data.externalDeliveryConfigured, false);
    assert.ok(
      overview.data.candidates.some((c: any) => c.invoiceId === invoice2Id)
    );

    const prep = await apiCall('/api/admin/finance/reminders', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: invoice2Id,
        reminderType: 'OVERDUE',
        channel: 'EMAIL_PREPARED',
      },
    });
    assert.equal(prep.status, 201);
    assert.ok(prep.data.reminder.preparedText.includes('FAC-2026-0002'));
    const reminderId = prep.data.reminder.id;

    const complete = await apiCall(
      `/api/admin/finance/reminders/${reminderId}/complete`,
      { method: 'POST', cookie: adminCookie }
    );
    assert.equal(complete.status, 200);
    assert.equal(complete.data.reminder.status, 'COMPLETED');
  });

  it('15. Génération des 4 documents PDF (Facture, Reçu paiement, État honoraires, Relevé client)', async () => {
    const [invPdf, recPdf, feePdf, stmtPdf] = await Promise.all([
      apiCall(`/api/admin/finance/invoices/${invoice1Id}/pdf`, {
        cookie: adminCookie,
      }),
      apiCall(`/api/admin/finance/payments/${payment1Id}/receipt-pdf`, {
        cookie: adminCookie,
      }),
      apiCall(`/api/admin/finance/companies/${company1Id}/fees-pdf`, {
        cookie: adminCookie,
      }),
      apiCall(`/api/admin/finance/companies/${company1Id}/statement-pdf`, {
        cookie: adminCookie,
      }),
    ]);

    for (const r of [invPdf, recPdf, feePdf, stmtPdf]) {
      assert.equal(r.status, 200);
      assert.ok(r.rawBuffer && r.rawBuffer.length > 500);
      assert.equal(r.rawBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
    }
  });

  it('16, 17, 18, 19 & 20. Isolation stricte côté client, blocage accès admin/autres clients, masquage notes internes & audit logs', async () => {
    // Client 1 sees only company1's issued/paid invoices (NOT draft, NOT company2's invoice2) and NEVER internalNotes
    const c1Invoices = await apiCall('/api/client/invoices', {
      cookie: client1Cookie,
    });
    assert.equal(c1Invoices.status, 200);
    assert.equal(c1Invoices.data.items.length, 1);
    assert.equal(c1Invoices.data.items[0].id, invoice1Id);
    assert.equal(c1Invoices.data.items[0].internalNotes, undefined);

    const c1Detail = await apiCall(`/api/client/invoices/${invoice1Id}`, {
      cookie: client1Cookie,
    });
    assert.equal(c1Detail.status, 200);
    assert.equal(c1Detail.data.invoice.internalNotes, undefined);
    assert.equal(c1Detail.data.invoice.payments.length, 2);

    // Client 1 can download own invoice PDF & own receipt PDF
    const c1InvPdf = await apiCall(`/api/client/invoices/${invoice1Id}/pdf`, {
      cookie: client1Cookie,
    });
    assert.equal(c1InvPdf.status, 200);
    assert.equal(c1InvPdf.rawBuffer?.subarray(0, 5).toString('ascii'), '%PDF-');

    const c1RecPdf = await apiCall(
      `/api/client/payments/${payment2Id}/receipt-pdf`,
      { cookie: client1Cookie }
    );
    assert.equal(c1RecPdf.status, 200);

    // Client 2 CANNOT see Client 1's invoice or receipt or draft
    const crossInv = await apiCall(`/api/client/invoices/${invoice1Id}`, {
      cookie: client2Cookie,
    });
    assert.equal(crossInv.status, 404);

    const crossPdf = await apiCall(`/api/client/invoices/${invoice1Id}/pdf`, {
      cookie: client2Cookie,
    });
    assert.equal(crossPdf.status, 404);

    const crossRec = await apiCall(
      `/api/client/payments/${payment1Id}/receipt-pdf`,
      { cookie: client2Cookie }
    );
    assert.equal(crossRec.status, 404);

    const draftAccess = await apiCall(`/api/client/invoices/${draftInvoiceId}`, {
      cookie: client2Cookie,
    });
    assert.equal(draftAccess.status, 404);

    // Client CANNOT access Admin finance endpoints (expenses, treasury, fees, settings, dashboard)
    for (const adminEndpoint of [
      '/api/admin/finance/dashboard',
      '/api/admin/finance/expenses',
      '/api/admin/finance/treasury',
      '/api/admin/finance/settings',
      '/api/admin/finance/fees',
    ]) {
      const forbidden = await apiCall(adminEndpoint, { cookie: client1Cookie });
      assert.equal(forbidden.status, 403);
    }

    const clientCreateFee = await apiCall('/api/admin/finance/fees', {
      method: 'POST',
      cookie: client1Cookie,
      body: {
        companyId: company1Id,
        label: 'Tentative',
        billingFrequency: 'MONTHLY',
        amountHt: 1,
        startDate: '2026-11-01',
      },
    });
    assert.equal(clientCreateFee.status, 403);

    // Verify audit logs recorded key Phase 7 actions
    const db = getDb();
    const auditActions = (
      db.prepare('SELECT DISTINCT action FROM audit_logs').all() as Array<{
        action: string;
      }>
    ).map((r) => r.action);
    for (const expectedAction of [
      'CLIENT_FEE_CREATE',
      'INVOICE_CREATE',
      'PAYMENT_RECORD',
      'EXPENSE_CREATE',
      'CASH_CORRECTION',
      'FIN_SETTINGS_UPDATE',
    ]) {
      assert.ok(
        auditActions.includes(expectedAction),
        `Audit log missing ${expectedAction}`
      );
    }
  });
});
