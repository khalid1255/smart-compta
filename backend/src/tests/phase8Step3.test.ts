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

async function uploadFormCall(
  endpoint: string,
  cookie: string,
  formData: FormData
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${baseUrl}${endpoint}`, {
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

async function fetchBinary(
  endpoint: string,
  cookie: string
): Promise<{ status: number; contentType: string; buffer: Buffer }> {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: 'GET',
    headers: { Cookie: cookie },
  });
  const arr = await res.arrayBuffer();
  return {
    status: res.status,
    contentType: res.headers.get('content-type') || '',
    buffer: Buffer.from(arr),
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

describe('SMART COMPTA — Phase 8 Step 3: Client Portal & Notifications', () => {
  let adminCookie = '';
  let clientACookie = '';
  let clientBCookie = '';
  let companyAId = 0;
  let companyBId = 0;

  let quotationSentA1 = 0;
  let quotationSentA2 = 0;
  let quotationDraftA3 = 0;
  let clientADocumentId = 0;
  let adminDocumentAId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p8s3-'));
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
        email: 'admin.p8s3@smartcompta.ma',
        fullName: 'Expert Comptable Step 3',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(bootstrap.status, 201);
    adminCookie = bootstrap.cookie;

    const cA = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'MAGHREB TECH SARL',
        legalForm: 'SARL',
        ifNumber: '88110011',
        iceNumber: '001122334455881',
        city: 'Casablanca',
        address: '10 Bd Mohammed V',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-P8S3-A',
      },
    });
    assert.equal(cA.status, 201);
    companyAId = cA.data.company.id;

    const cB = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'RABAT LOGISTIQUE SAS',
        legalForm: 'SAS',
        ifNumber: '88220022',
        city: 'Rabat',
        status: 'ACTIVE',
        customAccessCode: 'ACCESS-P8S3-B',
      },
    });
    assert.equal(cB.status, 201);
    companyBId = cB.data.company.id;

    const loginA = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88110011', accessCode: 'ACCESS-P8S3-A' },
    });
    assert.equal(loginA.status, 200);
    clientACookie = loginA.cookie;

    const loginB = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88220022', accessCode: 'ACCESS-P8S3-B' },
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

  it('1. Migration 009 appliquée avec colonnes de décision, dépôt client et notifications', () => {
    const db = getDb();
    const mig = db
      .prepare(
        "SELECT version, name FROM schema_migrations WHERE name = '009_client_portal_interactive'"
      )
      .get() as { version: number; name: string } | undefined;
    assert.ok(mig);
    assert.equal(mig.version, 9);

    const quoteCols = db.prepare('PRAGMA table_info(quotations)').all() as Array<{ name: string }>;
    assert.ok(quoteCols.some((c) => c.name === 'decision_status'));
    assert.ok(quoteCols.some((c) => c.name === 'decision_at'));
    assert.ok(quoteCols.some((c) => c.name === 'decision_by_company_id'));

    const docCols = db.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>;
    assert.ok(docCols.some((c) => c.name === 'uploaded_by_role'));
    assert.ok(docCols.some((c) => c.name === 'uploaded_by_company_id'));

    const notifCols = db.prepare('PRAGMA table_info(notifications)').all() as Array<{ name: string }>;
    assert.ok(notifCols.some((c) => c.name === 'event_type'));
    assert.ok(notifCols.some((c) => c.name === 'entity_type'));
    assert.ok(notifCols.some((c) => c.name === 'entity_id'));
  });

  it('2. Envoi de devis crée une notification client et permet l’acceptation/refus client avec notification admin', async () => {
    const today = getCasablancaToday();
    const validUntil = addDaysIso(today, 30);

    // Create quotation A1 directly as Envoyé -> notifies client A
    const q1 = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Envoyé',
        issueDate: today,
        validUntil,
        items: [
          {
            label: 'Tenue comptable annuelle',
            quantity: 1,
            unitLabel: 'Forfait',
            unitPrice: 6000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(q1.status, 201);
    quotationSentA1 = q1.data.quotation.id;

    // Create quotation A2 as Brouillon then change to Envoyé
    const q2 = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Brouillon',
        issueDate: today,
        validUntil,
        items: [
          {
            label: 'Assistance contrôle fiscal',
            quantity: 1,
            unitLabel: 'Forfait',
            unitPrice: 4000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(q2.status, 201);
    quotationSentA2 = q2.data.quotation.id;

    const sendQ2 = await apiCall(`/api/admin/quotations/${quotationSentA2}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'Envoyé' },
    });
    assert.equal(sendQ2.status, 200);

    // Create quotation A3 left as Brouillon (should NOT trigger client notification)
    const q3 = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Brouillon',
        issueDate: today,
        validUntil,
        items: [
          {
            label: 'Mission interne brouillon',
            quantity: 1,
            unitLabel: 'Forfait',
            unitPrice: 1500,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(q3.status, 201);
    quotationDraftA3 = q3.data.quotation.id;

    // Client A should have 2 QUOTATION_SENT notifications
    const notifsBefore = await apiCall('/api/client/notifications', {
      cookie: clientACookie,
    });
    assert.equal(notifsBefore.status, 200);
    const quoteSentNotifs = notifsBefore.data.items.filter(
      (n: any) => n.eventType === 'QUOTATION_SENT'
    );
    assert.equal(quoteSentNotifs.length, 2);

    // Client A accepts quotation A1
    const acceptRes = await apiCall(
      `/api/client/quotations/${quotationSentA1}/decision`,
      {
        method: 'POST',
        cookie: clientACookie,
        body: { decision: 'Accepté' },
      }
    );
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.data.quotation.status, 'Accepté');
    assert.equal(acceptRes.data.quotation.decisionStatus, 'Accepté');
    assert.equal(acceptRes.data.quotation.decisionByCompanyId, companyAId);
    assert.ok(acceptRes.data.quotation.decisionAt);

    // Client A rejects quotation A2
    const rejectRes = await apiCall(
      `/api/client/quotations/${quotationSentA2}/decision`,
      {
        method: 'POST',
        cookie: clientACookie,
        body: { decision: 'Refusé' },
      }
    );
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.data.quotation.status, 'Refusé');
    assert.equal(rejectRes.data.quotation.decisionStatus, 'Refusé');
    assert.equal(rejectRes.data.quotation.decisionByCompanyId, companyAId);

    // Admin notifications should contain both client decisions
    const adminNotifs = await apiCall('/api/admin/notifications', {
      cookie: adminCookie,
    });
    assert.equal(adminNotifs.status, 200);
    assert.ok(
      adminNotifs.data.items.some(
        (n: any) =>
          n.recipientRole === 'ADMIN' &&
          n.eventType === 'QUOTATION_ACCEPTED' &&
          n.entityId === quotationSentA1
      )
    );
    assert.ok(
      adminNotifs.data.items.some(
        (n: any) =>
          n.recipientRole === 'ADMIN' &&
          n.eventType === 'QUOTATION_REJECTED' &&
          n.entityId === quotationSentA2
      )
    );
  });

  it('3. Rejette modification de devis déjà décidé, brouillon, invalide ou inter-entreprises', async () => {
    // Re-deciding an already accepted quotation -> 409
    const reDecide = await apiCall(
      `/api/client/quotations/${quotationSentA1}/decision`,
      {
        method: 'POST',
        cookie: clientACookie,
        body: { decision: 'Refusé' },
      }
    );
    assert.equal(reDecide.status, 409);

    // Deciding a Brouillon quotation -> 409
    const draftDecide = await apiCall(
      `/api/client/quotations/${quotationDraftA3}/decision`,
      {
        method: 'POST',
        cookie: clientACookie,
        body: { decision: 'Accepté' },
      }
    );
    assert.equal(draftDecide.status, 409);

    // Invalid decision payload -> 400
    const badPayload = await apiCall(
      `/api/client/quotations/${quotationSentA1}/decision`,
      {
        method: 'POST',
        cookie: clientACookie,
        body: { decision: 'Expiré' },
      }
    );
    assert.equal(badPayload.status, 400);

    // Cross-company access: Client B cannot decide Client A quotation -> 403
    const crossCompany = await apiCall(
      `/api/client/quotations/${quotationSentA1}/decision`,
      {
        method: 'POST',
        cookie: clientBCookie,
        body: { decision: 'Accepté' },
      }
    );
    assert.equal(crossCompany.status, 403);
  });

  it('4. Téléversement sécurisé de document par le client, validation stricte et isolation inter-entreprises', async () => {
    // Categories available to client
    const catRes = await apiCall('/api/client/documents/categories', {
      cookie: clientACookie,
    });
    assert.equal(catRes.status, 200);
    assert.ok(Array.isArray(catRes.data.categories) && catRes.data.categories.length > 0);

    // Reject disallowed extension (.txt)
    const txtForm = new FormData();
    txtForm.append('title', 'Fichier texte invalide');
    txtForm.append('category', 'Factures');
    txtForm.append(
      'file',
      new Blob(['hello world'], { type: 'text/plain' }),
      'notes.txt'
    );
    const badExtRes = await uploadFormCall('/api/client/documents', clientACookie, txtForm);
    assert.equal(badExtRes.status, 400);

    // Reject spoofed magic bytes (.pdf containing plain text)
    const spoofForm = new FormData();
    spoofForm.append('title', 'Faux PDF');
    spoofForm.append('category', 'Factures');
    spoofForm.append(
      'file',
      new Blob(['NOT_A_REAL_PDF_FILE'], { type: 'application/pdf' }),
      'fake.pdf'
    );
    const spoofRes = await uploadFormCall('/api/client/documents', clientACookie, spoofForm);
    assert.equal(spoofRes.status, 400);

    // Valid PDF upload (even if client tries to spoof companyId in body, server forces companyAId)
    const validPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
    const validForm = new FormData();
    validForm.append('companyId', String(companyBId));
    validForm.append('title', 'Relevé bancaire Mars');
    validForm.append('category', 'Factures');
    validForm.append('description', 'Pièce déposée par le client');
    validForm.append(
      'file',
      new Blob([validPdfBytes], { type: 'application/pdf' }),
      '../../etc/passwd/releve_mars.pdf'
    );

    const okUpload = await uploadFormCall('/api/client/documents', clientACookie, validForm);
    assert.equal(okUpload.status, 201);
    assert.equal(okUpload.data.document.companyId, companyAId);
    assert.equal(okUpload.data.document.uploadedByRole, 'CLIENT');
    assert.equal(okUpload.data.document.uploadedByCompanyId, companyAId);
    assert.ok(!okUpload.data.document.originalFilename.includes('..'));
    clientADocumentId = okUpload.data.document.id;

    // Verify Client A can download own uploaded file
    const downloadA = await fetchBinary(
      `/api/client/documents/${clientADocumentId}/download`,
      clientACookie
    );
    assert.equal(downloadA.status, 200);
    assert.equal(downloadA.contentType, 'application/pdf');
    assert.equal(downloadA.buffer.toString('ascii'), validPdfBytes.toString('ascii'));

    // Cross-company isolation: Client B cannot download Client A document -> 403
    const downloadCross = await fetchBinary(
      `/api/client/documents/${clientADocumentId}/download`,
      clientBCookie
    );
    assert.equal(downloadCross.status, 403);

    // Admin upload still works and notifies client A
    const adminForm = new FormData();
    adminForm.append('companyId', String(companyAId));
    adminForm.append('title', 'Bilan certifié 2025');
    adminForm.append('category', 'Bilans');
    adminForm.append(
      'file',
      new Blob([validPdfBytes], { type: 'application/pdf' }),
      'bilan_2025.pdf'
    );
    const adminUp = await uploadFormCall('/api/admin/documents', adminCookie, adminForm);
    assert.equal(adminUp.status, 201);
    assert.equal(adminUp.data.document.uploadedByRole, 'ADMIN');
    adminDocumentAId = adminUp.data.document.id;

    // Admin received notification for client upload
    const adminNotifs = await apiCall('/api/admin/notifications', {
      cookie: adminCookie,
    });
    assert.ok(
      adminNotifs.data.items.some(
        (n: any) =>
          n.recipientRole === 'ADMIN' &&
          n.eventType === 'DOCUMENT_UPLOADED' &&
          n.entityId === clientADocumentId
      )
    );
  });

  it('5. Relevé de compte client : exactitude financière, génération PDF et notifications factures/paiements', async () => {
    const today = getCasablancaToday();
    const pastDue = addDaysIso(today, -10);
    const futureDue = addDaysIso(today, 20);

    // Invoice 1 for A (overdue unpaid): 1000 HT + 20% TVA = 1200 TTC
    const inv1 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Émise',
        issueDate: addDaysIso(today, -25),
        dueDate: pastDue,
        items: [
          {
            label: 'Honoraires mensuels',
            quantity: 1,
            unitPrice: 1000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(inv1.status, 201);

    // Invoice 2 for A (issued, partially paid): 2000 HT + 20% TVA = 2400 TTC
    const inv2 = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Émise',
        issueDate: today,
        dueDate: futureDue,
        items: [
          {
            label: 'Conseil juridique',
            quantity: 1,
            unitPrice: 2000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(inv2.status, 201);
    const inv2Id = inv2.data.invoice.id;

    // Draft invoice for A (must be excluded from client statement and must NOT trigger notification)
    const invDraft = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyAId,
        status: 'Brouillon',
        issueDate: today,
        items: [
          {
            label: 'Facture brouillon interne',
            quantity: 1,
            unitPrice: 5000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(invDraft.status, 201);
    const invDraftId = invDraft.data.invoice.id;

    // Invoice for B (must never appear in Client A statement)
    const invB = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: companyBId,
        status: 'Émise',
        issueDate: today,
        dueDate: futureDue,
        items: [
          {
            label: 'Prestation client B',
            quantity: 1,
            unitPrice: 3000,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(invB.status, 201);

    // Record partial payment of 900 MAD on inv2
    const pay1 = await apiCall('/api/admin/finance/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        invoiceId: inv2Id,
        amount: 900,
        paymentDate: today,
        paymentMethod: 'Virement bancaire',
        paymentReference: 'VIR-8811',
      },
    });
    assert.equal(pay1.status, 201);

    // Client A statement check:
    // Total invoiced = 1200 + 2400 = 3600
    // Total paid = 900
    // Total remaining = 1200 + 1500 = 2700
    // Overdue count = 1
    const stmtA = await apiCall('/api/client/account-statement', {
      cookie: clientACookie,
    });
    assert.equal(stmtA.status, 200);
    assert.equal(stmtA.data.company.id, companyAId);
    assert.equal(stmtA.data.summary.totalInvoiced, 3600);
    assert.equal(stmtA.data.summary.totalPaid, 900);
    assert.equal(stmtA.data.summary.totalRemaining, 2700);
    assert.equal(stmtA.data.summary.activeInvoicesCount, 2);
    assert.equal(stmtA.data.summary.overdueInvoicesCount, 1);
    assert.equal(stmtA.data.invoices.length, 2);
    assert.equal(stmtA.data.payments.length, 1);
    assert.ok(stmtA.data.invoices.every((i: any) => i.companyId === companyAId));
    assert.ok(!stmtA.data.invoices.some((i: any) => i.id === invDraftId));

    // Client B statement check: isolated to company B only
    const stmtB = await apiCall('/api/client/account-statement', {
      cookie: clientBCookie,
    });
    assert.equal(stmtB.status, 200);
    assert.equal(stmtB.data.company.id, companyBId);
    assert.equal(stmtB.data.summary.totalInvoiced, 3600);
    assert.equal(stmtB.data.summary.totalPaid, 0);
    assert.equal(stmtB.data.summary.totalRemaining, 3600);
    assert.equal(stmtB.data.invoices.length, 1);

    // PDF generation check
    const stmtPdf = await fetchBinary(
      '/api/client/account-statement/pdf',
      clientACookie
    );
    assert.equal(stmtPdf.status, 200);
    assert.ok(stmtPdf.contentType.includes('application/pdf'));
    assert.equal(stmtPdf.buffer.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(stmtPdf.buffer.length > 1000);
  });

  it('6. Notifications client : création multi-événements, lecture, compteur et séparation stricte Admin/Client', async () => {
    const clientANotifs = await apiCall('/api/client/notifications', {
      cookie: clientACookie,
    });
    assert.equal(clientANotifs.status, 200);
    assert.ok(clientANotifs.data.unreadCount >= 6);
    assert.ok(
      clientANotifs.data.items.every(
        (n: any) => n.recipientRole === 'CLIENT' && n.companyId === companyAId
      )
    );

    const eventTypes = new Set(
      clientANotifs.data.items.map((n: any) => n.eventType)
    );
    assert.ok(eventTypes.has('QUOTATION_SENT'));
    assert.ok(eventTypes.has('QUOTATION_ACCEPTED'));
    assert.ok(eventTypes.has('QUOTATION_REJECTED'));
    assert.ok(eventTypes.has('INVOICE_ISSUED'));
    assert.ok(eventTypes.has('PAYMENT_RECEIVED'));
    assert.ok(eventTypes.has('DOCUMENT_UPLOADED'));

    // Ensure admin-only document notification did not leak draft invoice notifications
    assert.ok(
      !clientANotifs.data.items.some((n: any) =>
        String(n.message || '').includes('Facture brouillon interne')
      )
    );

    // Ensure Admin /api/admin/notifications strictly excludes CLIENT notifications
    const adminNotifs = await apiCall('/api/admin/notifications', {
      cookie: adminCookie,
    });
    assert.equal(adminNotifs.status, 200);
    assert.ok(
      adminNotifs.data.items.every((n: any) => n.recipientRole === 'ADMIN')
    );
    assert.ok(adminNotifs.data.items.length > 0);
    const adminOnlyNotifId = adminNotifs.data.items[0].id;

    // Client B notifications only contain Company B notifications (INVOICE_ISSUED for invB)
    const clientBNotifs = await apiCall('/api/client/notifications', {
      cookie: clientBCookie,
    });
    assert.equal(clientBNotifs.status, 200);
    assert.equal(clientBNotifs.data.items.length, 1);
    assert.equal(clientBNotifs.data.items[0].companyId, companyBId);
    const clientBNotifId = clientBNotifs.data.items[0].id;

    // Separation checks:
    // Client A cannot mark Admin notification read -> 404
    const markAdminByClient = await apiCall(
      `/api/client/notifications/${adminOnlyNotifId}/read`,
      { method: 'PATCH', cookie: clientACookie }
    );
    assert.equal(markAdminByClient.status, 404);

    // Client A cannot mark Client B notification read -> 404
    const markOtherClient = await apiCall(
      `/api/client/notifications/${clientBNotifId}/read`,
      { method: 'PATCH', cookie: clientACookie }
    );
    assert.equal(markOtherClient.status, 404);

    // Admin cannot call client endpoints -> 403; Client cannot call admin endpoints -> 403
    const adminOnClient = await apiCall('/api/client/notifications', {
      cookie: adminCookie,
    });
    assert.equal(adminOnClient.status, 403);
    const clientOnAdmin = await apiCall('/api/admin/notifications', {
      cookie: clientACookie,
    });
    assert.equal(clientOnAdmin.status, 403);

    // Client A marks one notification read
    const firstNotifA = clientANotifs.data.items[0];
    const initialUnread = clientANotifs.data.unreadCount;
    const markOne = await apiCall(
      `/api/client/notifications/${firstNotifA.id}/read`,
      { method: 'PATCH', cookie: clientACookie }
    );
    assert.equal(markOne.status, 200);
    assert.equal(markOne.data.notification.isRead, true);
    assert.equal(markOne.data.unreadCount, initialUnread - 1);

    // Client A marks all remaining read
    const markAll = await apiCall('/api/client/notifications/read-all', {
      method: 'POST',
      cookie: clientACookie,
    });
    assert.equal(markAll.status, 200);
    assert.equal(markAll.data.unreadCount, 0);

    // Client B's notification must remain unread (strict isolation)
    const clientBAfter = await apiCall('/api/client/notifications', {
      cookie: clientBCookie,
    });
    assert.equal(clientBAfter.data.unreadCount, 1);

    // Keep unused var referenced
    assert.ok(adminDocumentAId > 0);
  });
});
