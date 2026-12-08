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
import { createDeadlinesRouter } from '../routes/deadlines.routes.ts';
import { createDocumentsRouter } from '../routes/documents.routes.ts';
import { getRecentAuditLogs } from '../services/audit.service.ts';
import {
  getAdminDeadlineById,
  listAdminDeadlines,
  syncOverdueDeadlines,
} from '../services/deadlines.service.ts';
import {
  listCompanyFolderTree,
  listGedCategories,
} from '../services/documentFolders.service.ts';
import {
  listAdminDocuments,
  resolveSafeDocumentPath,
  validateAndInspectUpload,
} from '../services/documents.service.ts';
import { syncOverdueDocumentRequests } from '../services/documentWorkflow.service.ts';
import {
  listReminderLogs,
  listReminderSettings,
} from '../services/taxReminders.service.ts';
import { listTaxTemplates } from '../services/taxTemplates.service.ts';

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

function makePdfBuffer(label = 'SMART COMPTA STAGE C2'): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% ${label}\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`,
    'utf8'
  );
}

function makePngBuffer(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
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

describe('SMART COMPTA — Étape C2 : Fiscalité, Rappels, Dossiers GED & Workflow Documentaire (SQLite + PostgreSQL 16)', () => {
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-c2-'));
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

  it('1. Exécute le cycle complet C2 (Modèles fiscaux, Échéances, Rappels, Dossiers GED, Documents, Workflow & ponts sync) sur SQLite', async () => {
    const dataDir = path.join(tempDir, 'sqlite-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'c2-sqlite.sqlite');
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
          email: 'admin-c2@smartcompta.ma',
          fullName: 'Expert C2',
          password: 'StageC2Password2026!',
        },
      });
      assert.equal(boot.status, 201);
      const adminCookie = boot.cookie;

      // Create 2 client companies
      const comp1 = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'ATLAS C2 SARL',
          legalForm: 'SARL',
          ifNumber: '88112233',
          iceNumber: '008811223344556',
          city: 'Casablanca',
          email: 'atlas-c2@smartcompta.ma',
        },
      });
      assert.equal(comp1.status, 201);
      const company1Id = comp1.data.company.id;

      const comp2 = await apiCall(baseUrl, '/api/admin/clients', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyName: 'BETA C2 SAS',
          legalForm: 'SAS',
          ifNumber: '88445566',
          iceNumber: '008844556677889',
          city: 'Rabat',
        },
      });
      assert.equal(comp2.status, 201);
      const company2Id = comp2.data.company.id;

      const login1 = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: {
          ifNumber: '88112233',
          accessCode: comp1.data.generatedAccessCode,
        },
      });
      assert.equal(login1.status, 200);
      const client1Cookie = login1.cookie;

      const login2 = await apiCall(baseUrl, '/api/auth/client/login', {
        method: 'POST',
        body: {
          ifNumber: '88445566',
          accessCode: comp2.data.generatedAccessCode,
        },
      });
      assert.equal(login2.status, 200);
      const client2Cookie = login2.cookie;

      // ---- 1A. TAX TEMPLATES ----
      const tplCreate = await apiCall(baseUrl, '/api/admin/deadlines/templates', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          title: 'Déclaration TVA Mensuelle C2',
          taxCategory: 'TVA',
          frequency: 'MONTHLY',
          dueDay: 20,
          startDate: '2026-06-01',
          endDate: '2026-08-31',
          scopeType: 'MULTI_COMPANY',
          targetCompanyIds: [company1Id, company2Id],
          responsiblePerson: 'Mme Salma',
          defaultStatus: 'À traiter',
        },
      });
      assert.equal(tplCreate.status, 201);
      const templateId = tplCreate.data.template.id;
      assert.equal(tplCreate.data.template.targetCompanyIds.length, 2);

      const tplUpdate = await apiCall(
        baseUrl,
        `/api/admin/deadlines/templates/${templateId}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            title: 'Déclaration TVA Mensuelle C2 (MAJ)',
            taxCategory: 'TVA',
            frequency: 'MONTHLY',
            dueDay: 20,
            startDate: '2026-06-01',
            endDate: '2026-08-31',
            scopeType: 'MULTI_COMPANY',
            targetCompanyIds: [company1Id],
            responsiblePerson: 'Mme Salma',
            defaultStatus: 'À traiter',
            isActive: true,
          },
        }
      );
      assert.equal(tplUpdate.status, 200);
      assert.equal(tplUpdate.data.template.targetCompanyIds.length, 1);

      const tplGen1 = await apiCall(
        baseUrl,
        `/api/admin/deadlines/templates/${templateId}/generate`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            horizonEndDate: '2026-08-31',
            referenceDate: '2026-06-01',
          },
        }
      );
      assert.equal(tplGen1.status, 200);
      assert.equal(tplGen1.data.createdCount, 3);
      assert.equal(tplGen1.data.skippedCount, 0);

      // Re-run generation -> deduplication
      const tplGen2 = await apiCall(
        baseUrl,
        `/api/admin/deadlines/templates/${templateId}/generate`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            horizonEndDate: '2026-08-31',
            referenceDate: '2026-06-01',
          },
        }
      );
      assert.equal(tplGen2.status, 200);
      assert.equal(tplGen2.data.createdCount, 0);
      assert.equal(tplGen2.data.skippedCount, 3);
      assert.equal(listTaxTemplates().length, 1);

      // ---- 1B. DEADLINES CRUD & ISOLATION ----
      const d1Create = await apiCall(baseUrl, '/api/admin/deadlines', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          title: 'IS Acompte 2026 C2',
          taxCategory: 'IS',
          description: 'Acompte trimestriel IS',
          dueDate: '2026-06-20',
          status: 'À traiter',
          isGlobal: false,
          companyId: company1Id,
          periodLabel: 'T2 2026',
          responsiblePerson: 'Karim',
          internalNotes: 'Note confidentielle cabinet',
        },
      });
      assert.equal(d1Create.status, 201);
      const deadline1Id = d1Create.data.deadline.id;

      const d2Create = await apiCall(baseUrl, '/api/admin/deadlines', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          title: 'CNSS Bordereau Beta',
          taxCategory: 'CNSS',
          dueDate: '2026-06-10',
          status: 'À venir',
          isGlobal: false,
          companyId: company2Id,
          periodLabel: 'Mai 2026',
        },
      });
      assert.equal(d2Create.status, 201);
      const deadline2Id = d2Create.data.deadline.id;

      const dDup = await apiCall(
        baseUrl,
        `/api/admin/deadlines/${deadline1Id}/duplicate`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: { dueDate: '2026-09-30', periodLabel: 'T3 2026' },
        }
      );
      assert.equal(dDup.status, 201);
      const duplicatedDeadlineId = dDup.data.deadline.id;

      const dStatus = await apiCall(
        baseUrl,
        `/api/admin/deadlines/${duplicatedDeadlineId}/status`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: {
            status: 'Déclarée',
            declaredAt: '2026-09-25',
            declarationReference: 'SIMPL-9988',
          },
        }
      );
      assert.equal(dStatus.status, 200);
      assert.equal(dStatus.data.deadline.status, 'Déclarée');
      assert.equal(dStatus.data.deadline.declarationReference, 'SIMPL-9988');

      // Delete duplicated deadline
      const dDel = await apiCall(
        baseUrl,
        `/api/admin/deadlines/${duplicatedDeadlineId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(dDel.status, 200);

      // Admin search + company tracking
      const dAdminSearch = await apiCall(
        baseUrl,
        '/api/admin/deadlines?search=acompte&year=2026&month=6',
        { cookie: adminCookie }
      );
      assert.equal(dAdminSearch.status, 200);
      assert.equal(dAdminSearch.data.items.length, 1);

      const trackingRes = await apiCall(
        baseUrl,
        '/api/admin/deadlines/companies-tracking',
        { cookie: adminCookie }
      );
      assert.equal(trackingRes.status, 200);
      assert.equal(trackingRes.data.items.length, 2);

      // Client isolation: client1 must NOT see company2-only deadline or internalNotes
      const c1Deadlines = await apiCall(baseUrl, '/api/client/deadlines', {
        cookie: client1Cookie,
      });
      assert.equal(c1Deadlines.status, 200);
      const c1Ids = c1Deadlines.data.items.map((d: any) => d.id);
      assert.ok(c1Ids.includes(deadline1Id));
      assert.equal(c1Ids.includes(deadline2Id), false);
      assert.equal(
        c1Deadlines.data.items.find((d: any) => d.id === deadline1Id)
          ?.internalNotes,
        undefined
      );

      // Sync bridges for deadlines
      assert.ok(getAdminDeadlineById(deadline1Id));
      assert.ok(listAdminDeadlines({ search: 'acompte' }).length >= 1);
      syncOverdueDeadlines('2026-06-18');

      // ---- 1C. TAX REMINDERS & NOTIFICATIONS ----
      const settingsRes = await apiCall(
        baseUrl,
        '/api/admin/deadlines/reminder-settings',
        { cookie: adminCookie }
      );
      assert.equal(settingsRes.status, 200);
      assert.ok(settingsRes.data.items.length >= 4);

      const updateSettingRes = await apiCall(
        baseUrl,
        '/api/admin/deadlines/reminder-settings/BEFORE_3D',
        {
          method: 'PUT',
          cookie: adminCookie,
          body: {
            enabled: true,
            offsetDays: -3,
            categories: ['TVA', 'IS', 'CNSS'],
            channelInternal: true,
            channelEmailPrepared: true,
            channelWhatsappPrepared: true,
          },
        }
      );
      assert.equal(updateSettingRes.status, 200);
      assert.equal(updateSettingRes.data.setting.channelEmailPrepared, true);

      const runRem1 = await apiCall(
        baseUrl,
        '/api/admin/deadlines/reminders/run',
        {
          method: 'POST',
          cookie: adminCookie,
          body: { referenceDate: '2026-06-17' },
        }
      );
      assert.equal(runRem1.status, 200);
      assert.ok(runRem1.data.summary.remindersCreated >= 1);

      // Duplicate suppression on same date
      const runRem2 = await apiCall(
        baseUrl,
        '/api/admin/deadlines/reminders/run',
        {
          method: 'POST',
          cookie: adminCookie,
          body: { referenceDate: '2026-06-17' },
        }
      );
      assert.equal(runRem2.status, 200);
      assert.equal(runRem2.data.summary.remindersCreated, 0);

      const remLogsRes = await apiCall(
        baseUrl,
        '/api/admin/deadlines/reminder-logs?isTreated=UNTREATED',
        { cookie: adminCookie }
      );
      assert.equal(remLogsRes.status, 200);
      assert.ok(remLogsRes.data.items.length >= 1);
      const firstLogId = remLogsRes.data.items[0].id;

      const treatRes = await apiCall(
        baseUrl,
        `/api/admin/deadlines/reminder-logs/${firstLogId}/treat`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { isTreated: true },
        }
      );
      assert.equal(treatRes.status, 200);
      assert.equal(treatRes.data.log.isTreated, true);

      // Sync bridges for reminders
      assert.ok(listReminderSettings().length >= 4);
      assert.ok(listReminderLogs({ isTreated: 'ALL' }).length >= 1);

      // Client notifications read / read-all
      const clientNotifsRes = await apiCall(baseUrl, '/api/client/notifications', {
        cookie: client1Cookie,
      });
      assert.equal(clientNotifsRes.status, 200);
      if (clientNotifsRes.data.items.length > 0) {
        const nid = clientNotifsRes.data.items[0].id;
        const readOne = await apiCall(
          baseUrl,
          `/api/client/notifications/${nid}/read`,
          { method: 'PATCH', cookie: client1Cookie, body: { isRead: true } }
        );
        assert.equal(readOne.status, 200);
      }
      const readAllAdmin = await apiCall(
        baseUrl,
        '/api/admin/notifications/read-all',
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(readAllAdmin.status, 200);

      // ---- 1D. GED CATEGORIES & DIGITAL FOLDERS ----
      const gedCatsRes = await apiCall(baseUrl, '/api/admin/ged/categories', {
        cookie: adminCookie,
      });
      assert.equal(gedCatsRes.status, 200);
      assert.ok(gedCatsRes.data.categories.length >= 1);

      const gedCatCreate = await apiCall(baseUrl, '/api/admin/ged/categories', {
        method: 'POST',
        cookie: adminCookie,
        body: { name: 'Douane & Export C2', description: 'Dossiers export' },
      });
      assert.equal(gedCatCreate.status, 201);
      const gedCatId = gedCatCreate.data.category.id;

      const gedCatUpdate = await apiCall(
        baseUrl,
        `/api/admin/ged/categories/${gedCatId}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: { name: 'Douane & Import C2' },
        }
      );
      assert.equal(gedCatUpdate.status, 200);
      assert.equal(gedCatUpdate.data.category.name, 'Douane & Import C2');

      const gedCatDel = await apiCall(
        baseUrl,
        `/api/admin/ged/categories/${gedCatId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(gedCatDel.status, 200);

      const folderInit = await apiCall(
        baseUrl,
        '/api/admin/ged/folders/init-company',
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            companyId: company1Id,
            year: 2026,
            includeMonths: true,
            includeCategories: true,
          },
        }
      );
      assert.equal(folderInit.status, 201);
      assert.ok(folderInit.data.folders.length >= 2);
      const rootFolderId = folderInit.data.folders[0].id;

      const customFolderCreate = await apiCall(baseUrl, '/api/admin/ged/folders', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          companyId: company1Id,
          parentId: rootFolderId,
          name: 'Contrats Bancaires C2',
          folderType: 'CUSTOM',
        },
      });
      assert.equal(customFolderCreate.status, 201);
      const customFolderId = customFolderCreate.data.folder.id;

      const customFolderRename = await apiCall(
        baseUrl,
        `/api/admin/ged/folders/${customFolderId}`,
        {
          method: 'PUT',
          cookie: adminCookie,
          body: { name: 'Contrats & Conventions C2' },
        }
      );
      assert.equal(customFolderRename.status, 200);
      assert.equal(
        customFolderRename.data.folder.name,
        'Contrats & Conventions C2'
      );

      // Sync bridges for folders
      assert.ok(listGedCategories().length >= 1);
      assert.ok(listCompanyFolderTree(company1Id).length >= 2);

      // ---- 1E. DOCUMENTS UPLOAD, FILTERING, ARCHIVE, COMMENTS, DOWNLOAD ----
      const uploadForm = new FormData();
      uploadForm.append('companyId', String(company1Id));
      uploadForm.append('title', 'Liasse Fiscale 2025 C2');
      uploadForm.append('category', 'LIASSE FISCALE');
      uploadForm.append('year', '2026');
      uploadForm.append('month', '5');
      uploadForm.append('folderId', String(customFolderId));
      uploadForm.append('tags', 'IS, 2025, Urgent');
      uploadForm.append('clientComment', 'Disponible pour consultation');
      uploadForm.append('internalNotes', 'Vérifié par associé');
      uploadForm.append(
        'file',
        toBlob(makePdfBuffer('LIASSE C2'), 'application/pdf'),
        'liasse-2025.pdf'
      );

      const docUpload = await apiCall(baseUrl, '/api/admin/documents', {
        method: 'POST',
        cookie: adminCookie,
        formData: uploadForm,
      });
      assert.equal(docUpload.status, 201);
      const adminDocId = docUpload.data.document.id;
      assert.equal(docUpload.data.document.documentStatus, 'Validé');
      assert.equal(docUpload.data.document.tags.length, 3);

      const docSearch = await apiCall(
        baseUrl,
        `/api/admin/documents?companyId=${company1Id}&search=liasse&tag=Urgent`,
        { cookie: adminCookie }
      );
      assert.equal(docSearch.status, 200);
      assert.equal(docSearch.data.total, 1);

      const docArchive = await apiCall(
        baseUrl,
        `/api/admin/documents/${adminDocId}/archive`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { archived: true },
        }
      );
      assert.equal(docArchive.status, 200);
      assert.equal(docArchive.data.document.isArchived, true);

      const docUnarchive = await apiCall(
        baseUrl,
        `/api/admin/documents/${adminDocId}/archive`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { archived: false },
        }
      );
      assert.equal(docUnarchive.status, 200);
      assert.equal(docUnarchive.data.document.isArchived, false);

      const docRename = await apiCall(
        baseUrl,
        `/api/admin/documents/${adminDocId}/rename`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { title: 'Liasse Fiscale 2025 Définitive' },
        }
      );
      assert.equal(docRename.status, 200);
      assert.equal(
        docRename.data.document.title,
        'Liasse Fiscale 2025 Définitive'
      );

      const docComment = await apiCall(
        baseUrl,
        `/api/admin/documents/${adminDocId}/comments`,
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            clientComment: 'Nouveau commentaire visible client',
            internalNotes: 'Note interne mise à jour',
          },
        }
      );
      assert.equal(docComment.status, 200);

      const docDownload = await apiCall(
        baseUrl,
        `/api/admin/documents/${adminDocId}/download?inline=1`,
        { cookie: adminCookie }
      );
      assert.equal(docDownload.status, 200);
      assert.ok(docDownload.buffer.toString('utf8').includes('%PDF-1.4'));

      // Client 2 cannot access company 1's document
      const crossDoc = await apiCall(
        baseUrl,
        `/api/client/documents/${adminDocId}`,
        { cookie: client2Cookie }
      );
      assert.equal(crossDoc.status, 403);

      // Sync bridges for documents
      assert.ok(listAdminDocuments({ companyId: company1Id }).total >= 1);
      assert.ok(resolveSafeDocumentPath('sample.pdf').endsWith('sample.pdf'));
      assert.equal(
        validateAndInspectUpload({
          originalname: 'test.png',
          mimetype: 'image/png',
          buffer: makePngBuffer(),
        }).canonicalExt,
        '.png'
      );

      // ---- 1F. DOCUMENT REQUESTS, CLIENT SUBMISSIONS & REVIEW WORKFLOW ----
      const reqCreate = await apiCall(
        baseUrl,
        '/api/admin/document-requests',
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            companyId: company1Id,
            title: 'Relevés bancaires T2 C2',
            category: 'BANQUE',
            periodLabel: 'T2 2026',
            dueDate: '2026-06-30',
            adminComment: 'Merci de joindre PDF + justificatif',
          },
        }
      );
      assert.equal(reqCreate.status, 201);
      const req1Id = reqCreate.data.request.id;

      const reqLateCreate = await apiCall(
        baseUrl,
        '/api/admin/document-requests',
        {
          method: 'POST',
          cookie: adminCookie,
          body: {
            companyId: company1Id,
            title: 'Attestation fiscale en retard',
            category: 'ATTESTATIONS',
            dueDate: '2020-01-15',
          },
        }
      );
      assert.equal(reqLateCreate.status, 201);
      assert.equal(reqLateCreate.data.request.status, 'En retard');
      const reqLateId = reqLateCreate.data.request.id;

      const reqCancel = await apiCall(
        baseUrl,
        `/api/admin/document-requests/${reqLateId}/cancel`,
        { method: 'POST', cookie: adminCookie }
      );
      assert.equal(reqCancel.status, 200);
      assert.equal(reqCancel.data.request.status, 'Annulé');

      // Client submits 2 files linked to req1Id
      const clientSubmitForm = new FormData();
      clientSubmitForm.append('title', 'Relevé Bancaire Juin');
      clientSubmitForm.append('category', 'BANQUE');
      clientSubmitForm.append('periodLabel', 'Juin 2026');
      clientSubmitForm.append('year', '2026');
      clientSubmitForm.append('month', '6');
      clientSubmitForm.append('requestId', String(req1Id));
      clientSubmitForm.append(
        'files',
        toBlob(makePdfBuffer('RELEVE BANQUE C2'), 'application/pdf'),
        'releve-juin.pdf'
      );
      clientSubmitForm.append(
        'files',
        toBlob(makePngBuffer(), 'image/png'),
        'cachet-banque.png'
      );

      const subRes = await apiCall(baseUrl, '/api/client/documents/submit', {
        method: 'POST',
        cookie: client1Cookie,
        formData: clientSubmitForm,
      });
      assert.equal(subRes.status, 201);
      assert.equal(subRes.data.documents.length, 2);
      assert.equal(subRes.data.submissions.length, 2);
      const sub1Id = subRes.data.submissions[0].id;
      const sub2Id = subRes.data.submissions[1].id;
      const clientDoc2Id = subRes.data.documents[1].id;

      // Verify request became 'Document transmis'
      const clientReqs = await apiCall(baseUrl, '/api/client/document-requests', {
        cookie: client1Cookie,
      });
      assert.equal(clientReqs.status, 200);
      assert.equal(
        clientReqs.data.items.find((r: any) => r.id === req1Id)?.status,
        'Document transmis'
      );

      // Admin reviews sub1 -> Validé (propagates to request -> Accepté)
      const review1 = await apiCall(
        baseUrl,
        `/api/admin/document-submissions/${sub1Id}/review`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: {
            status: 'Validé',
            adminComment: 'Conforme',
            internalNotes: 'OK interne',
          },
        }
      );
      assert.equal(review1.status, 200);
      assert.equal(review1.data.submission.status, 'Validé');

      const adminReqs = await apiCall(baseUrl, '/api/admin/document-requests', {
        cookie: adminCookie,
      });
      assert.equal(adminReqs.status, 200);
      const updatedReq = adminReqs.data.items.find((r: any) => r.id === req1Id);
      assert.equal(updatedReq?.status, 'Accepté');
      assert.ok(updatedReq?.satisfiedAt);

      // Admin refuses sub2 -> client can delete rejected document
      const review2 = await apiCall(
        baseUrl,
        `/api/admin/document-submissions/${sub2Id}/review`,
        {
          method: 'PATCH',
          cookie: adminCookie,
          body: { status: 'Refusé', adminComment: 'Image illisible' },
        }
      );
      assert.equal(review2.status, 200);

      const clientDelRejected = await apiCall(
        baseUrl,
        `/api/client/documents/${clientDoc2Id}`,
        { method: 'DELETE', cookie: client1Cookie }
      );
      assert.equal(clientDelRejected.status, 200);

      // GED Tracking Dashboard
      const dashRes = await apiCall(baseUrl, '/api/admin/ged/dashboard', {
        cookie: adminCookie,
      });
      assert.equal(dashRes.status, 200);
      assert.equal(typeof dashRes.data.kpis.totalDocuments, 'number');
      assert.equal(typeof dashRes.data.kpis.validatedCount, 'number');
      assert.ok(dashRes.data.kpis.totalDocuments >= 2);
      assert.ok(dashRes.data.recentDocuments.length >= 2);
      assert.ok(dashRes.data.recentSubmissions.length >= 1);
      assert.equal(dashRes.data.companySummaries.length, 2);

      // Overdue doc request sync bridge
      const overdueSync = syncOverdueDocumentRequests(new Date('2026-07-02T10:00:00Z'));
      assert.equal(typeof overdueSync.markedOverdue, 'number');

      // Verify delete empty folder works after deleting document inside it
      const delAdminDoc = await apiCall(
        baseUrl,
        `/api/admin/documents/${adminDocId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(delAdminDoc.status, 200);

      const delCustomFolder = await apiCall(
        baseUrl,
        `/api/admin/ged/folders/${customFolderId}`,
        { method: 'DELETE', cookie: adminCookie }
      );
      assert.equal(delCustomFolder.status, 200);

      // Audit logs check
      const actions = getRecentAuditLogs(100).map((a) => a.action);
      for (const expected of [
        'TAX_TEMPLATE_CREATE',
        'TAX_TEMPLATE_GENERATE',
        'DEADLINE_CREATE',
        'DEADLINE_STATUS_CHANGE',
        'REMINDER_AUTOMATION_RUN',
        'GED_CATEGORY_CREATE',
        'DOCUMENT_FOLDER_INIT',
        'DOCUMENT_FOLDER_CREATE',
        'DOCUMENT_UPLOAD',
        'DOCUMENT_SUBMISSION_REVIEW',
        'DOCUMENT_REQUEST_CREATE',
      ]) {
        assert.ok(
          actions.includes(expected),
          `Action d'audit Stage C2 manquante: ${expected}`
        );
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeAsyncDb({ timeoutMs: 1000 });
    }
  });

  it('2. Retourne HTTP 503 sur DatabaseBusyError pour toutes les routes deadlines et documents', async () => {
    const dbPath = path.join(tempDir, 'c2-busy-503.sqlite');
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
          companyName: 'Test C2',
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
    directApp.use('/api', createDeadlinesRouter());
    directApp.use('/api', createDocumentsRouter());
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

      const uploadForm = new FormData();
      uploadForm.append('companyId', '1');
      uploadForm.append('title', 'Busy 503');
      uploadForm.append('category', 'TVA');
      uploadForm.append(
        'file',
        toBlob(makePdfBuffer('BUSY'), 'application/pdf'),
        'busy.pdf'
      );

      const submitForm = new FormData();
      submitForm.append('category', 'BANQUE');
      submitForm.append(
        'files',
        toBlob(makePdfBuffer('BUSY CLIENT'), 'application/pdf'),
        'busy-client.pdf'
      );

      const responses = await Promise.all([
        apiCall(directUrl, '/api/admin/deadlines/templates'),
        apiCall(directUrl, '/api/admin/deadlines/templates', {
          method: 'POST',
          body: {
            title: 'Tpl 503',
            taxCategory: 'TVA',
            frequency: 'MONTHLY',
            startDate: '2026-01-01',
            scopeType: 'GLOBAL',
          },
        }),
        apiCall(directUrl, '/api/admin/deadlines/templates/1/generate', {
          method: 'POST',
          body: {},
        }),
        apiCall(directUrl, '/api/admin/deadlines'),
        apiCall(directUrl, '/api/admin/deadlines', {
          method: 'POST',
          body: {
            title: 'D 503',
            taxCategory: 'TVA',
            dueDate: '2026-06-20',
            isGlobal: true,
          },
        }),
        apiCall(directUrl, '/api/admin/deadlines/1/status', {
          method: 'PATCH',
          body: { status: 'Déclarée' },
        }),
        apiCall(directUrl, '/api/admin/deadlines/reminder-settings'),
        apiCall(directUrl, '/api/admin/deadlines/reminders/run', {
          method: 'POST',
          body: {},
        }),
        apiCall(directUrl, '/api/admin/notifications'),
        apiCall(directUrl, '/api/client/deadlines'),
        apiCall(directUrl, '/api/client/notifications'),
        apiCall(directUrl, '/api/admin/ged/categories'),
        apiCall(directUrl, '/api/admin/ged/folders?companyId=1'),
        apiCall(directUrl, '/api/admin/ged/dashboard'),
        apiCall(directUrl, '/api/admin/documents'),
        apiCall(directUrl, '/api/admin/documents', {
          method: 'POST',
          formData: uploadForm,
        }),
        apiCall(directUrl, '/api/admin/documents/1/archive', {
          method: 'PATCH',
          body: { archived: true },
        }),
        apiCall(directUrl, '/api/admin/document-submissions/1/review', {
          method: 'PATCH',
          body: { status: 'Validé' },
        }),
        apiCall(directUrl, '/api/admin/document-requests'),
        apiCall(directUrl, '/api/admin/document-requests', {
          method: 'POST',
          body: { companyId: 1, title: 'Req 503', category: 'TVA' },
        }),
        apiCall(directUrl, '/api/client/documents'),
        apiCall(directUrl, '/api/client/documents/submit', {
          method: 'POST',
          formData: submitForm,
        }),
        apiCall(directUrl, '/api/client/document-requests'),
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

  it('3. Vérifie la compatibilité native Node.js 22 (sans tsx) sur tous les modules Stage C2', () => {
    const checkScript = `
      import './backend/src/services/taxTemplates.service.ts';
      import './backend/src/services/deadlines.service.ts';
      import './backend/src/services/taxReminders.service.ts';
      import './backend/src/services/documentFolders.service.ts';
      import './backend/src/services/documents.service.ts';
      import './backend/src/services/documentWorkflow.service.ts';
      import './backend/src/routes/deadlines.routes.ts';
      import './backend/src/routes/documents.routes.ts';
      console.log('STAGE_C2_NODE22_OK');
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', checkScript],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.ok(output.includes('STAGE_C2_NODE22_OK'));
  });

  const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  it(
    '4. Teste Stage C2 complet sur un schéma PostgreSQL 16 isolé (si TEST_POSTGRES_URL est fourni)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `test_step_c2_${crypto.randomBytes(6).toString('hex')}`;
      const pgDataDir = path.join(tempDir, 'pg-data');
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
              email: 'pg-c2@smartcompta.ma',
              fullName: 'PG C2 Admin',
              password: 'PgC2Password2026!',
            },
          });
          assert.equal(boot.status, 201);
          const adminCookie = boot.cookie;

          const comp = await apiCall(baseUrl, '/api/admin/clients', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              companyName: 'CASABLANCA PG C2 SARL',
              legalForm: 'SARL',
              ifNumber: '93001122',
              iceNumber: '009300112233445',
            },
          });
          assert.equal(comp.status, 201);
          const companyId = comp.data.company.id;

          const cLogin = await apiCall(baseUrl, '/api/auth/client/login', {
            method: 'POST',
            body: {
              ifNumber: '93001122',
              accessCode: comp.data.generatedAccessCode,
            },
          });
          assert.equal(cLogin.status, 200);
          const clientCookie = cLogin.cookie;

          // Tax template + generation + dedup on PG 16
          const tplRes = await apiCall(baseUrl, '/api/admin/deadlines/templates', {
            method: 'POST',
            cookie: adminCookie,
            body: {
              title: 'TVA Mensuelle PG',
              taxCategory: 'TVA',
              frequency: 'MONTHLY',
              dueDay: 20,
              startDate: '2026-06-01',
              endDate: '2026-07-31',
              scopeType: 'SINGLE_COMPANY',
              companyId,
            },
          });
          assert.equal(tplRes.status, 201);

          const genRes = await apiCall(
            baseUrl,
            `/api/admin/deadlines/templates/${tplRes.data.template.id}/generate`,
            {
              method: 'POST',
              cookie: adminCookie,
              body: {
                horizonEndDate: '2026-07-31',
                referenceDate: '2026-06-01',
              },
            }
          );
          assert.equal(genRes.status, 200);
          assert.equal(genRes.data.createdCount, 2);

          // Reminders automation on PG 16
          const remRun = await apiCall(
            baseUrl,
            '/api/admin/deadlines/reminders/run',
            {
              method: 'POST',
              cookie: adminCookie,
              body: { referenceDate: '2026-06-17' },
            }
          );
          assert.equal(remRun.status, 200);
          assert.ok(remRun.data.summary.remindersCreated >= 1);

          // GED Categories + Folders + Upload on PG 16
          const initFolders = await apiCall(
            baseUrl,
            '/api/admin/ged/folders/init-company',
            {
              method: 'POST',
              cookie: adminCookie,
              body: { companyId, year: 2026 },
            }
          );
          assert.equal(initFolders.status, 201);

          const upForm = new FormData();
          upForm.append('companyId', String(companyId));
          upForm.append('title', 'Bilan PG 2026');
          upForm.append('category', 'COMPTABILITÉ');
          upForm.append('year', '2026');
          upForm.append('tags', 'Bilan, PG16');
          upForm.append(
            'file',
            toBlob(makePdfBuffer('PG C2'), 'application/pdf'),
            'bilan-pg.pdf'
          );
          const upRes = await apiCall(baseUrl, '/api/admin/documents', {
            method: 'POST',
            cookie: adminCookie,
            formData: upForm,
          });
          assert.equal(upRes.status, 201);
          assert.equal(typeof upRes.data.document.fileSize, 'number');

          // Document Request + Client Submission + Review + Dashboard on PG 16
          const reqRes = await apiCall(
            baseUrl,
            '/api/admin/document-requests',
            {
              method: 'POST',
              cookie: adminCookie,
              body: {
                companyId,
                title: 'Justificatif TVA PG',
                category: 'TVA',
                dueDate: '2026-06-25',
              },
            }
          );
          assert.equal(reqRes.status, 201);

          const subForm = new FormData();
          subForm.append('title', 'Tableau TVA PG');
          subForm.append('category', 'TVA');
          subForm.append('requestId', String(reqRes.data.request.id));
          subForm.append(
            'files',
            toBlob(makePdfBuffer('TVA PG'), 'application/pdf'),
            'tva-pg.pdf'
          );
          const cSub = await apiCall(baseUrl, '/api/client/documents/submit', {
            method: 'POST',
            cookie: clientCookie,
            formData: subForm,
          });
          assert.equal(cSub.status, 201);

          const revRes = await apiCall(
            baseUrl,
            `/api/admin/document-submissions/${cSub.data.submissions[0].id}/review`,
            {
              method: 'PATCH',
              cookie: adminCookie,
              body: { status: 'Validé', adminComment: 'Parfait' },
            }
          );
          assert.equal(revRes.status, 200);

          const dashRes = await apiCall(baseUrl, '/api/admin/ged/dashboard', {
            cookie: adminCookie,
          });
          assert.equal(dashRes.status, 200);
          assert.equal(typeof dashRes.data.kpis.totalDocuments, 'number');
          assert.equal(dashRes.data.kpis.totalDocuments, 2);
          assert.equal(dashRes.data.companySummaries[0].totalDocuments, 2);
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
