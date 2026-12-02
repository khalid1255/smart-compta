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

describe('SMART COMPTA — Matrice complète paiements partiels & multiples (7 scénarios)', () => {
  let adminCookie = '';
  let client1Cookie = '';
  let client2Cookie = '';
  let company1Id = 0;
  let company2Id = 0;

  let fullInvId = 0; // Scénario 1 : paiement intégral en 1 fois (3 000 DH)
  let twoPartInvId = 0; // Scénario 2 : paiement en 2 versements (4 000 DH)
  let multiDateInvId = 0; // Scénario 3 & 4 : 6 000 DH (2 000 + 1 500 + 2 500)
  let auditInvId = 0; // Scénario 5 : correction & annulation sans suppression physique
  let existingUnpaidInvId = 0; // Scénario 7 : facture existante intacte après re-migration

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-partial-matrix-'));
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
        email: 'admin.matrix@smartcompta.ma',
        fullName: 'Expert Comptable Matrix',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootstrap.status, 201);
    adminCookie = bootstrap.cookie;

    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Atlas Industries SARL',
        legalForm: 'SARL',
        ifNumber: '88110011',
        iceNumber: '008811001122334',
        city: 'Casablanca',
        customAccessCode: 'ATLS-8811',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'Souss Distribution SA',
        legalForm: 'SA',
        ifNumber: '88220022',
        city: 'Agadir',
        customAccessCode: 'SOUS-8822',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    const l1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88110011', accessCode: c1.data.generatedAccessCode },
    });
    assert.equal(l1.status, 200);
    client1Cookie = l1.cookie;

    const l2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88220022', accessCode: c2.data.generatedAccessCode },
    });
    assert.equal(l2.status, 200);
    client2Cookie = l2.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Paiement intégral en une seule fois (Non payée -> Payée, 100%)', async () => {
    // 2500 HT + 20% TVA = 3000 TTC
    const invRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Émise',
        issueDate: '2026-12-01',
        dueDate: '2026-12-31',
        items: [{ label: 'Mission conseil fiscal', quantity: 1, unitPrice: 2500, tvaRate: 20 }],
      },
    });
    assert.equal(invRes.status, 201);
    fullInvId = invRes.data.invoice.id;
    assert.equal(invRes.data.invoice.totalTtc, 3000);
    assert.equal(invRes.data.invoice.paymentStatus, 'Non payée');
    assert.equal(invRes.data.invoice.paymentProgressPercent, 0);

    const payRes = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: fullInvId,
        amount: 3000,
        paymentDate: '2026-12-02',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-FULL-01',
      },
    });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.data.payment.invoicePaymentStatus, 'Payée');
    assert.equal(payRes.data.payment.invoiceAmountPaid, 3000);
    assert.equal(payRes.data.payment.invoiceRemainingBalance, 0);

    const checkInv = await apiCall(`/api/admin/finance/invoices/${fullInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(checkInv.status, 200);
    assert.equal(checkInv.data.invoice.status, 'Payée');
    assert.equal(checkInv.data.invoice.paymentStatus, 'Payée');
    assert.equal(checkInv.data.invoice.paymentProgressPercent, 100);
    assert.equal(checkInv.data.invoice.payments.length, 1);
  });

  it('2. Paiement en deux versements (Non payée -> Partiellement payée -> Payée)', async () => {
    // 4000 TTC exonéré
    const invRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Envoyée',
        issueDate: '2026-12-01',
        dueDate: '2026-12-31',
        items: [
          {
            label: 'Honoraires tenue mensuelle',
            quantity: 1,
            unitPrice: 4000,
            isTvaExempt: true,
          },
        ],
      },
    });
    assert.equal(invRes.status, 201);
    twoPartInvId = invRes.data.invoice.id;

    const p1 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: twoPartInvId,
        amount: 1600,
        paymentDate: '2026-12-03',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-2P-1',
      },
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.data.payment.invoicePaymentStatus, 'Partiellement payée');
    assert.equal(p1.data.payment.invoiceAmountPaid, 1600);
    assert.equal(p1.data.payment.invoiceRemainingBalance, 2400);

    const midInv = await apiCall(`/api/admin/finance/invoices/${twoPartInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(midInv.data.invoice.status, 'Partiellement payée');
    assert.equal(midInv.data.invoice.paymentProgressPercent, 40);

    const p2 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: twoPartInvId,
        amount: 2400,
        paymentDate: '2026-12-12',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-2P-2',
      },
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.data.payment.invoicePaymentStatus, 'Payée');
    assert.equal(p2.data.payment.invoiceAmountPaid, 4000);
    assert.equal(p2.data.payment.invoiceRemainingBalance, 0);

    const doneInv = await apiCall(`/api/admin/finance/invoices/${twoPartInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(doneInv.data.invoice.status, 'Payée');
    assert.equal(doneInv.data.invoice.paymentProgressPercent, 100);
    assert.equal(doneInv.data.invoice.payments.length, 2);
  });

  it('3 & 4. Paiement en 3 versements à des dates différentes (6 000 DH = 2 000 + 1 500 + 2 500) puis solde final', async () => {
    // 5000 HT + 20% TVA = 6000 TTC
    const invRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Émise',
        issueDate: '2026-12-01',
        dueDate: '2026-12-31',
        internalNotes: 'CONFIDENTIEL_INTERNE_MATRICE',
        items: [{ label: 'Bilan et liasse fiscale 2026', quantity: 1, unitPrice: 5000, tvaRate: 20 }],
      },
    });
    assert.equal(invRes.status, 201);
    multiDateInvId = invRes.data.invoice.id;
    assert.equal(invRes.data.invoice.totalTtc, 6000);
    assert.equal(invRes.data.invoice.amountPaid, 0);
    assert.equal(invRes.data.invoice.remainingBalance, 6000);
    assert.equal(invRes.data.invoice.paymentStatus, 'Non payée');

    // Versement 1 : 2 000 DH le 02/12/2026 -> 33%, restant 4 000 DH
    const v1 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: multiDateInvId,
        amount: 2000,
        paymentDate: '2026-12-02',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-6000-01',
        observation: 'INTERNE_OBSERVATION_V1',
      },
    });
    assert.equal(v1.status, 201);

    const afterV1 = await apiCall(`/api/admin/finance/invoices/${multiDateInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(afterV1.data.invoice.totalTtc, 6000);
    assert.equal(afterV1.data.invoice.amountPaid, 2000);
    assert.equal(afterV1.data.invoice.remainingBalance, 4000);
    assert.equal(afterV1.data.invoice.paymentProgressPercent, 33);
    assert.equal(afterV1.data.invoice.paymentStatus, 'Partiellement payée');
    assert.equal(afterV1.data.invoice.status, 'Partiellement payée');

    // Versement 2 : 1 500 DH le 10/12/2026 -> 3 500 DH payés, 2 500 DH restants, 58%
    const v2 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: multiDateInvId,
        amount: 1500,
        paymentDate: '2026-12-10',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-6000-02',
      },
    });
    assert.equal(v2.status, 201);

    const afterV2 = await apiCall(`/api/admin/finance/invoices/${multiDateInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(afterV2.data.invoice.totalTtc, 6000);
    assert.equal(afterV2.data.invoice.amountPaid, 3500);
    assert.equal(afterV2.data.invoice.remainingBalance, 2500);
    assert.equal(afterV2.data.invoice.paymentProgressPercent, 58);
    assert.equal(afterV2.data.invoice.paymentStatus, 'Partiellement payée');
    assert.equal(afterV2.data.invoice.status, 'Partiellement payée');

    // Scénario 4 : Paiement du dernier solde restant : 2 500 DH le 20/12/2026 -> Payée, 0 DH restant, 100%
    const v3 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: multiDateInvId,
        amount: 2500,
        paymentDate: '2026-12-20',
        paymentMethod: 'Espèces',
        paymentReference: 'ESP-6000-03',
      },
    });
    assert.equal(v3.status, 201);

    const afterV3 = await apiCall(`/api/admin/finance/invoices/${multiDateInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(afterV3.data.invoice.totalTtc, 6000);
    assert.equal(afterV3.data.invoice.amountPaid, 6000);
    assert.equal(afterV3.data.invoice.remainingBalance, 0);
    assert.equal(afterV3.data.invoice.paymentProgressPercent, 100);
    assert.equal(afterV3.data.invoice.paymentStatus, 'Payée');
    assert.equal(afterV3.data.invoice.status, 'Payée');
    assert.equal(afterV3.data.invoice.payments.length, 3);
    assert.deepEqual(
      afterV3.data.invoice.payments.map((p: any) => p.paymentDate),
      ['2026-12-20', '2026-12-10', '2026-12-02']
    );
  });

  it('5. Correction et annulation non destructives avec audit complet et recalcul automatique', async () => {
    const invRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        status: 'Émise',
        issueDate: '2026-12-01',
        dueDate: '2026-12-31',
        items: [{ label: 'Audit social', quantity: 1, unitPrice: 2000, isTvaExempt: true }],
      },
    });
    assert.equal(invRes.status, 201);
    auditInvId = invRes.data.invoice.id;

    const pA = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: auditInvId,
        amount: 800,
        paymentDate: '2026-12-04',
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-AUD-1',
      },
    });
    assert.equal(pA.status, 201);
    const pAId = pA.data.payment.id;

    const pB = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: auditInvId,
        amount: 1200,
        paymentDate: '2026-12-08',
        paymentMethod: 'Chèque',
        paymentReference: 'CHQ-AUD-2',
      },
    });
    assert.equal(pB.status, 201);
    const pBId = pB.data.payment.id;

    // Correction sans motif valide -> 400
    const missingReasonEdit = await apiCall(`/api/admin/finance/payments/${pAId}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { amount: 700, editReason: 'ab' },
    });
    assert.equal(missingReasonEdit.status, 400);

    // Correction valide de 800 -> 500 : facture passe de Payée (2000) à Partiellement payée (1700 / 300 restant)
    const editOk = await apiCall(`/api/admin/finance/payments/${pAId}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        amount: 500,
        paymentDate: '2026-12-05',
        paymentMethod: 'Versement',
        paymentReference: 'VER-AUD-1-CORR',
        editReason: 'Erreur de saisie montant bordereau',
      },
    });
    assert.equal(editOk.status, 200);
    assert.equal(editOk.data.payment.amount, 500);
    assert.equal(editOk.data.payment.invoiceAmountPaid, 1700);
    assert.equal(editOk.data.payment.invoiceRemainingBalance, 300);
    assert.equal(editOk.data.payment.invoicePaymentStatus, 'Partiellement payée');

    // Annulation sans motif valide -> 400
    const badVoid = await apiCall(`/api/admin/finance/payments/${pBId}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'x' },
    });
    assert.equal(badVoid.status, 400);

    // Annulation valide de pB (1200) -> seul pA (500) reste actif ; pB est marqué is_voided = 1 (pas supprimé)
    const voidOk = await apiCall(`/api/admin/finance/payments/${pBId}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'Chèque rejeté pour provision insuffisante' },
    });
    assert.equal(voidOk.status, 200);
    assert.equal(voidOk.data.payment.isVoided, true);
    assert.equal(voidOk.data.payment.invoiceAmountPaid, 500);
    assert.equal(voidOk.data.payment.invoiceRemainingBalance, 1500);
    assert.equal(voidOk.data.payment.invoicePaymentStatus, 'Partiellement payée');

    // Vérification SQLite : aucune suppression physique + traçabilité payment_history & audit_logs
    const db = getDb();
    const payRows = db
      .prepare('SELECT id, is_voided, void_reason FROM payments WHERE invoice_id = ? ORDER BY id')
      .all(auditInvId) as Array<{ id: number; is_voided: number; void_reason: string | null }>;
    assert.equal(payRows.length, 2);
    assert.equal(payRows[1].is_voided, 1);
    assert.equal(payRows[1].void_reason, 'Chèque rejeté pour provision insuffisante');

    const activeCash = db
      .prepare("SELECT source_id, amount_cents FROM cash_movements WHERE source_type = 'PAYMENT' AND source_id IN (?, ?)")
      .all(pAId, pBId) as Array<{ source_id: number; amount_cents: number }>;
    assert.equal(activeCash.length, 1);
    assert.equal(activeCash[0].source_id, pAId);
    assert.equal(activeCash[0].amount_cents, 50000);

    const histB = await apiCall(`/api/admin/finance/payments/${pBId}/history`, {
      cookie: adminCookie,
    });
    assert.equal(histB.status, 200);
    assert.equal(histB.data.history[0].action, 'VOID');
    assert.equal(histB.data.history[1].action, 'CREATE');

    const auditCountRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM audit_logs WHERE action IN ('PAYMENT_UPDATE', 'PAYMENT_VOID') AND target_id IN (?, ?)"
      )
      .get(pAId, pBId) as { cnt: number };
    assert.equal(auditCountRow.cnt, 2);
  });

  it('6. Refus d’un paiement supérieur au solde restant (par défaut et paramètre strict)', async () => {
    // Sur auditInvId : solde restant = 1500 DH, allowOverpaymentWithConfirmation = true par défaut mais sans confirmation
    const over1 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: auditInvId,
        amount: 1500.01,
        paymentDate: '2026-12-11',
        paymentMethod: 'Virement bancaire',
      },
    });
    assert.equal(over1.status, 400);

    // Tentative de paiement sur facture déjà intégralement payée (multiDateInvId : 0 DH restant)
    const onPaidInv = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: multiDateInvId,
        amount: 100,
        paymentDate: '2026-12-21',
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(onPaidInv.status, 400);

    // Désactivation stricte du paramètre global : même avec allowOverpaymentConfirmed=true, le dépassement est bloqué
    const disableOver = await apiCall('/api/admin/finance/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: { allowOverpaymentWithConfirmation: false },
    });
    assert.equal(disableOver.status, 200);

    const overBlockedStrict = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: auditInvId,
        amount: 1600,
        paymentDate: '2026-12-11',
        paymentMethod: 'Virement bancaire',
        allowOverpaymentConfirmed: true,
      },
    });
    assert.equal(overBlockedStrict.status, 400);

    // Réactivation : reste bloqué si allowOverpaymentConfirmed=false
    const enableOver = await apiCall('/api/admin/finance/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: { allowOverpaymentWithConfirmation: true },
    });
    assert.equal(enableOver.status, 200);

    const stillBlocked = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: auditInvId,
        amount: 1600,
        paymentDate: '2026-12-11',
        paymentMethod: 'Virement bancaire',
        allowOverpaymentConfirmed: false,
      },
    });
    assert.equal(stillBlocked.status, 400);
  });

  it('7. Conservation des données existantes, PDF facture/reçu et isolation stricte Portail Client', async () => {
    // Facture existante non payée avant re-vérification migration
    const existingRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company2Id,
        status: 'Émise',
        issueDate: '2026-12-01',
        dueDate: '2026-12-29',
        items: [{ label: 'Facture existante Client 2', quantity: 1, unitPrice: 1200, isTvaExempt: true }],
      },
    });
    assert.equal(existingRes.status, 201);
    existingUnpaidInvId = existingRes.data.invoice.id;

    // Ré-exécution idempotente des migrations ne doit altérer aucune facture ni paiement
    runMigrations(getDb());
    const afterMig = await apiCall(`/api/admin/finance/invoices/${multiDateInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(afterMig.data.invoice.amountPaid, 6000);
    assert.equal(afterMig.data.invoice.remainingBalance, 0);
    assert.equal(afterMig.data.invoice.paymentStatus, 'Payée');

    const afterMigC2 = await apiCall(`/api/admin/finance/invoices/${existingUnpaidInvId}`, {
      cookie: adminCookie,
    });
    assert.equal(afterMigC2.data.invoice.totalTtc, 1200);
    assert.equal(afterMigC2.data.invoice.paymentStatus, 'Non payée');

    // Portail Client 1 : vision consolidée exacte, zéro note interne ou paiement annulé exposé
    const c1Ov = await apiCall('/api/client/payments/overview', {
      cookie: client1Cookie,
    });
    assert.equal(c1Ov.status, 200);
    // Client 1 total : 3000 + 4000 + 6000 + 2000 = 15000 ; payés : 3000 + 4000 + 6000 + 500 = 13500 ; restant = 1500
    assert.equal(c1Ov.data.summary.totalInvoiced, 15000);
    assert.equal(c1Ov.data.summary.totalPaid, 13500);
    assert.equal(c1Ov.data.summary.outstandingBalance, 1500);
    assert.equal(c1Ov.data.summary.paymentProgressPercent, 90);

    const rawC1 = JSON.stringify(c1Ov.data);
    assert.equal(rawC1.includes('CONFIDENTIEL_INTERNE_MATRICE'), false);
    assert.equal(rawC1.includes('INTERNE_OBSERVATION_V1'), false);
    assert.equal(rawC1.includes('Chèque rejeté pour provision insuffisante'), false);

    // Client 2 isolé : ne voit ni les factures ni les PDF de Client 1
    const c2CrossInv = await apiCall(`/api/client/invoices/${multiDateInvId}`, {
      cookie: client2Cookie,
    });
    assert.equal(c2CrossInv.status, 404);

    const c2CrossPdf = await apiCall(`/api/client/invoices/${multiDateInvId}/pdf`, {
      cookie: client2Cookie,
    });
    assert.equal(c2CrossPdf.status, 404);

    // Client bloqué en écriture sur les paiements (403)
    const clientWriteBlocked = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: client1Cookie,
      body: {
        invoiceId: auditInvId,
        amount: 100,
        paymentDate: '2026-12-12',
        paymentMethod: 'Espèces',
      },
    });
    assert.equal(clientWriteBlocked.status, 403);

    // PDF Facture Admin, PDF Facture Client & PDF Reçu de paiement valides
    const firstPayId = c1Ov.data.payments[0].id;
    const [adminPdf, clientPdf, receiptPdf] = await Promise.all([
      apiCall(`/api/admin/finance/invoices/${multiDateInvId}/pdf`, { cookie: adminCookie }),
      apiCall(`/api/client/invoices/${multiDateInvId}/pdf`, { cookie: client1Cookie }),
      apiCall(`/api/client/payments/${firstPayId}/receipt-pdf`, { cookie: client1Cookie }),
    ]);

    for (const res of [adminPdf, clientPdf, receiptPdf]) {
      assert.equal(res.status, 200);
      assert.ok(res.rawBuffer && res.rawBuffer.length > 500);
      assert.equal(res.rawBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
      assert.ok(res.rawBuffer.toString('latin1').includes('%%EOF'));
    }
  });
});
