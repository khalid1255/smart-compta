import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import { resolveSafeDocumentPath } from '../services/documents.service.ts';
import { syncOverdueDocumentRequests } from '../services/documentWorkflow.service.ts';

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
): Promise<{
  status: number;
  data: any;
  buffer: Buffer;
  headers: Headers;
  cookie: string;
}> {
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
    body: options.formData
      ? options.formData
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined,
  });

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const contentType = res.headers.get('content-type') || '';

  let data: any = null;
  if (contentType.includes('application/json')) {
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

function makePdfBuffer(text = 'SMART COMPTA PHASE 8 PDF'): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% ${text}\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`,
    'utf8'
  );
}

function makePngBuffer(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
}

function makeDocxBuffer(): Buffer {
  const header = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const body = Buffer.from(
    '[Content_Types].xmlword/document.xmlSMART_COMPTA_DOCX_TEST',
    'latin1'
  );
  return Buffer.concat([header, body]);
}

function makeXlsxBuffer(): Buffer {
  const header = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const body = Buffer.from(
    '[Content_Types].xmlxl/workbook.xmlSMART_COMPTA_XLSX_TEST',
    'latin1'
  );
  return Buffer.concat([header, body]);
}

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function toBlob(buf: Buffer, type: string): Blob {
  return new Blob([new Uint8Array(buf)], { type });
}

describe('SMART COMPTA — Phase 8: Gestion Documentaire Avancée & Espace Client', () => {
  let adminCookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company1Cookie = '';
  let company2Cookie = '';

  let customFolderId = 0;
  let deadline1Id = 0;
  let invoice1Id = 0;
  let adminDocId = 0;
  let clientDoc1Id = 0;
  let clientDoc2Id = 0;
  let clientSub1Id = 0;
  let clientSub2Id = 0;
  let request1Id = 0;
  let request2Id = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p8-'));
    const dbPath = path.join(tempDir, 'test-p8.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;
    process.env.MAX_UPLOAD_SIZE_BYTES = String(100 * 1024);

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
        email: 'admin@smartcompta.ma',
        fullName: 'Expert Comptable Phase 8',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'CASABLANCA IMPORT SARL',
        legalForm: 'SARL',
        ifNumber: '11223344',
        iceNumber: '001122334000011',
        city: 'Casablanca',
        mainActivity: 'Import-Export',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'TANGER LOGISTIQUE SAS',
        legalForm: 'SAS',
        ifNumber: '55667788',
        iceNumber: '005566778000022',
        city: 'Tanger',
        mainActivity: 'Transport',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    const l1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: {
        ifNumber: '11223344',
        accessCode: c1.data.generatedAccessCode,
      },
    });
    assert.equal(l1.status, 200);
    company1Cookie = l1.cookie;

    const l2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: {
        ifNumber: '55667788',
        accessCode: c2.data.generatedAccessCode,
      },
    });
    assert.equal(l2.status, 200);
    company2Cookie = l2.cookie;

    // Create a tax deadline and invoice for Company 1 so document linking can be tested
    const dlRes = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Déclaration TVA Mensuelle Octobre 2026',
        taxCategory: 'TVA',
        dueDate: '2026-11-20',
        periodLabel: 'Octobre 2026',
        isGlobal: false,
        companyId: company1Id,
      },
    });
    assert.equal(dlRes.status, 201);
    deadline1Id = dlRes.data.deadline.id;

    const invRes = await apiCall('/api/admin/finance/invoices', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        issueDate: '2026-11-01',
        dueDate: '2026-11-30',
        status: 'Émise',
        items: [
          {
            label: 'Honoraires comptabilité mensuelle',
            quantity: 1,
            unitLabel: 'Mois',
            unitPrice: 2500,
            tvaRate: 20,
            isTvaExempt: false,
          },
        ],
      },
    });
    assert.equal(invRes.status, 201);
    invoice1Id = invRes.data.invoice.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      if (server) server.close(() => resolve());
      else resolve();
    });
    closeDb();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Migration 010 appliquée, 14 catégories GED initiales présentes et catégories Phase 3 préservées', async () => {
    const db = getDb();
    const mig = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 10')
      .get() as { version: number; name: string } | undefined;
    assert.ok(mig);
    assert.equal(mig.name, '010_document_management');

    const p3Cats = await apiCall('/api/admin/documents/categories', {
      cookie: adminCookie,
    });
    assert.equal(p3Cats.status, 200);
    assert.equal(p3Cats.data.categories.length, 11);

    const gedCats = await apiCall('/api/admin/ged/categories', {
      cookie: adminCookie,
    });
    assert.equal(gedCats.status, 200);
    assert.equal(gedCats.data.categories.length, 14);
    assert.ok(
      gedCats.data.categories.some(
        (c: any) => c.name === "Factures d'achat" && c.isDefault === true
      )
    );
    assert.ok(
      gedCats.data.categories.some(
        (c: any) => c.name === 'Relevés bancaires' && c.isDefault === true
      )
    );
  });

  it('2. CRUD catégories & sous-catégories GED et protection des catégories système', async () => {
    const createParent = await apiCall('/api/admin/ged/categories', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'Douane & Transit' },
    });
    assert.equal(createParent.status, 201);
    const parentId = createParent.data.category.id;

    const createSub = await apiCall('/api/admin/ged/categories', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'DUM Import', parentId },
    });
    assert.equal(createSub.status, 201);
    assert.equal(createSub.data.category.parentId, parentId);

    const renameSub = await apiCall(
      `/api/admin/ged/categories/${createSub.data.category.id}`,
      {
        method: 'PUT',
        cookie: adminCookie,
        body: { name: 'DUM Import / Export' },
      }
    );
    assert.equal(renameSub.status, 200);
    assert.equal(renameSub.data.category.name, 'DUM Import / Export');

    // Cannot delete default category
    const gedCats = await apiCall('/api/admin/ged/categories', {
      cookie: adminCookie,
    });
    const defCat = gedCats.data.categories.find((c: any) => c.isDefault);
    const delDef = await apiCall(`/api/admin/ged/categories/${defCat.id}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(delDef.status, 400);

    // Can delete unused custom subcategory
    const delSub = await apiCall(
      `/api/admin/ged/categories/${createSub.data.category.id}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    assert.equal(delSub.status, 200);
  });

  it('3. Dossier numérique indépendant par entreprise : initialisation Année/Mois/Catégories, création, renommage & suppression contrôlée', async () => {
    const initRes = await apiCall('/api/admin/ged/folders/init-company', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        year: 2026,
        includeMonths: true,
        includeCategories: true,
      },
    });
    assert.equal(initRes.status, 201);
    const folders: any[] = initRes.data.folders;
    const root = folders.find((f) => f.folderType === 'COMPANY_ROOT');
    const year2026 = folders.find(
      (f) => f.folderType === 'YEAR' && f.year === 2026
    );
    assert.ok(root);
    assert.ok(year2026);
    assert.equal(
      folders.filter((f) => f.folderType === 'MONTH').length,
      12
    );

    const createCustom = await apiCall('/api/admin/ged/folders', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        parentId: year2026.id,
        name: 'Dossier Contrôle Fiscal 2026',
      },
    });
    assert.equal(createCustom.status, 201);
    customFolderId = createCustom.data.folder.id;

    // Duplicate folder rejected
    const dupFolder = await apiCall('/api/admin/ged/folders', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        parentId: year2026.id,
        name: 'dossier contrôle fiscal 2026',
      },
    });
    assert.equal(dupFolder.status, 409);

    const renameRes = await apiCall(`/api/admin/ged/folders/${customFolderId}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { name: 'Archives Contrôle 2026' },
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.data.folder.name, 'Archives Contrôle 2026');

    // Company 2 has completely separate folder tree
    const c2Folders = await apiCall(
      `/api/admin/ged/folders?companyId=${company2Id}`,
      { cookie: adminCookie }
    );
    assert.equal(c2Folders.status, 200);
    assert.equal(c2Folders.data.folders.length, 0);
  });

  it('4. Téléversement Admin sécurisé (PDF, PNG, DOCX, XLSX), liens échéance/facture, tags, notes confidentielles & rejet fichiers dangereux', async () => {
    // Reject spoofed EXE disguised as PDF
    const badForm = new FormData();
    badForm.append('companyId', String(company1Id));
    badForm.append('title', 'Fichier malveillant');
    badForm.append('category', 'Autres documents');
    badForm.append(
      'file',
      toBlob(Buffer.from('MZ\x90\x00FAKE_EXE'), 'application/pdf'),
      'virus.pdf'
    );
    const badRes = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: badForm,
    });
    assert.equal(badRes.status, 400);

    // Reject path traversal in storage path helper
    assert.throws(() => resolveSafeDocumentPath('../../etc/passwd'));
    assert.throws(() => resolveSafeDocumentPath('sub/file.pdf'));

    // Upload valid PDF linked to deadline, invoice, folder, tags & internalNotes
    const pdfForm = new FormData();
    pdfForm.append('companyId', String(company1Id));
    pdfForm.append('title', 'Quittance TVA Octobre 2026');
    pdfForm.append('category', 'Déclarations TVA');
    pdfForm.append('year', '2026');
    pdfForm.append('month', '10');
    pdfForm.append('accountingPeriod', 'Octobre 2026');
    pdfForm.append('folderId', String(customFolderId));
    pdfForm.append('taxDeadlineId', String(deadline1Id));
    pdfForm.append('invoiceId', String(invoice1Id));
    pdfForm.append('tags', 'TVA, Simpl-TVA, Octobre');
    pdfForm.append('clientComment', 'Déclaration déposée dans les délais.');
    pdfForm.append('internalNotes', 'CONFIDENTIEL_ADMIN_SOLDE_REPORT_4500');
    pdfForm.append(
      'file',
      toBlob(makePdfBuffer('QUITTANCE_TVA'), 'application/pdf'),
      'quittance-tva-10-2026.pdf'
    );
    const upPdf = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: pdfForm,
    });
    assert.equal(upPdf.status, 201);
    adminDocId = upPdf.data.document.id;
    assert.equal(upPdf.data.document.storedFilename, undefined);
    assert.equal(upPdf.data.document.taxDeadlineId, deadline1Id);
    assert.equal(upPdf.data.document.invoiceId, invoice1Id);
    assert.equal(upPdf.data.document.tags.length, 3);
    assert.equal(
      upPdf.data.document.internalNotes,
      'CONFIDENTIEL_ADMIN_SOLDE_REPORT_4500'
    );
    assert.ok(upPdf.data.document.folderPath.includes('Archives Contrôle 2026'));

    // Cannot delete non-empty folder
    const delNonEmpty = await apiCall(
      `/api/admin/ged/folders/${customFolderId}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    assert.equal(delNonEmpty.status, 400);

    // Upload valid XLSX by Admin
    const xlsxForm = new FormData();
    xlsxForm.append('companyId', String(company1Id));
    xlsxForm.append('title', 'Balance Générale 2026');
    xlsxForm.append('category', 'Documents comptables');
    xlsxForm.append('year', '2026');
    xlsxForm.append(
      'file',
      toBlob(makeXlsxBuffer(), XLSX_MIME),
      'balance-2026.xlsx'
    );
    const upXlsx = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: xlsxForm,
    });
    assert.equal(upXlsx.status, 201);
    assert.equal(upXlsx.data.document.mimeType, XLSX_MIME);
  });

  it('5. Demandes de documents manquants : création, notification client & brouillon Email/WhatsApp', async () => {
    const reqRes = await apiCall('/api/admin/document-requests', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        title: 'Relevé bancaire Attijariwafa — Octobre 2026',
        category: 'Relevés bancaires',
        periodLabel: 'Octobre 2026',
        dueDate: '2099-12-20',
        adminComment: 'Merci de fournir le relevé complet PDF.',
        internalNotes: 'SECRET_DEMANDE_INTERNE_COMPTE_BANQUE',
      },
    });
    assert.equal(reqRes.status, 201);
    request1Id = reqRes.data.request.id;
    assert.equal(reqRes.data.request.status, 'En attente');
    assert.equal(
      reqRes.data.manualReminderDraft.externalDeliveryConfigured,
      false
    );
    assert.ok(reqRes.data.manualReminderDraft.whatsappText.includes('Attijariwafa'));

    // Client sees request WITHOUT internalNotes
    const clientReqs = await apiCall('/api/client/document-requests', {
      cookie: company1Cookie,
    });
    assert.equal(clientReqs.status, 200);
    const found = clientReqs.data.items.find((r: any) => r.id === request1Id);
    assert.ok(found);
    assert.equal(found.internalNotes, undefined);

    // Client received notification
    const cNotifs = await apiCall('/api/client/notifications', {
      cookie: company1Cookie,
    });
    assert.equal(cNotifs.status, 200);
    assert.ok(
      cNotifs.data.items.some(
        (n: any) =>
          n.requestId === request1Id &&
          n.notificationType === 'DOCUMENT_REQUEST_CREATED'
      )
    );
  });

  it('6. Transmission multi-fichiers par le client (PDF + DOCX + PNG), classement automatique, réponse à une demande & notification Admin', async () => {
    const subForm = new FormData();
    subForm.append('title', 'Relevé & Justificatifs Octobre');
    subForm.append('category', 'Relevés bancaires');
    subForm.append('periodLabel', 'Octobre 2026');
    subForm.append('year', '2026');
    subForm.append('month', '10');
    subForm.append('requestId', String(request1Id));
    subForm.append('tags', 'Attijariwafa, Banque');
    subForm.append('description', 'Voici les 2 fichiers demandés.');
    subForm.append(
      'files',
      toBlob(makePdfBuffer('RELEVE_BANCAIRE'), 'application/pdf'),
      'releve-oct-2026.pdf'
    );
    subForm.append(
      'files',
      toBlob(makeDocxBuffer(), DOCX_MIME),
      'etat-rapprochement.docx'
    );

    const subRes = await apiCall('/api/client/documents/submit', {
      method: 'POST',
      cookie: company1Cookie,
      formData: subForm,
    });
    assert.equal(subRes.status, 201);
    assert.equal(subRes.data.documents.length, 2);
    assert.equal(subRes.data.submissions.length, 2);
    clientDoc1Id = subRes.data.documents[0].id;
    clientDoc2Id = subRes.data.documents[1].id;
    clientSub1Id = subRes.data.submissions[0].id;
    clientSub2Id = subRes.data.submissions[1].id;
    assert.equal(subRes.data.documents[0].documentStatus, 'Envoyé');
    assert.equal(subRes.data.documents[0].sourceOrigin, 'CLIENT');

    // Linked request transitioned to 'Document transmis'
    const clientReqs = await apiCall('/api/client/document-requests', {
      cookie: company1Cookie,
    });
    const req1 = clientReqs.data.items.find((r: any) => r.id === request1Id);
    assert.equal(req1.status, 'Document transmis');

    // Admin received notification
    const adminNotifs = await apiCall('/api/admin/notifications', {
      cookie: adminCookie,
    });
    assert.equal(adminNotifs.status, 200);
    assert.ok(
      adminNotifs.data.items.some(
        (n: any) =>
          n.notificationType === 'CLIENT_DOCUMENT_SUBMITTED' &&
          n.companyId === company1Id
      )
    );

    // Extra PNG upload without request (for draft deletion test later)
    const pngForm = new FormData();
    pngForm.append('title', 'Ticket caisse brouillon');
    pngForm.append('category', "Factures d'achat");
    pngForm.append(
      'file',
      toBlob(makePngBuffer(), 'image/png'),
      'ticket.png'
    );
    const pngRes = await apiCall('/api/client/documents/submit', {
      method: 'POST',
      cookie: company1Cookie,
      formData: pngForm,
    });
    assert.equal(pngRes.status, 201);
  });

  it('7. Workflow complet de révision Admin : En cours -> Document à corriger -> Validé + notifications client + confidentialité notes internes', async () => {
    // Step 1: En cours de traitement
    const step1 = await apiCall(
      `/api/admin/document-submissions/${clientSub1Id}/review`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          status: 'En cours de traitement',
          adminComment: 'Vérification comptable en cours.',
          internalNotes: 'INTERNAL_AUDIT_NOTE_DO_NOT_LEAK',
        },
      }
    );
    assert.equal(step1.status, 200);
    assert.equal(step1.data.submission.status, 'En cours de traitement');

    // Step 2: Document à corriger on sub2
    const step2 = await apiCall(
      `/api/admin/document-submissions/${clientSub2Id}/review`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          status: 'Document à corriger',
          adminComment: 'Merci de signer l’état de rapprochement.',
          internalNotes: 'INTERNAL_SUB2_SECRET',
        },
      }
    );
    assert.equal(step2.status, 200);
    assert.equal(step2.data.submission.status, 'Document à corriger');

    // Step 3: Validé on sub1 -> linked request becomes Accepté
    const step3 = await apiCall(
      `/api/admin/document-submissions/${clientSub1Id}/review`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          status: 'Validé',
          adminComment: 'Relevé complet validé et comptabilisé.',
          internalNotes: 'INTERNAL_FINAL_VALIDATION_SECRET',
        },
      }
    );
    assert.equal(step3.status, 200);
    assert.equal(step3.data.submission.status, 'Validé');
    assert.equal(
      step3.data.manualReminderDraft.externalDeliveryConfigured,
      false
    );

    // Linked request should now be 'Accepté'
    const adminReqs = await apiCall('/api/admin/document-requests', {
      cookie: adminCookie,
    });
    const req1 = adminReqs.data.items.find((r: any) => r.id === request1Id);
    assert.equal(req1.status, 'Accepté');

    // Client checks submissions & document detail -> internalNotes MUST NEVER appear
    const clientSubs = await apiCall('/api/client/submissions', {
      cookie: company1Cookie,
    });
    assert.equal(clientSubs.status, 200);
    const cSub1 = clientSubs.data.items.find((s: any) => s.id === clientSub1Id);
    assert.equal(cSub1.status, 'Validé');
    assert.equal(cSub1.internalNotes, undefined);
    assert.ok(cSub1.history.length >= 3);

    const cDocDetail = await apiCall(`/api/client/documents/${clientDoc1Id}`, {
      cookie: company1Cookie,
    });
    assert.equal(cDocDetail.status, 200);
    assert.equal(cDocDetail.data.document.internalNotes, undefined);
    assert.equal(
      cDocDetail.data.document.clientComment,
      'Relevé complet validé et comptabilisé.'
    );
  });

  it('8. Commentaires client vs Notes internes confidentielles sur un document', async () => {
    const commentRes = await apiCall(
      `/api/admin/documents/${adminDocId}/comments`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: {
          clientComment: 'Nouvelle observation publique pour le client.',
          internalNotes: 'ULTRA_CONFIDENTIEL_CABINET_TVA',
        },
      }
    );
    assert.equal(commentRes.status, 200);
    assert.equal(
      commentRes.data.document.internalNotes,
      'ULTRA_CONFIDENTIEL_CABINET_TVA'
    );

    // Admin history includes internal note log
    const adminHist = await apiCall(
      `/api/admin/documents/${adminDocId}/history`,
      { cookie: adminCookie }
    );
    assert.equal(adminHist.status, 200);
    assert.ok(
      adminHist.data.history.some((h: any) => h.action === 'INTERNAL_NOTE_UPDATE')
    );

    // Client history MUST NOT include internal note log or secret text
    const clientDetail = await apiCall(`/api/client/documents/${adminDocId}`, {
      cookie: company1Cookie,
    });
    assert.equal(clientDetail.status, 200);
    assert.equal(clientDetail.data.document.internalNotes, undefined);
    assert.equal(
      clientDetail.data.history.some(
        (h: any) => h.action === 'INTERNAL_NOTE_UPDATE'
      ),
      false
    );
    assert.equal(
      JSON.stringify(clientDetail.data).includes('ULTRA_CONFIDENTIEL'),
      false
    );
  });

  it('9. Renommage, déplacement, archivage, restauration & recherche multicritère paginée', async () => {
    const ren = await apiCall(`/api/admin/documents/${adminDocId}/rename`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { title: 'Quittance TVA Octobre 2026 — Certifiée' },
    });
    assert.equal(ren.status, 200);
    assert.equal(
      ren.data.document.title,
      'Quittance TVA Octobre 2026 — Certifiée'
    );

    const mov = await apiCall(`/api/admin/documents/${adminDocId}/move`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { category: 'Documents fiscaux' },
    });
    assert.equal(mov.status, 200);
    assert.equal(mov.data.document.category, 'Documents fiscaux');

    // Archive & verify exclusion from ACTIVE filter and Client list
    const arch = await apiCall(`/api/admin/documents/${adminDocId}/archive`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { archived: true },
    });
    assert.equal(arch.status, 200);
    assert.equal(arch.data.document.isArchived, true);

    const clientActive = await apiCall('/api/client/documents', {
      cookie: company1Cookie,
    });
    assert.equal(
      clientActive.data.items.some((d: any) => d.id === adminDocId),
      false
    );

    // Restore
    const restore = await apiCall(`/api/admin/documents/${adminDocId}/archive`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { archived: false },
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.data.document.isArchived, false);

    // Multicriteria search by tag + year + status + pagination
    const searchRes = await apiCall(
      `/api/admin/documents?companyId=${company1Id}&year=2026&tag=Simpl-TVA&status=Valid%C3%A9&page=1&pageSize=5`,
      { cookie: adminCookie }
    );
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.items.some((d: any) => d.id === adminDocId));
    assert.equal(searchRes.data.pageSize, 5);
  });

  it('10. Détection automatique des demandes en retard / échéance proche & notifications idempotentes', async () => {
    const addCasablancaDaysIso = (base: Date, days: number): string =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Casablanca',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(base.getTime() + days * 24 * 60 * 60 * 1000));

    const now = new Date();
    const dueDateIso = addCasablancaDaysIso(now, 5);
    const soonDateIso = addCasablancaDaysIso(now, 3);
    const overdueDateIso = addCasablancaDaysIso(now, 8);

    const reqDueSoon = await apiCall('/api/admin/document-requests', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company2Id,
        title: 'État CNSS Mensuel',
        category: 'Documents CNSS',
        dueDate: dueDateIso,
      },
    });
    assert.equal(reqDueSoon.status, 201);
    assert.equal(reqDueSoon.data.request.status, 'En attente');
    request2Id = reqDueSoon.data.request.id;

    // Run sync 2 days before dueDate (due soon <= 3 days)
    const syncSoon = syncOverdueDocumentRequests(
      new Date(`${soonDateIso}T10:00:00Z`)
    );
    assert.ok(syncSoon.createdAlerts >= 1);

    // Run sync 3 days after dueDate (past due -> En retard)
    const syncOverdue = syncOverdueDocumentRequests(
      new Date(`${overdueDateIso}T10:00:00Z`)
    );
    assert.ok(syncOverdue.markedOverdue >= 1);

    // Idempotent second run on same day creates 0 duplicates
    const syncRepeat = syncOverdueDocumentRequests(
      new Date(`${overdueDateIso}T15:00:00Z`)
    );
    assert.equal(syncRepeat.createdAlerts, 0);

    const dbReq = getDb()
      .prepare('SELECT status FROM document_requests WHERE id = ?')
      .get(request2Id) as { status: string };
    assert.equal(dbReq.status, 'En retard');

    // Accepted request1Id must stay Accepté
    const dbReq1 = getDb()
      .prepare('SELECT status FROM document_requests WHERE id = ?')
      .get(request1Id) as { status: string };
    assert.equal(dbReq1.status, 'Accepté');

    // Cancel request2
    const cancelRes = await apiCall(
      `/api/admin/document-requests/${request2Id}/cancel`,
      { method: 'POST', cookie: adminCookie }
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.request.status, 'Annulé');
  });

  it('11. Règles de suppression client & isolation stricte multi-entreprises / RBAC', async () => {
    // Client cannot delete a Validé document
    const delValidated = await apiCall(`/api/client/documents/${clientDoc1Id}`, {
      method: 'DELETE',
      cookie: company1Cookie,
    });
    assert.equal(delValidated.status, 403);

    // Client cannot delete an ADMIN-uploaded document
    const delCabinet = await apiCall(`/api/client/documents/${adminDocId}`, {
      method: 'DELETE',
      cookie: company1Cookie,
    });
    assert.equal(delCabinet.status, 403);

    // Client CAN delete own 'Document à corriger' or 'Envoyé' client document
    const delDraft = await apiCall(`/api/client/documents/${clientDoc2Id}`, {
      method: 'DELETE',
      cookie: company1Cookie,
    });
    assert.equal(delDraft.status, 200);

    // Company 2 CANNOT access Company 1's document, download, history, or submit against Company 1's request
    const c2Doc = await apiCall(`/api/client/documents/${clientDoc1Id}`, {
      cookie: company2Cookie,
    });
    assert.equal(c2Doc.status, 403);

    const c2Dl = await apiCall(
      `/api/client/documents/${clientDoc1Id}/download`,
      { cookie: company2Cookie }
    );
    assert.equal(c2Dl.status, 403);

    const c2Hist = await apiCall(
      `/api/client/documents/${clientDoc1Id}/history`,
      { cookie: company2Cookie }
    );
    assert.equal(c2Hist.status, 403);

    const hijackForm = new FormData();
    hijackForm.append('category', 'Relevés bancaires');
    hijackForm.append('requestId', String(request1Id));
    hijackForm.append(
      'files',
      toBlob(makePdfBuffer('HIJACK'), 'application/pdf'),
      'hijack.pdf'
    );
    const hijackRes = await apiCall('/api/client/documents/submit', {
      method: 'POST',
      cookie: company2Cookie,
      formData: hijackForm,
    });
    assert.equal(hijackRes.status, 403);

    // Client blocked from Admin GED routes
    const clientToAdmin = await apiCall('/api/admin/ged/dashboard', {
      cookie: company1Cookie,
    });
    assert.equal(clientToAdmin.status, 403);
  });

  it('12. Tableau de suivi GED Admin, notifications client (lecture unitaire & groupée), suppression physique & journal audit', async () => {
    const dashRes = await apiCall('/api/admin/ged/dashboard', {
      cookie: adminCookie,
    });
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.data.kpis.totalDocuments >= 3);
    assert.ok(dashRes.data.kpis.validatedCount >= 1);
    assert.ok(Array.isArray(dashRes.data.companySummaries));
    const c1Summary = dashRes.data.companySummaries.find(
      (c: any) => c.companyId === company1Id
    );
    assert.ok(c1Summary);
    assert.ok(c1Summary.totalDocuments >= 3);
    assert.ok(c1Summary.byCategory.length >= 1);
    assert.ok(c1Summary.byYear.length >= 1);

    // Client notifications mark read & mark all read
    const cNotifs = await apiCall('/api/client/notifications', {
      cookie: company1Cookie,
    });
    assert.equal(cNotifs.status, 200);
    assert.ok(cNotifs.data.unreadCount >= 1);
    const firstId = cNotifs.data.items[0].id;

    const markOne = await apiCall(`/api/client/notifications/${firstId}/read`, {
      method: 'PATCH',
      cookie: company1Cookie,
      body: { isRead: true },
    });
    assert.equal(markOne.status, 200);

    const markAll = await apiCall('/api/client/notifications/read-all', {
      method: 'POST',
      cookie: company1Cookie,
    });
    assert.equal(markAll.status, 200);
    assert.equal(markAll.data.unreadCount, 0);

    // Admin permanent delete removes physical file from disk
    const storedRow = getDb()
      .prepare('SELECT stored_filename FROM documents WHERE id = ?')
      .get(adminDocId) as { stored_filename: string };
    const storedPath = resolveSafeDocumentPath(storedRow.stored_filename);
    assert.equal(fs.existsSync(storedPath), true);

    const delAdmin = await apiCall(`/api/admin/documents/${adminDocId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(delAdmin.status, 200);
    assert.equal(fs.existsSync(storedPath), false);

    // Verify audit logs captured Phase 8 actions
    const auditActions = (
      getDb()
        .prepare('SELECT DISTINCT action FROM audit_logs')
        .all() as Array<{ action: string }>
    ).map((r) => r.action);
    for (const expected of [
      'GED_CATEGORY_CREATE',
      'DOCUMENT_FOLDER_INIT',
      'DOCUMENT_UPLOAD',
      'CLIENT_DOCUMENT_SUBMIT',
      'DOCUMENT_SUBMISSION_REVIEW',
      'DOCUMENT_REQUEST_CREATE',
      'DOCUMENT_ARCHIVE',
      'DOCUMENT_RESTORE',
      'DOCUMENT_RENAME',
      'DOCUMENT_MOVE',
      'DOCUMENT_DELETE',
    ]) {
      assert.ok(
        auditActions.includes(expected),
        `Audit log manquant : ${expected}`
      );
    }
  });
});
