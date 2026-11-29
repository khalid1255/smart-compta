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
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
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

describe('SMART COMPTA — Phase 4: Catalogue de Prestations, Devis & Génération PDF', () => {
  let adminCookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company1Code = '';
  let company2Code = '';
  let company1Cookie = '';
  let company2Cookie = '';

  let customCategoryId = 0;
  let customServiceId = 0;
  let quotation1Id = 0;
  let quotation1Ref = '';
  let quotation2Id = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p4-'));
    const dbPath = path.join(tempDir, 'test-p4.sqlite');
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
        email: 'expert@smartcompta.ma',
        fullName: 'Cabinet Smart Compta',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'MAGHREB LOGISTIQUE SARL',
        legalForm: 'SARL',
        ifNumber: '44556677',
        iceNumber: '004455667000011',
        rcNumber: 'RC-10203',
        address: '20 Rue Mohammed V',
        city: 'Casablanca',
        mainActivity: 'Transport et logistique',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;
    company1Code = c1.data.generatedAccessCode;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'TANGER TEXTILE SA',
        legalForm: 'SA',
        ifNumber: '88776655',
        iceNumber: '008877665000022',
        city: 'Tanger',
        mainActivity: 'Industrie textile',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;
    company2Code = c2.data.generatedAccessCode;

    const l1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '44556677', accessCode: company1Code },
    });
    assert.equal(l1.status, 200);
    company1Cookie = l1.cookie;

    const l2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '88776655', accessCode: company2Code },
    });
    assert.equal(l2.status, 200);
    company2Cookie = l2.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 004 appliquée : 8 catégories et catalogue initial sans prix imposés', async () => {
    const db = getDb();
    const versions = (
      db
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
        .all() as Array<{ version: number }>
    ).map((r) => r.version);
    assert.ok(
      versions.includes(1) &&
        versions.includes(2) &&
        versions.includes(3) &&
        versions.includes(4)
    );

    const catRes = await apiCall('/api/admin/catalog/categories', {
      cookie: adminCookie,
    });
    assert.equal(catRes.status, 200);
    assert.equal(catRes.data.categories.length, 8);
    const catNames = catRes.data.categories.map((c: any) => c.name);
    for (const expected of [
      'COMPTABILITÉ',
      'FISCALITÉ',
      'CRÉATION DE SOCIÉTÉS',
      'JURIDIQUE',
      'ADMINISTRATIF',
      'SOCIAL & PAIE',
      'CONSEIL & ACCOMPAGNEMENT',
      'AUTRES SERVICES',
    ]) {
      assert.ok(catNames.includes(expected));
    }

    const svcRes = await apiCall('/api/admin/catalog/services?pageSize=200', {
      cookie: adminCookie,
    });
    assert.equal(svcRes.status, 200);
    assert.ok(svcRes.data.items.length >= 50);
    // Verify no invented prices exist on seeded services
    for (const item of svcRes.data.items) {
      assert.equal(item.defaultPrice, null);
    }
  });

  it('2. Gestion des catégories et des prestations (création, modification, archivage, suppression)', async () => {
    // Create category
    const catCreate = await apiCall('/api/admin/catalog/categories', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'AUDIT INTERNE',
        description: 'Missions de contrôle et audit',
      },
    });
    assert.equal(catCreate.status, 201);
    customCategoryId = catCreate.data.category.id;

    // Edit category
    const catEdit = await apiCall(
      `/api/admin/catalog/categories/${customCategoryId}`,
      {
        method: 'PUT',
        cookie: adminCookie,
        body: {
          name: 'AUDIT & COMMISSARIAT',
          description: 'Audit légal et contractuel',
          isActive: true,
        },
      }
    );
    assert.equal(catEdit.status, 200);
    assert.equal(catEdit.data.category.name, 'AUDIT & COMMISSARIAT');

    // Create service with Admin-chosen price
    const svcCreate = await apiCall('/api/admin/catalog/services', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryId: customCategoryId,
        name: 'Audit des procédures fiscales',
        description: 'Revue complète TVA/IS sur 12 mois',
        pricingMode: 'FIXED',
        defaultPrice: 4500.5,
        unitLabel: 'Mission',
        isActive: true,
      },
    });
    assert.equal(svcCreate.status, 201);
    customServiceId = svcCreate.data.service.id;
    assert.equal(svcCreate.data.service.defaultPrice, 4500.5);

    // Reject negative service price
    const badPriceSvc = await apiCall('/api/admin/catalog/services', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryId: customCategoryId,
        name: 'Service prix négatif',
        pricingMode: 'FIXED',
        defaultPrice: -100,
      },
    });
    assert.equal(badPriceSvc.status, 400);

    // Cannot delete non-empty category (409)
    const blockedCatDelete = await apiCall(
      `/api/admin/catalog/categories/${customCategoryId}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    assert.equal(blockedCatDelete.status, 409);

    // Create, archive, restore, and delete a separate temporary service
    const tempSvc = await apiCall('/api/admin/catalog/services', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        categoryId: customCategoryId,
        name: 'Prestation temporaire',
        pricingMode: 'ON_REQUEST',
        defaultPrice: null,
      },
    });
    assert.equal(tempSvc.status, 201);
    const tempId = tempSvc.data.service.id;

    const archRes = await apiCall(
      `/api/admin/catalog/services/${tempId}/archive`,
      { method: 'POST', cookie: adminCookie, body: {} }
    );
    assert.equal(archRes.status, 200);
    assert.equal(archRes.data.service.isArchived, true);
    assert.equal(archRes.data.service.isActive, false);

    const restRes = await apiCall(
      `/api/admin/catalog/services/${tempId}/restore`,
      { method: 'POST', cookie: adminCookie, body: {} }
    );
    assert.equal(restRes.status, 200);
    assert.equal(restRes.data.service.isArchived, false);

    const delSvc = await apiCall(`/api/admin/catalog/services/${tempId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(delSvc.status, 200);
  });

  it('3. Création de devis multi-lignes, remises, TVA multi-taux, calculs serveur exacts & rejet des montants invalides', async () => {
    // Reject negative unit price on quotation
    const invalidQuote = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        items: [
          {
            label: 'Ligne invalide',
            quantity: 1,
            unitPrice: -50,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(invalidQuote.status, 400);

    // Create multi-line quotation (attempting forged client totals to verify server ignores them)
    // Line 1: 2 x 1500.00 = 3000.00, line discount 10% -> 2700.00 net HT (TVA 20%)
    // Line 2: 1 x 1000.00 = 1000.00, no line discount -> 1000.00 net HT (Exonéré 0%)
    // After line discounts = 3700.00. Global discount 10% = 370.00 -> Line 1 base = 2430.00 (TVA 20% = 486.00), Line 2 base = 900.00 (TVA 0%)
    // Additional fees = 200.00 HT (TVA 10% = 20.00)
    // Expected:
    //   subtotalHt = 3000 + 1000 + 200 = 4200.00
    //   discountAmount = 300 + 370 = 670.00
    //   taxableBase = 4200 - 670 = 3530.00
    //   tvaAmount = 486.00 + 20.00 = 506.00
    //   totalTtc = 3530.00 + 506.00 = 4036.00
    const createQ = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        issueDate: '2026-04-15',
        validUntil: '2026-05-15',
        status: 'Brouillon',
        discountPercent: 10,
        additionalFees: 200,
        additionalFeesLabel: 'Timbres et droits enregistrement',
        additionalFeesTvaRate: 10,
        additionalFeesIsTvaExempt: false,
        notes: 'Devis audit et accompagnement juridique',
        // Forged fields that server must ignore
        subtotalHt: 1,
        totalTtc: 1,
        items: [
          {
            serviceId: customServiceId,
            label: 'Audit des procédures fiscales',
            quantity: 2,
            unitLabel: 'Mission',
            unitPrice: 1500,
            discountPercent: 10,
            tvaRate: 20,
            isTvaExempt: false,
          },
          {
            label: 'Débours administratifs exonérés',
            quantity: 1,
            unitLabel: 'Forfait',
            unitPrice: 1000,
            discountPercent: 0,
            tvaRate: 20,
            isTvaExempt: true,
          },
        ],
      },
    });

    assert.equal(createQ.status, 201);
    const q = createQ.data.quotation;
    quotation1Id = q.id;
    quotation1Ref = q.reference;
    assert.equal(q.reference, 'DEV-2026-0001');
    assert.equal(q.subtotalHt, 4200);
    assert.equal(q.discountAmount, 670);
    assert.equal(q.taxableBase, 3530);
    assert.equal(q.tvaAmount, 506);
    assert.equal(q.totalTtc, 4036);
    assert.equal(q.items.length, 2);
  });

  it('4. Numérotation séquentielle unique sous requêtes concurrentes et support multi-années', async () => {
    const concurrentRequests = Array.from({ length: 4 }, (_, idx) =>
      apiCall('/api/admin/quotations', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company2Id,
          issueDate: '2026-04-20',
          items: [
            {
              label: `Prestation concurrente ${idx + 1}`,
              quantity: 1,
              unitPrice: 500,
              tvaRate: 20,
            },
          ],
        },
      })
    );

    const results = await Promise.all(concurrentRequests);
    for (const r of results) {
      assert.equal(r.status, 201);
    }

    const refs = results.map((r) => r.data.quotation.reference);
    assert.equal(new Set(refs).size, 4);
    assert.ok(refs.includes('DEV-2026-0002'));
    assert.ok(refs.includes('DEV-2026-0005'));
    quotation2Id = results[0].data.quotation.id;

    // Future year numbering starts at 0001 for 2027
    const nextYearRes = await apiCall('/api/admin/quotations', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyId: company2Id,
        issueDate: '2027-01-05',
        items: [
          {
            label: 'Mission 2027',
            quantity: 1,
            unitPrice: 1200,
            tvaRate: 20,
          },
        ],
      },
    });
    assert.equal(nextYearRes.status, 201);
    assert.equal(nextYearRes.data.quotation.reference, 'DEV-2027-0001');
  });

  it('5. Modification de brouillon, changement de statut, duplication et génération PDF binaire', async () => {
    // Edit draft quotation 1
    const editRes = await apiCall(`/api/admin/quotations/${quotation1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        issueDate: '2026-11-29',
        validUntil: '2027-06-01',
        discountPercent: 0,
        additionalFees: 0,
        items: [
          {
            serviceId: customServiceId,
            label: 'Audit des procédures fiscales',
            quantity: 1,
            unitPrice: 4500.5,
            discountPercent: 0,
            tvaRate: 20,
            isTvaExempt: false,
          },
        ],
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.quotation.subtotalHt, 4500.5);
    assert.equal(editRes.data.quotation.tvaAmount, 900.1);
    assert.equal(editRes.data.quotation.totalTtc, 5400.6);

    // Transition status to Envoyé -> editing must now be blocked (409)
    const statusRes = await apiCall(
      `/api/admin/quotations/${quotation1Id}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'Envoyé' },
      }
    );
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.quotation.status, 'Envoyé');

    const blockedEdit = await apiCall(`/api/admin/quotations/${quotation1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        companyId: company1Id,
        issueDate: '2026-04-15',
        items: [{ label: 'Modif interdite', quantity: 1, unitPrice: 100 }],
      },
    });
    assert.equal(blockedEdit.status, 409);

    // Duplicate quotation 1 -> creates new Brouillon
    const dupRes = await apiCall(
      `/api/admin/quotations/${quotation1Id}/duplicate`,
      { method: 'POST', cookie: adminCookie, body: {} }
    );
    assert.equal(dupRes.status, 201);
    assert.notEqual(dupRes.data.quotation.id, quotation1Id);
    assert.notEqual(dupRes.data.quotation.reference, quotation1Ref);
    assert.equal(dupRes.data.quotation.status, 'Brouillon');
    assert.equal(dupRes.data.quotation.totalTtc, 5400.6);

    // Delete duplicated draft works; deleting sent quotation1 is blocked (409)
    const blockedDel = await apiCall(`/api/admin/quotations/${quotation1Id}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(blockedDel.status, 409);

    const delDup = await apiCall(
      `/api/admin/quotations/${dupRes.data.quotation.id}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    assert.equal(delDup.status, 200);

    // Admin PDF generation
    const pdfRes = await apiCall(`/api/admin/quotations/${quotation1Id}/pdf`, {
      cookie: adminCookie,
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.ok(pdfRes.buffer.subarray(0, 5).toString('ascii') === '%PDF-');
    assert.ok(pdfRes.buffer.length > 1500);
  });

  it('6. Préservation historique des prix et des coordonnées client lors des modifications ultérieures', async () => {
    // Modify service price and name in catalog + update company1 name
    const svcUpdate = await apiCall(
      `/api/admin/catalog/services/${customServiceId}`,
      {
        method: 'PUT',
        cookie: adminCookie,
        body: {
          categoryId: customCategoryId,
          name: 'Audit fiscal RENOMMÉ',
          pricingMode: 'FIXED',
          defaultPrice: 9999,
          unitLabel: 'Mission',
          isActive: true,
        },
      }
    );
    assert.equal(svcUpdate.status, 200);

    const compUpdate = await apiCall(`/api/admin/clients/${company1Id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        companyName: 'MAGHREB LOGISTIQUE NOUVEAU NOM SARL',
        legalForm: 'SARL',
        ifNumber: '44556677',
      },
    });
    assert.equal(compUpdate.status, 200);

    // Existing quotation1 MUST preserve original price (4500.50), label, and client snapshot
    const qCheck = await apiCall(`/api/admin/quotations/${quotation1Id}`, {
      cookie: adminCookie,
    });
    assert.equal(qCheck.status, 200);
    assert.equal(qCheck.data.quotation.totalTtc, 5400.6);
    assert.equal(
      qCheck.data.quotation.items[0].label,
      'Audit des procédures fiscales'
    );
    assert.equal(qCheck.data.quotation.items[0].unitPrice, 4500.5);
    assert.equal(
      qCheck.data.quotation.clientSnapshot.companyName,
      'MAGHREB LOGISTIQUE SARL'
    );

    // Cannot hard-delete customServiceId because it is referenced in quotation1 (409)
    const blockedSvcDel = await apiCall(
      `/api/admin/catalog/services/${customServiceId}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    assert.equal(blockedSvcDel.status, 409);
  });

  it('7. Portail Client : lecture seule, téléchargement PDF et isolation stricte inter-entreprises', async () => {
    // Company 1 sees only its quotation(s)
    const c1List = await apiCall('/api/client/quotations', {
      cookie: company1Cookie,
    });
    assert.equal(c1List.status, 200);
    assert.equal(c1List.data.items.length, 1);
    assert.equal(c1List.data.items[0].id, quotation1Id);

    // Company 1 reads own quotation detail & downloads own PDF
    const c1Detail = await apiCall(`/api/client/quotations/${quotation1Id}`, {
      cookie: company1Cookie,
    });
    assert.equal(c1Detail.status, 200);
    assert.equal(c1Detail.data.quotation.reference, quotation1Ref);

    const c1Pdf = await apiCall(`/api/client/quotations/${quotation1Id}/pdf`, {
      cookie: company1Cookie,
    });
    assert.equal(c1Pdf.status, 200);
    assert.equal(c1Pdf.headers.get('content-type'), 'application/pdf');
    assert.ok(c1Pdf.buffer.subarray(0, 5).toString('ascii') === '%PDF-');

    // Company 2 CANNOT view Company 1's quotation or PDF (403)
    const crossDetail = await apiCall(`/api/client/quotations/${quotation1Id}`, {
      cookie: company2Cookie,
    });
    assert.equal(crossDetail.status, 403);

    const crossPdf = await apiCall(`/api/client/quotations/${quotation1Id}/pdf`, {
      cookie: company2Cookie,
    });
    assert.equal(crossPdf.status, 403);

    // Unauthenticated PDF blocked (401)
    const anonPdf = await apiCall(`/api/client/quotations/${quotation1Id}/pdf`);
    assert.equal(anonPdf.status, 401);

    // Client CANNOT access or mutate admin catalog, settings, or quotation routes (403)
    const blockedMutations: Array<{ method: string; path: string; body?: unknown }> =
      [
        { method: 'GET', path: '/api/admin/catalog/services' },
        {
          method: 'POST',
          path: '/api/admin/catalog/services',
          body: {
            categoryId: customCategoryId,
            name: 'Hack',
            pricingMode: 'FIXED',
            defaultPrice: 1,
          },
        },
        { method: 'GET', path: '/api/admin/quotations' },
        {
          method: 'POST',
          path: '/api/admin/quotations',
          body: {
            companyId: company1Id,
            items: [{ label: 'Hack', quantity: 1, unitPrice: 1 }],
          },
        },
        {
          method: 'PATCH',
          path: `/api/admin/quotations/${quotation1Id}/status`,
          body: { status: 'Accepté' },
        },
        {
          method: 'DELETE',
          path: `/api/admin/quotations/${quotation2Id}`,
        },
        {
          method: 'PUT',
          path: '/api/admin/settings/business',
          body: {
            cabinetName: 'Hack',
            defaultTvaRate: 0,
            quotationPrefix: 'HACK',
            quotationValidityDays: 10,
          },
        },
      ];

    for (const reqSpec of blockedMutations) {
      const r = await apiCall(reqSpec.path, {
        method: reqSpec.method,
        body: reqSpec.body,
        cookie: company1Cookie,
      });
      assert.equal(
        r.status,
        403,
        `Client must receive 403 on ${reqSpec.method} ${reqSpec.path}`
      );
    }
  });
});
