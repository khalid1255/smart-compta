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

function makePdfBuffer(text = 'SMART COMPTA PDF TEST'): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${text}\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`, 'utf8');
}

function makePngBuffer(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
}

describe('SMART COMPTA — Phase 3: Documents Sécurisés & Échéances Fiscales', () => {
  let adminCookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company1Code = '';
  let company2Code = '';
  let company1Cookie = '';
  let company2Cookie = '';

  let doc1Id = 0;
  let doc2Id = 0;
  let globalDeadlineId = 0;
  let company1DeadlineId = 0;
  let company2DeadlineId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p3-'));
    const dbPath = path.join(tempDir, 'test-p3.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;
    process.env.MAX_UPLOAD_SIZE_BYTES = String(50 * 1024); // 50 Ko for size limit testing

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
        fullName: 'Expert Comptable Test',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'ATLAS DISTRIBUTION SARL',
        legalForm: 'SARL',
        ifNumber: '12345678',
        iceNumber: '001234567000089',
        city: 'Casablanca',
        mainActivity: 'Distribution',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;
    company1Code = c1.data.generatedAccessCode;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'MARRAKECH SOLAIRE SAS',
        legalForm: 'SAS',
        ifNumber: '87654321',
        iceNumber: '009876543000012',
        city: 'Marrakech',
        mainActivity: 'Énergie solaire',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;
    company2Code = c2.data.generatedAccessCode;

    const l1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '12345678', accessCode: company1Code },
    });
    assert.equal(l1.status, 200);
    company1Cookie = l1.cookie;

    const l2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '87654321', accessCode: company2Code },
    });
    assert.equal(l2.status, 200);
    company2Cookie = l2.cookie;
  });

  after(async () => {
    delete process.env.MAX_UPLOAD_SIZE_BYTES;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 003 appliquée et catégories par défaut créées', async () => {
    const db = getDb();
    const migrations = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number }>;
    const versions = migrations.map((m) => m.version);
    assert.ok(versions.includes(1) && versions.includes(2) && versions.includes(3));

    const catRes = await apiCall('/api/admin/documents/categories', {
      cookie: adminCookie,
    });
    assert.equal(catRes.status, 200);
    const names = catRes.data.categories.map((c: any) => c.name);
    assert.ok(names.includes('Déclarations TVA'));
    assert.ok(names.includes('Bilans'));
    assert.ok(names.includes('Documents CNSS'));
    assert.equal(catRes.data.categories.length, 11);
  });

  it('2. Téléversement Admin sécurisé (PDF & PNG), stockage UUID hors public et création de catégorie personnalisée', async () => {
    const newCatRes = await apiCall('/api/admin/documents/categories', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'Douane & Import' },
    });
    assert.equal(newCatRes.status, 201);
    assert.equal(newCatRes.data.category.name, 'Douane & Import');

    // Upload valid PDF for company 1
    const form1 = new FormData();
    form1.append('companyId', String(company1Id));
    form1.append('title', 'Déclaration TVA Q1 2026');
    form1.append('category', 'Déclarations TVA');
    form1.append('description', 'TVA trimestrielle validée');
    form1.append(
      'file',
      new Blob([new Uint8Array(makePdfBuffer())], { type: 'application/pdf' }),
      '../../etc/passwd/../tva-q1.pdf'
    );

    const upload1 = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: form1,
    });
    assert.equal(upload1.status, 201);
    doc1Id = upload1.data.document.id;
    assert.equal(upload1.data.document.companyId, company1Id);
    assert.equal(upload1.data.document.originalFilename, 'tva-q1.pdf');
    assert.equal(upload1.data.document.storedFilename, undefined);
    assert.equal(upload1.data.document.stored_filename, undefined);

    // Upload valid PNG for company 2
    const form2 = new FormData();
    form2.append('companyId', String(company2Id));
    form2.append('title', 'Attestation Fiscale 2026');
    form2.append('category', 'Attestations');
    form2.append(
      'file',
      new Blob([new Uint8Array(makePngBuffer())], { type: 'image/png' }),
      'attestation.png'
    );

    const upload2 = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: form2,
    });
    assert.equal(upload2.status, 201);
    doc2Id = upload2.data.document.id;

    // Verify physical storage is inside tempDir/documents with UUID filename
    const db = getDb();
    const row = db
      .prepare('SELECT stored_filename FROM documents WHERE id = ?')
      .get(doc1Id) as { stored_filename: string };
    assert.ok(/^[0-9a-f-]{36}\.pdf$/.test(row.stored_filename));
    assert.ok(fs.existsSync(path.join(tempDir, 'documents', row.stored_filename)));
  });

  it('3. Rejet des extensions invalides, contenu falsifié (magic bytes) et fichiers dépassant la limite', async () => {
    // 3a. Disallowed extension (.txt)
    const badExtForm = new FormData();
    badExtForm.append('companyId', String(company1Id));
    badExtForm.append('title', 'Script interdit');
    badExtForm.append('category', 'Autres');
    badExtForm.append(
      'file',
      new Blob([Buffer.from('hello world')], { type: 'text/plain' }),
      'notes.txt'
    );
    const badExtRes = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: badExtForm,
    });
    assert.equal(badExtRes.status, 400);

    // 3b. Spoofed PDF (HTML payload claiming .pdf + application/pdf)
    const spoofForm = new FormData();
    spoofForm.append('companyId', String(company1Id));
    spoofForm.append('title', 'Faux PDF');
    spoofForm.append('category', 'Autres');
    spoofForm.append(
      'file',
      new Blob([Buffer.from('<html><script>alert(1)</script></html>')], {
        type: 'application/pdf',
      }),
      'malicious.pdf'
    );
    const spoofRes = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: spoofForm,
    });
    assert.equal(spoofRes.status, 400);

    // 3c. Oversized file (> 50 Ko configured in test env)
    const bigPdf = Buffer.concat([
      makePdfBuffer(),
      Buffer.alloc(60 * 1024, 0x20),
    ]);
    const bigForm = new FormData();
    bigForm.append('companyId', String(company1Id));
    bigForm.append('title', 'Trop volumineux');
    bigForm.append('category', 'Autres');
    bigForm.append(
      'file',
      new Blob([new Uint8Array(bigPdf)], { type: 'application/pdf' }),
      'huge.pdf'
    );
    const bigRes = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: bigForm,
    });
    assert.equal(bigRes.status, 400);
  });

  it('4. Recherche, filtrage et modification de métadonnées côté Admin', async () => {
    const searchRes = await apiCall('/api/admin/documents?search=ATLAS', {
      cookie: adminCookie,
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.items.length, 1);
    assert.equal(searchRes.data.items[0].id, doc1Id);

    const filterCat = await apiCall(
      `/api/admin/documents?companyId=${company2Id}&category=${encodeURIComponent('Attestations')}`,
      { cookie: adminCookie }
    );
    assert.equal(filterCat.status, 200);
    assert.equal(filterCat.data.items.length, 1);
    assert.equal(filterCat.data.items[0].id, doc2Id);

    const editRes = await apiCall(`/api/admin/documents/${doc1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        title: 'Déclaration TVA Q1 2026 (Rectifiée)',
        category: 'Douane & Import',
        description: 'Version mise à jour',
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(
      editRes.data.document.title,
      'Déclaration TVA Q1 2026 (Rectifiée)'
    );
    assert.equal(editRes.data.document.category, 'Douane & Import');
  });

  it('5. Isolation stricte des documents côté Client, téléchargements authentifiés et blocage des mutations Client', async () => {
    // Unauthenticated download blocked (401)
    const anonDownload = await apiCall(`/api/client/documents/${doc1Id}/download`);
    assert.equal(anonDownload.status, 401);
    const anonAdminDownload = await apiCall(`/api/admin/documents/${doc1Id}/download`);
    assert.equal(anonAdminDownload.status, 401);

    // Client 1 lists only its own documents
    const c1Docs = await apiCall('/api/client/documents', {
      cookie: company1Cookie,
    });
    assert.equal(c1Docs.status, 200);
    assert.equal(c1Docs.data.items.length, 1);
    assert.equal(c1Docs.data.items[0].id, doc1Id);

    // Client 1 downloads & previews its own document
    const c1Download = await apiCall(
      `/api/client/documents/${doc1Id}/download?inline=1`,
      { cookie: company1Cookie }
    );
    assert.equal(c1Download.status, 200);
    assert.equal(
      c1Download.headers.get('content-type'),
      'application/pdf'
    );
    assert.ok(c1Download.buffer.toString('utf8').startsWith('%PDF-'));

    // Client 1 CANNOT download Client 2's document (403)
    const crossDownload = await apiCall(
      `/api/client/documents/${doc2Id}/download`,
      { cookie: company1Cookie }
    );
    assert.equal(crossDownload.status, 403);

    // Client 1 CANNOT upload, edit, delete or view admin documents
    const cUploadForm = new FormData();
    cUploadForm.append('companyId', String(company1Id));
    cUploadForm.append('title', 'Hack');
    cUploadForm.append('category', 'Autres');
    cUploadForm.append(
      'file',
      new Blob([new Uint8Array(makePdfBuffer())], { type: 'application/pdf' }),
      'hack.pdf'
    );
    const cUpload = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: company1Cookie,
      formData: cUploadForm,
    });
    assert.equal(cUpload.status, 403);

    const cEdit = await apiCall(`/api/admin/documents/${doc1Id}`, {
      method: 'PUT',
      cookie: company1Cookie,
      body: {
        companyId: company1Id,
        title: 'Hack',
        category: 'Autres',
      },
    });
    assert.equal(cEdit.status, 403);

    const cDelete = await apiCall(`/api/admin/documents/${doc1Id}`, {
      method: 'DELETE',
      cookie: company1Cookie,
    });
    assert.equal(cDelete.status, 403);
  });

  it('6. Suppression Admin d’un document supprime la ligne DB et le fichier physique', async () => {
    const db = getDb();
    const rowBefore = db
      .prepare('SELECT stored_filename FROM documents WHERE id = ?')
      .get(doc2Id) as { stored_filename: string };
    const storedPath = path.join(tempDir, 'documents', rowBefore.stored_filename);
    assert.ok(fs.existsSync(storedPath));

    const delRes = await apiCall(`/api/admin/documents/${doc2Id}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(storedPath), false);

    const rowAfter = db
      .prepare('SELECT id FROM documents WHERE id = ?')
      .get(doc2Id);
    assert.equal(rowAfter, undefined);
  });

  it('7. Échéances fiscales Admin (globales & par entreprise), détection automatique du retard et préservation des statuts soldés', async () => {
    // Create global future deadline
    const createGlobal = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Acompte IS T4 2026',
        taxCategory: 'IS',
        description: '4ème acompte provisionnel',
        dueDate: '2026-12-20',
        status: 'À venir',
        isGlobal: true,
      },
    });
    assert.equal(createGlobal.status, 201);
    globalDeadlineId = createGlobal.data.deadline.id;

    // Create past deadline for Company 1 with status 'À venir' -> auto-becomes 'En retard'
    const createPastPending = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'TVA Mensuelle Octobre (En retard)',
        taxCategory: 'TVA',
        dueDate: '2020-01-20',
        status: 'À venir',
        isGlobal: false,
        companyId: company1Id,
      },
    });
    assert.equal(createPastPending.status, 201);
    company1DeadlineId = createPastPending.data.deadline.id;
    assert.equal(createPastPending.data.deadline.status, 'En retard');

    // Create past deadline for Company 2 with status 'Payée' -> NEVER becomes 'En retard'
    const createPastPaid = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Déclaration CNSS Réglée (Société 2)',
        taxCategory: 'CNSS',
        dueDate: '2020-01-10',
        status: 'Payée',
        isGlobal: false,
        companyId: company2Id,
      },
    });
    assert.equal(createPastPaid.status, 201);
    company2DeadlineId = createPastPaid.data.deadline.id;
    assert.equal(createPastPaid.data.deadline.status, 'Payée');

    // Also test DB-level past 'En cours' row auto-transitions on listAdminDeadlines
    const db = getDb();
    const rawInsert = db
      .prepare(
        `INSERT INTO tax_deadlines (company_id, is_global, title, tax_category, due_date, status, source_type)
         VALUES (?, 0, 'IR Retenu Passé', 'IR', '2021-05-15', 'En cours', 'CUSTOM')`
      )
      .run(company1Id);
    const rawId = Number(rawInsert.lastInsertRowid);

    const listAll = await apiCall('/api/admin/deadlines', {
      cookie: adminCookie,
    });
    assert.equal(listAll.status, 200);
    const rawItem = listAll.data.items.find((d: any) => d.id === rawId);
    const paidItem = listAll.data.items.find(
      (d: any) => d.id === company2DeadlineId
    );
    assert.equal(rawItem.status, 'En retard');
    assert.equal(paidItem.status, 'Payée');

    // Edit & status patch
    const patchRes = await apiCall(
      `/api/admin/deadlines/${company1DeadlineId}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'Déclarée' },
      }
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.deadline.status, 'Déclarée');

    const editRes = await apiCall(`/api/admin/deadlines/${globalDeadlineId}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        title: 'Acompte IS T4 2026 (Modifié)',
        taxCategory: 'IS',
        description: 'Avant le 31 décembre',
        dueDate: '2026-12-31',
        status: 'En cours',
        isGlobal: true,
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.deadline.status, 'En cours');
  });

  it('8. Isolation Client des échéances (globales + propres uniquement) et blocage des modifications Client', async () => {
    const c1Deadlines = await apiCall('/api/client/deadlines', {
      cookie: company1Cookie,
    });
    assert.equal(c1Deadlines.status, 200);
    const ids = c1Deadlines.data.items.map((d: any) => d.id);
    assert.ok(ids.includes(globalDeadlineId));
    assert.ok(ids.includes(company1DeadlineId));
    assert.ok(!ids.includes(company2DeadlineId));

    // Client 1 cannot create, edit, patch or delete deadlines
    const cCreate = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: company1Cookie,
      body: {
        title: 'Hack',
        taxCategory: 'TVA',
        dueDate: '2026-12-20',
        isGlobal: false,
        companyId: company1Id,
      },
    });
    assert.equal(cCreate.status, 403);

    const cPatch = await apiCall(
      `/api/admin/deadlines/${company1DeadlineId}/status`,
      {
        method: 'PATCH',
        cookie: company1Cookie,
        body: { status: 'Payée' },
      }
    );
    assert.equal(cPatch.status, 403);

    const cDelete = await apiCall(
      `/api/admin/deadlines/${company1DeadlineId}`,
      {
        method: 'DELETE',
        cookie: company1Cookie,
      }
    );
    assert.equal(cDelete.status, 403);

    // Admin can delete a deadline
    const adminDel = await apiCall(
      `/api/admin/deadlines/${company2DeadlineId}`,
      {
        method: 'DELETE',
        cookie: adminCookie,
      }
    );
    assert.equal(adminDel.status, 200);
  });
});
