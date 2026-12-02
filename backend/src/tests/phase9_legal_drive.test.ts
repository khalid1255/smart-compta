import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { LEGAL_DOCUMENT_CATEGORIES } from '../database/migrations/010_legal_dossier_google_drive.ts';
import { createApiApp } from '../app.ts';
import { setGoogleOAuthTransportForTests } from '../services/googleDriveAuth.service.ts';
import {
  setGoogleDriveApiTransportForTests,
  type DriveFileItem,
} from '../services/legalDossier.service.ts';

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
    redirect?: RequestRedirect;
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
    redirect: options.redirect || 'manual',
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

function makePdfBuffer(text = 'DOSSIER JURIDIQUE PDF'): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% ${text}\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`,
    'utf8'
  );
}

function toBlob(buf: Buffer, type: string): Blob {
  return new Blob([new Uint8Array(buf)], { type });
}

describe('SMART COMPTA — Phase 9: Dossier juridique connecté à Google Drive (Admin-only)', () => {
  let adminCookie = '';
  let clientCookie = '';
  let client2Cookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company3Id = 0;

  const ROOT_FOLDER_ID = 'drive_root_legal_shared_2026';
  const SUBFOLDER_C1_ID = 'drive_sub_atlas_import';
  const SECRET_REFRESH_TOKEN = '1//0gTEST_REFRESH_TOKEN_NEVER_EXPOSED';
  const SECRET_ACCESS_TOKEN = 'ya29.TEST_ACCESS_TOKEN_NEVER_EXPOSED';

  let driveStore: Record<string, DriveFileItem[]> = {};
  let driveContents: Record<string, Buffer> = {};
  let revokedTokens: string[] = [];

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p9-'));
    const dbPath = path.join(tempDir, 'test-p9.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret-topsecret';
    process.env.DRIVE_TOKEN_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString('hex');
    process.env.GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID = ROOT_FOLDER_ID;
    delete process.env.GOOGLE_OAUTH_REDIRECT_URI;

    const db = initDatabase(dbPath);
    runMigrations(db);

    // Seed mock Drive filesystem inside the single shared folder
    driveStore = {
      [ROOT_FOLDER_ID]: [
        {
          id: SUBFOLDER_C1_ID,
          name: 'ATLAS IMPORT SARL',
          mimeType: 'application/vnd.google-apps.folder',
          size: null,
          md5Checksum: null,
          modifiedTime: '2026-11-15T10:00:00Z',
          parents: [ROOT_FOLDER_ID],
          webViewLink: null,
        },
        {
          id: 'file_flat_c2_rc',
          name: 'Casablanca Tech - Modele J RC.pdf',
          mimeType: 'application/pdf',
          size: 14500,
          md5Checksum: 'abc1',
          modifiedTime: '2026-11-16T09:00:00Z',
          parents: [ROOT_FOLDER_ID],
          webViewLink: 'https://drive.google.com/file/d/file_flat_c2_rc/view',
        },
        {
          id: 'file_flat_c2_ice',
          name: 'CASATECH - Attestation ICE et Taxe Professionnelle.pdf',
          mimeType: 'application/pdf',
          size: 9800,
          md5Checksum: 'abc2',
          modifiedTime: '2026-11-16T09:30:00Z',
          parents: [ROOT_FOLDER_ID],
          webViewLink: null,
        },
        {
          id: 'file_ambiguous_horizon',
          name: 'HORIZON - PV AGE 2026.pdf',
          mimeType: 'application/pdf',
          size: 11200,
          md5Checksum: 'abc3',
          modifiedTime: '2026-11-17T11:00:00Z',
          parents: [ROOT_FOLDER_ID],
          webViewLink: null,
        },
        {
          id: 'file_unmatched_bail',
          name: 'Bail Commercial Siege Social 2026.pdf',
          mimeType: 'application/pdf',
          size: 18400,
          md5Checksum: 'abc4',
          modifiedTime: '2026-11-18T14:00:00Z',
          parents: [ROOT_FOLDER_ID],
          webViewLink: null,
        },
      ],
      [SUBFOLDER_C1_ID]: [
        {
          id: 'file_sub_c1_statuts',
          name: 'Statuts Constitutifs 2024.pdf',
          mimeType: 'application/pdf',
          size: 42000,
          md5Checksum: 'sub1',
          modifiedTime: '2026-11-10T08:00:00Z',
          parents: [SUBFOLDER_C1_ID],
          webViewLink: null,
        },
        {
          id: 'file_sub_c1_cin',
          name: 'CIN Associes Gerant.png',
          mimeType: 'image/png',
          size: 25000,
          md5Checksum: 'sub2',
          modifiedTime: '2026-11-11T08:00:00Z',
          parents: [SUBFOLDER_C1_ID],
          webViewLink: null,
        },
        {
          id: 'file_sub_c1_gdoc',
          name: 'Note juridique divers',
          mimeType: 'application/vnd.google-apps.document',
          size: null,
          md5Checksum: null,
          modifiedTime: '2026-11-12T08:00:00Z',
          parents: [SUBFOLDER_C1_ID],
          webViewLink: null,
        },
      ],
    };

    driveContents = {
      file_flat_c2_rc: makePdfBuffer('RC_CASABLANCA_TECH'),
      file_sub_c1_statuts: makePdfBuffer('STATUTS_ATLAS_IMPORT'),
      file_sub_c1_gdoc: makePdfBuffer('EXPORTED_GOOGLE_DOC_PDF'),
    };
    revokedTokens = [];

    setGoogleOAuthTransportForTests({
      async exchangeCodeForTokens({ code }) {
        assert.equal(code, 'MOCK_AUTH_CODE_2026');
        return {
          accessToken: SECRET_ACCESS_TOKEN,
          refreshToken: SECRET_REFRESH_TOKEN,
          expiresIn: 3600,
          scope: 'https://www.googleapis.com/auth/drive',
        };
      },
      async refreshAccessToken({ refreshToken }) {
        assert.equal(refreshToken, SECRET_REFRESH_TOKEN);
        return {
          accessToken: SECRET_ACCESS_TOKEN,
          expiresIn: 3600,
        };
      },
      async fetchDriveUserProfile(token) {
        assert.equal(token, SECRET_ACCESS_TOKEN);
        return {
          emailAddress: 'cabinet.juridique@smartcompta.ma',
          displayName: 'Cabinet SMART COMPTA',
        };
      },
      async revokeToken(token) {
        revokedTokens.push(token);
      },
    });

    setGoogleDriveApiTransportForTests({
      async getFolderMetadata(token, folderId) {
        assert.equal(token, SECRET_ACCESS_TOKEN);
        assert.equal(folderId, ROOT_FOLDER_ID);
        return {
          id: ROOT_FOLDER_ID,
          name: 'Dossiers Juridiques Clients Partagés',
          mimeType: 'application/vnd.google-apps.folder',
        };
      },
      async listFolderChildren(token, folderId) {
        assert.equal(token, SECRET_ACCESS_TOKEN);
        return driveStore[folderId] || [];
      },
      async createFolder(token, { name, parentId }) {
        assert.equal(token, SECRET_ACCESS_TOKEN);
        const id = `folder_${Date.now()}`;
        const folderItem: DriveFileItem = {
          id,
          name,
          mimeType: 'application/vnd.google-apps.folder',
          size: null,
          md5Checksum: null,
          modifiedTime: new Date().toISOString(),
          parents: [parentId],
          webViewLink: null,
        };
        driveStore[parentId] = [...(driveStore[parentId] || []), folderItem];
        driveStore[id] = [];
        return { id, name };
      },
      async uploadFile(token, { name, mimeType, buffer, parentId }) {
        assert.equal(token, SECRET_ACCESS_TOKEN);
        const id = `uploaded_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const item: DriveFileItem = {
          id,
          name,
          mimeType,
          size: buffer.length,
          md5Checksum: 'up1',
          modifiedTime: new Date().toISOString(),
          parents: [parentId],
          webViewLink: `https://drive.google.com/file/d/${id}/view`,
        };
        driveStore[parentId] = [...(driveStore[parentId] || []), item];
        driveContents[id] = buffer;
        return item;
      },
      async downloadFile(token, { fileId, mimeType }) {
        assert.equal(token, SECRET_ACCESS_TOKEN);
        const exportedPdf = mimeType.startsWith('application/vnd.google-apps.');
        return {
          buffer: driveContents[fileId] || makePdfBuffer(fileId),
          mimeType: exportedPdf ? 'application/pdf' : mimeType,
          exportedPdf,
        };
      },
    });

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
        fullName: 'Expert Comptable Phase 9',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    // Create companies
    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'ATLAS IMPORT SARL',
        legalForm: 'SARL',
        ifNumber: '90001111',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'CASABLANCA TECH SAS',
        legalForm: 'SAS',
        ifNumber: '90002222',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    // Two companies sharing "HORIZON" core word to trigger AMBIGUOUS match
    const c3a = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'HORIZON CONSEIL SARL',
        legalForm: 'SARL',
        ifNumber: '90003333',
      },
    });
    assert.equal(c3a.status, 201);
    company3Id = c3a.data.company.id;

    const c3b = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'HORIZON INVEST SA',
        legalForm: 'SA',
        ifNumber: '90004444',
      },
    });
    assert.equal(c3b.status, 201);

    // Alias CASATECH -> company2Id
    const aliasRes = await apiCall(
      `/api/admin/companies/${company2Id}/legal-dossier/aliases`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { aliasText: 'CASATECH' },
      }
    );
    assert.equal(aliasRes.status, 201);

    // Log in as client 1 & client 2 for multi-tenant isolation tests
    const loginClient = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: {
        ifNumber: '90001111',
        accessCode: c1.data.generatedAccessCode,
      },
    });
    assert.equal(loginClient.status, 200);
    clientCookie = loginClient.cookie;

    const loginClient2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: {
        ifNumber: '90002222',
        accessCode: c2.data.generatedAccessCode,
      },
    });
    assert.equal(loginClient2.status, 200);
    client2Cookie = loginClient2.cookie;
  });

  after(async () => {
    setGoogleOAuthTransportForTests(null);
    setGoogleDriveApiTransportForTests(null);
    await new Promise<void>((resolve) => {
      if (server) server.close(() => resolve());
      else resolve();
    });
    closeDb();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('1. Migration 011 appliquée sans altérer les données existantes et statut sans fuite de secrets', async () => {
    const db = getDb();
    const mig = db
      .prepare('SELECT version, name FROM schema_migrations WHERE version = 11')
      .get() as { version: number; name: string } | undefined;
    assert.ok(mig);
    assert.equal(mig.name, '011_legal_dossier_google_drive');

    // Phase 3 & Phase 8 categories preserved untouched
    const gedCats = await apiCall('/api/admin/ged/categories', {
      cookie: adminCookie,
    });
    assert.equal(gedCats.status, 200);
    assert.equal(gedCats.data.categories.length, 14);

    const statusRes = await apiCall('/api/admin/google-drive/status', {
      cookie: adminCookie,
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.oauthConfigured, true);
    assert.equal(statusRes.data.connected, false);
    assert.equal(statusRes.data.categories.length, 7);
    assert.deepEqual(statusRes.data.categories, [...LEGAL_DOCUMENT_CATEGORIES]);

    // Never leak clientId, clientSecret, or token keys to frontend
    const bodyText = JSON.stringify(statusRes.data);
    assert.equal(bodyText.includes('test-google-client-secret-topsecret'), false);
    assert.equal(bodyText.includes('test-google-client-id'), false);
  });

  it('2. Flux OAuth 2.0 strict côté backend, stockage chiffré AES-256-GCM et blocage rejeu state', async () => {
    const startRes = await apiCall('/api/admin/google-drive/oauth/start', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(startRes.status, 200);
    const authUrl = new URL(startRes.data.authorizationUrl);
    assert.equal(authUrl.origin, 'https://accounts.google.com');
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    assert.equal(authUrl.searchParams.get('prompt'), 'consent');
    assert.equal(
      authUrl.searchParams.get('scope'),
      'https://www.googleapis.com/auth/drive'
    );
    const state = authUrl.searchParams.get('state')!;
    assert.ok(state.length > 20);

    // Tampered state fails cleanly with redirect error
    const badCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=BAD_STATE`
    );
    assert.equal(badCb.status, 302);
    assert.ok(badCb.headers.get('location')?.includes('drive_oauth=error'));

    // Valid callback completes OAuth
    const okCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=${encodeURIComponent(state)}`,
      { cookie: adminCookie }
    );
    assert.equal(okCb.status, 302);
    assert.equal(okCb.headers.get('location'), '/?drive_oauth=connected');

    // Replay of same state fails
    const replayCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=${encodeURIComponent(state)}`,
      { cookie: adminCookie }
    );
    assert.equal(replayCb.status, 302);
    assert.ok(replayCb.headers.get('location')?.includes('drive_oauth=error'));

    // Refresh token in DB MUST be encrypted (never plaintext)
    const connRow = getDb()
      .prepare('SELECT * FROM google_drive_connections WHERE id = 1')
      .get() as any;
    assert.equal(connRow.status, 'CONNECTED');
    assert.equal(connRow.google_email, 'cabinet.juridique@smartcompta.ma');
    assert.notEqual(connRow.encrypted_refresh_token, SECRET_REFRESH_TOKEN);
    assert.equal(
      JSON.stringify(connRow).includes(SECRET_REFRESH_TOKEN),
      false
    );

    // Status response never leaks access/refresh tokens
    const statusRes = await apiCall('/api/admin/google-drive/status', {
      cookie: adminCookie,
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.connected, true);
    assert.equal(
      JSON.stringify(statusRes.data).includes(SECRET_ACCESS_TOKEN),
      false
    );
    assert.equal(
      JSON.stringify(statusRes.data).includes(SECRET_REFRESH_TOKEN),
      false
    );
  });

  it('3. Synchronisation dossier partagé (sous-dossiers + fichiers plats + alias), 7 catégories, file ambiguë & jamais exposé client', async () => {
    const syncRes = await apiCall('/api/admin/legal-dossier/sync', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.filesScanned, 7);
    assert.equal(syncRes.data.matchedCount, 5);
    assert.equal(syncRes.data.ambiguousCount, 1);
    assert.equal(syncRes.data.unmatchedCount, 1);

    // Company 1 (subfolder match)
    const d1 = await apiCall(
      `/api/admin/companies/${company1Id}/legal-dossier`,
      { cookie: adminCookie }
    );
    assert.equal(d1.status, 200);
    assert.equal(d1.data.stats.total, 3);
    assert.equal(
      d1.data.groupedByCategory['Statuts et modifications'].length,
      1
    );
    assert.equal(
      d1.data.groupedByCategory["Pièces d'identité des associés"].length,
      1
    );
    assert.equal(
      d1.data.groupedByCategory['Autres documents juridiques'].length,
      1
    );
    assert.ok(
      d1.data.documents.every((doc: any) => doc.visibleToClient === false)
    );

    // Company 2 (flat filename + alias match)
    const d2 = await apiCall(
      `/api/admin/companies/${company2Id}/legal-dossier`,
      { cookie: adminCookie }
    );
    assert.equal(d2.status, 200);
    assert.equal(d2.data.stats.total, 2);
    assert.equal(
      d2.data.groupedByCategory['Registre de commerce (RC)'].length,
      1
    );
    assert.equal(
      d2.data.groupedByCategory['ICE – Taxe professionnelle'].length,
      1
    );

    // Rule #6: visible_to_client = 0 on every single row in DB
    const exposed = getDb()
      .prepare('SELECT COUNT(*) as total FROM legal_documents WHERE visible_to_client != 0')
      .get() as { total: number };
    assert.equal(exposed.total, 0);

    // Ambiguous & unmatched queue
    const reviewRes = await apiCall(
      '/api/admin/legal-dossier/documents?matchStatus=NEEDS_REVIEW',
      { cookie: adminCookie }
    );
    assert.equal(reviewRes.status, 200);
    assert.equal(reviewRes.data.items.length, 2);
    const ambiguous = reviewRes.data.items.find(
      (i: any) => i.matchStatus === 'AMBIGUOUS'
    );
    const unmatched = reviewRes.data.items.find(
      (i: any) => i.matchStatus === 'UNMATCHED'
    );
    assert.ok(ambiguous);
    assert.equal(ambiguous.companyId, null);
    assert.equal(ambiguous.legalCategory, 'PV et AGE');
    assert.ok(ambiguous.candidateCompanyIds.length >= 2);
    assert.ok(unmatched);
    assert.equal(unmatched.legalCategory, 'Contrats et baux');

    // Manual assignment by Admin & preservation across re-sync
    const assignRes = await apiCall(
      `/api/admin/legal-dossier/documents/${ambiguous.id}`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          companyId: company3Id,
          legalCategory: 'PV et AGE',
          adminNotes: 'Confirmé pour HORIZON CONSEIL SARL',
        },
      }
    );
    assert.equal(assignRes.status, 200);
    assert.equal(assignRes.data.document.matchStatus, 'MANUAL');
    assert.equal(assignRes.data.document.companyId, company3Id);
    assert.equal(assignRes.data.document.visibleToClient, false);

    // Re-sync keeps manual assignment intact
    const resync = await apiCall('/api/admin/legal-dossier/sync', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(resync.status, 200);
    const d3 = await apiCall(
      `/api/admin/companies/${company3Id}/legal-dossier`,
      { cookie: adminCookie }
    );
    assert.equal(d3.data.stats.total, 1);
  });

  it('4. Téléversement sécurisé vers Google Drive, aperçu/téléchargement via proxy backend & export Google Docs', async () => {
    // Reject spoofed EXE disguised as PDF
    const badForm = new FormData();
    badForm.append('title', 'Faux Statuts');
    badForm.append('legalCategory', 'Statuts et modifications');
    badForm.append(
      'file',
      toBlob(Buffer.from('MZ\x90\x00FAKE_EXE'), 'application/pdf'),
      'malicious.pdf'
    );
    const badUp = await apiCall(
      `/api/admin/companies/${company1Id}/legal-dossier/upload`,
      { method: 'POST', cookie: adminCookie, formData: badForm }
    );
    assert.equal(badUp.status, 400);

    // Valid PDF upload into company subfolder
    const goodForm = new FormData();
    goodForm.append('title', 'Bail Siège Casablanca 2026');
    goodForm.append('legalCategory', 'Contrats et baux');
    goodForm.append('adminNotes', 'Signé chez notaire');
    goodForm.append(
      'file',
      toBlob(makePdfBuffer('BAIL_2026_ATLAS'), 'application/pdf'),
      'bail-atlas-2026.pdf'
    );
    const goodUp = await apiCall(
      `/api/admin/companies/${company1Id}/legal-dossier/upload`,
      { method: 'POST', cookie: adminCookie, formData: goodForm }
    );
    assert.equal(goodUp.status, 201);
    assert.equal(goodUp.data.document.legalCategory, 'Contrats et baux');
    assert.equal(goodUp.data.document.visibleToClient, false);
    const uploadedDocId = goodUp.data.document.id;

    // Preview / Download via backend proxy (no Drive token leaked)
    const dl = await apiCall(
      `/api/admin/legal-dossier/documents/${uploadedDocId}/download?inline=1`,
      { cookie: adminCookie }
    );
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/pdf');
    assert.ok(dl.buffer.toString('utf8').includes('BAIL_2026_ATLAS'));

    // Native Google Doc exports to PDF
    const d1 = await apiCall(
      `/api/admin/companies/${company1Id}/legal-dossier`,
      { cookie: adminCookie }
    );
    const gdoc = d1.data.documents.find((d: any) =>
      d.mimeType.startsWith('application/vnd.google-apps.')
    );
    assert.ok(gdoc);
    const gdocDl = await apiCall(
      `/api/admin/legal-dossier/documents/${gdoc.id}/download`,
      { cookie: adminCookie }
    );
    assert.equal(gdocDl.status, 200);
    assert.equal(gdocDl.headers.get('content-type'), 'application/pdf');
    assert.ok(gdocDl.buffer.toString('utf8').includes('EXPORTED_GOOGLE_DOC_PDF'));
  });

  it('5. Isolation Admin-only stricte (blocage Client 403), préservation GED locale, déconnexion Drive & journal audit', async () => {
    // Client is blocked with 403 on all legal dossier & Drive routes
    for (const url of [
      '/api/admin/google-drive/status',
      `/api/admin/companies/${company1Id}/legal-dossier`,
      '/api/admin/legal-dossier/documents',
    ]) {
      const res = await apiCall(url, { cookie: clientCookie });
      assert.equal(res.status, 403);
    }

    // Unauthenticated gets 401
    const unauth = await apiCall('/api/admin/google-drive/status');
    assert.equal(unauth.status, 401);

    // Local GED remains 100% operational for client
    const clientGed = await apiCall('/api/client/documents', {
      cookie: clientCookie,
    });
    assert.equal(clientGed.status, 200);

    // Disconnect revokes token & wipes encrypted secret
    const disc = await apiCall('/api/admin/google-drive/disconnect', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(disc.status, 200);
    assert.equal(disc.data.status.connected, false);
    assert.deepEqual(revokedTokens, [SECRET_REFRESH_TOKEN]);

    const connAfter = getDb()
      .prepare('SELECT status, encrypted_refresh_token FROM google_drive_connections WHERE id = 1')
      .get() as any;
    assert.equal(connAfter.status, 'DISCONNECTED');
    assert.equal(connAfter.encrypted_refresh_token, null);

    // Audit logs recorded Phase 9 events
    const actions = (
      getDb()
        .prepare('SELECT DISTINCT action FROM audit_logs')
        .all() as Array<{ action: string }>
    ).map((r) => r.action);
    for (const expected of [
      'DRIVE_OAUTH_START',
      'DRIVE_OAUTH_CONNECT',
      'LEGAL_DRIVE_SYNC',
      'LEGAL_DOC_ASSIGN',
      'LEGAL_DOC_UPLOAD',
      'LEGAL_DOC_DOWNLOAD',
      'LEGAL_ALIAS_CREATE',
      'DRIVE_OAUTH_DISCONNECT',
    ]) {
      assert.ok(actions.includes(expected), `Audit action manquante : ${expected}`);
    }
  });

  it('6. Assainissement des variables OAuth (guillemets/espaces/préfixe) et validation stricte du format GOOGLE_CLIENT_ID', async () => {
    const prevClientId = process.env.GOOGLE_CLIENT_ID;
    const prevClientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const prevRedirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI;

    try {
      // Quoted + prefixed + whitespace-padded Fly.io secret copy-paste should sanitize cleanly
      process.env.GOOGLE_CLIENT_ID =
        '  "GOOGLE_CLIENT_ID=1234567890-abc123.apps.googleusercontent.com\n " ';
      process.env.GOOGLE_CLIENT_SECRET = ' "test-secret-sanitized\n" ';
      process.env.GOOGLE_OAUTH_REDIRECT_URI =
        ' "https://smart-compta.fly.dev/api/admin/google-drive/oauth/callback" ';

      const okStatus = await apiCall('/api/admin/google-drive/status', {
        cookie: adminCookie,
      });
      assert.equal(okStatus.status, 200);
      assert.equal(okStatus.data.oauthConfigured, true);
      assert.equal(
        okStatus.data.expectedRedirectUri,
        'https://smart-compta.fly.dev/api/admin/google-drive/oauth/callback'
      );

      const okStart = await apiCall('/api/admin/google-drive/oauth/start', {
        method: 'POST',
        cookie: adminCookie,
      });
      assert.equal(okStart.status, 200);
      const authUrl = new URL(okStart.data.authorizationUrl);
      assert.equal(
        authUrl.searchParams.get('client_id'),
        '1234567890-abc123.apps.googleusercontent.com'
      );
      assert.equal(
        authUrl.searchParams.get('redirect_uri'),
        'https://smart-compta.fly.dev/api/admin/google-drive/oauth/callback'
      );

      // Invalid format (e.g. client display name instead of *.apps.googleusercontent.com) is blocked before hitting Google 401
      process.env.GOOGLE_CLIENT_ID = 'SMART COMPTA Google Drive';
      const badStatus = await apiCall('/api/admin/google-drive/status', {
        cookie: adminCookie,
      });
      assert.equal(badStatus.status, 200);
      assert.equal(badStatus.data.oauthConfigured, false);
      assert.equal(
        JSON.stringify(badStatus.data).includes('SMART COMPTA Google Drive'),
        false
      );

      const badStart = await apiCall('/api/admin/google-drive/oauth/start', {
        method: 'POST',
        cookie: adminCookie,
      });
      assert.equal(badStart.status, 503);
      assert.ok(String(badStart.data.error).includes('.apps.googleusercontent.com'));

      // Invalid HTTP/HTTPS redirect URI makes oauthConfigured false and blocks start
      process.env.GOOGLE_CLIENT_ID =
        '1234567890-abc123.apps.googleusercontent.com';
      for (const invalidRedirect of [
        'ftp://smart-compta.fly.dev/api/admin/google-drive/oauth/callback',
        '/api/admin/google-drive/oauth/callback',
        'smart-compta.fly.dev/callback',
      ]) {
        process.env.GOOGLE_OAUTH_REDIRECT_URI = invalidRedirect;

        const invalidRedirectStatus = await apiCall(
          '/api/admin/google-drive/status',
          { cookie: adminCookie }
        );
        assert.equal(invalidRedirectStatus.status, 200);
        assert.equal(invalidRedirectStatus.data.oauthConfigured, false);
        assert.ok(
          invalidRedirectStatus.data.missingEnvVars.includes(
            'GOOGLE_OAUTH_REDIRECT_URI (URL http/https invalide)'
          )
        );

        const invalidRedirectStart = await apiCall(
          '/api/admin/google-drive/oauth/start',
          {
            method: 'POST',
            cookie: adminCookie,
          }
        );
        assert.equal(invalidRedirectStart.status, 503);
        assert.ok(
          String(invalidRedirectStart.data.error).includes(
            'URL de redirection OAuth invalide'
          )
        );
      }
    } finally {
      if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevClientId;
      if (prevClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevClientSecret;
      if (prevRedirectUri === undefined) delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
      else process.env.GOOGLE_OAUTH_REDIRECT_URI = prevRedirectUri;
    }
  });

  it('7. Audit sécurité multi-tenant : isolation stricte inter-entreprises, liaison de session OAuth, documents non attribués/ambigus & anti-XSS inline', async () => {
    // A. OAuth callback session binding: unauthenticated, client, and other-admin sessions MUST NOT hijack OAuth state
    const oauthStart = await apiCall('/api/admin/google-drive/oauth/start', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(oauthStart.status, 200);
    const oauthState = new URL(oauthStart.data.authorizationUrl).searchParams.get('state')!;
    assert.ok(oauthState);

    // Unauthenticated OAuth callback is rejected without consuming state
    const unauthOauthCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=${encodeURIComponent(oauthState)}`
    );
    assert.equal(unauthOauthCb.status, 302);
    assert.ok(unauthOauthCb.headers.get('location')?.includes('drive_oauth=error'));

    // Client user OAuth callback is rejected with 403 without consuming state
    const clientOauthCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=${encodeURIComponent(oauthState)}`,
      { cookie: clientCookie }
    );
    assert.equal(clientOauthCb.status, 403);

    // Another admin session cannot hijack the first admin session's OAuth state
    const admin2Login = await apiCall('/api/auth/admin/login', {
      method: 'POST',
      body: {
        email: 'admin@smartcompta.ma',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(admin2Login.status, 200);
    const otherSessionCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=${encodeURIComponent(oauthState)}`,
      { cookie: admin2Login.cookie }
    );
    assert.equal(otherSessionCb.status, 302);
    assert.ok(otherSessionCb.headers.get('location')?.includes('drive_oauth=error'));

    const statusStillDisconnected = await apiCall('/api/admin/google-drive/status', {
      cookie: adminCookie,
    });
    assert.equal(statusStillDisconnected.data.connected, false);

    // Original initiating admin session completes OAuth cleanly
    const validOauthCb = await apiCall(
      `/api/admin/google-drive/oauth/callback?code=MOCK_AUTH_CODE_2026&state=${encodeURIComponent(oauthState)}`,
      { cookie: adminCookie }
    );
    assert.equal(validOauthCb.status, 302);
    assert.equal(validOauthCb.headers.get('location'), '/?drive_oauth=connected');

    // B. Seed additional Drive files: a fresh AMBIGUOUS doc, a dangerous text/html file, and a javascript: webViewLink
    driveStore[ROOT_FOLDER_ID] = [
      ...driveStore[ROOT_FOLDER_ID],
      {
        id: 'file_ambiguous_horizon_2',
        name: 'HORIZON - Statuts 2026.pdf',
        mimeType: 'application/pdf',
        size: 12000,
        md5Checksum: 'amb2',
        modifiedTime: '2026-11-20T10:00:00Z',
        parents: [ROOT_FOLDER_ID],
        webViewLink: 'javascript:alert(1)',
      },
      {
        id: 'file_c1_xss_html',
        name: 'ATLAS IMPORT - piece.html',
        mimeType: 'text/html',
        size: 48,
        md5Checksum: 'xss1',
        modifiedTime: '2026-11-20T10:05:00Z',
        parents: [ROOT_FOLDER_ID],
        webViewLink: null,
      },
    ];
    driveContents['file_c1_xss_html'] = Buffer.from('<script>alert(1)</script>', 'utf8');

    const resync = await apiCall('/api/admin/legal-dossier/sync', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(resync.status, 200);

    // Fetch documents as Admin and verify ownership buckets
    const allDocsRes = await apiCall('/api/admin/legal-dossier/documents', {
      cookie: adminCookie,
    });
    assert.equal(allDocsRes.status, 200);

    const docC1 = allDocsRes.data.items.find((d: any) => d.companyId === company1Id);
    const docC2 = allDocsRes.data.items.find((d: any) => d.companyId === company2Id);
    const docUnmatched = allDocsRes.data.items.find((d: any) => d.matchStatus === 'UNMATCHED');
    const docAmbiguous = allDocsRes.data.items.find((d: any) => d.matchStatus === 'AMBIGUOUS');
    const docHtmlXss = allDocsRes.data.items.find((d: any) => d.driveFileId === 'file_c1_xss_html');

    assert.ok(docC1 && docC2 && docUnmatched && docAmbiguous && docHtmlXss);
    // Unsafe javascript: webViewLink is sanitized to null while https:// link is preserved
    assert.equal(docAmbiguous.driveWebViewLink, null);
    const docC2Rc = allDocsRes.data.items.find((d: any) => d.driveFileId === 'file_flat_c2_rc');
    assert.equal(
      docC2Rc.driveWebViewLink,
      'https://drive.google.com/file/d/file_flat_c2_rc/view'
    );

    // Verify per-company Admin dossiers never include other company's docs, UNMATCHED, or AMBIGUOUS docs
    const dossierC1 = await apiCall(`/api/admin/companies/${company1Id}/legal-dossier`, {
      cookie: adminCookie,
    });
    assert.equal(dossierC1.status, 200);
    assert.ok(dossierC1.data.documents.every((d: any) => d.companyId === company1Id));
    assert.equal(
      dossierC1.data.documents.some(
        (d: any) => d.id === docC2.id || d.id === docUnmatched.id || d.id === docAmbiguous.id
      ),
      false
    );

    const dossierC2 = await apiCall(`/api/admin/companies/${company2Id}/legal-dossier`, {
      cookie: adminCookie,
    });
    assert.equal(dossierC2.status, 200);
    assert.ok(dossierC2.data.documents.every((d: any) => d.companyId === company2Id));
    assert.equal(
      dossierC2.data.documents.some(
        (d: any) => d.id === docC1.id || d.id === docUnmatched.id || d.id === docAmbiguous.id
      ),
      false
    );

    // Verify HTML/SVG Drive files cannot be rendered inline with active Content-Type
    const xssDl = await apiCall(
      `/api/admin/legal-dossier/documents/${docHtmlXss.id}/download?inline=1`,
      { cookie: adminCookie }
    );
    assert.equal(xssDl.status, 200);
    assert.equal(xssDl.headers.get('content-type'), 'application/octet-stream');
    assert.ok(xssDl.headers.get('content-disposition')?.startsWith('attachment;'));
    assert.equal(xssDl.headers.get('x-content-type-options'), 'nosniff');

    // Verify companyId ownership guard & strict integer validation on admin download/list endpoints
    const badListQuery = await apiCall('/api/admin/legal-dossier/documents?companyId=1.5', {
      cookie: adminCookie,
    });
    assert.equal(badListQuery.status, 400);

    const mismatchDownload = await apiCall(
      `/api/admin/legal-dossier/documents/${docC2.id}/download?companyId=${company1Id}`,
      { cookie: adminCookie }
    );
    assert.equal(mismatchDownload.status, 403);

    const unassignedScopedDownload = await apiCall(
      `/api/admin/legal-dossier/documents/${docUnmatched.id}/download?companyId=${company1Id}`,
      { cookie: adminCookie }
    );
    assert.equal(unassignedScopedDownload.status, 403);

    // C. Neither Company A nor Company B can access ANY Drive / legal-dossier endpoint (own, cross-company, unassigned, ambiguous)
    const uploadDummyForm = () => {
      const f = new FormData();
      f.append('title', 'Tentative Intrusion');
      f.append('legalCategory', 'Statuts et modifications');
      f.append('file', toBlob(makePdfBuffer('INTRUSION'), 'application/pdf'), 'intrusion.pdf');
      return f;
    };

    for (const [label, cookie] of [
      ['Company A', clientCookie],
      ['Company B', client2Cookie],
    ] as const) {
      const blockedRequests: Array<{
        url: string;
        method?: string;
        body?: unknown;
        formData?: FormData;
      }> = [
        { url: '/api/admin/google-drive/status' },
        { url: '/api/admin/google-drive/oauth/start', method: 'POST' },
        { url: '/api/admin/google-drive/config', method: 'POST', body: { rootFolderId: ROOT_FOLDER_ID } },
        { url: '/api/admin/legal-dossier/sync', method: 'POST' },
        { url: '/api/admin/google-drive/disconnect', method: 'POST' },
        { url: '/api/admin/legal-dossier/documents' },
        { url: `/api/admin/legal-dossier/documents?companyId=${company1Id}` },
        { url: `/api/admin/legal-dossier/documents?companyId=${company2Id}` },
        { url: `/api/admin/companies/${company1Id}/legal-dossier` },
        { url: `/api/admin/companies/${company2Id}/legal-dossier` },
        { url: `/api/admin/legal-dossier/documents/${docC1.id}/download?inline=1` },
        { url: `/api/admin/legal-dossier/documents/${docC2.id}/download?inline=1` },
        { url: `/api/admin/legal-dossier/documents/${docUnmatched.id}/download?inline=1` },
        { url: `/api/admin/legal-dossier/documents/${docAmbiguous.id}/download?inline=1` },
        {
          url: `/api/admin/legal-dossier/documents/${docUnmatched.id}`,
          method: 'PATCH',
          body: { companyId: company1Id },
        },
        {
          url: `/api/admin/legal-dossier/documents/${docC2.id}`,
          method: 'PATCH',
          body: { companyId: company1Id },
        },
        {
          url: `/api/admin/companies/${company1Id}/legal-dossier/upload`,
          method: 'POST',
          formData: uploadDummyForm(),
        },
        {
          url: `/api/admin/companies/${company2Id}/legal-dossier/upload`,
          method: 'POST',
          formData: uploadDummyForm(),
        },
        {
          url: `/api/admin/companies/${company2Id}/legal-dossier/aliases`,
          method: 'POST',
          body: { aliasText: 'INTRUSION_ALIAS' },
        },
        {
          url: `/api/admin/companies/${company2Id}/legal-dossier/aliases/1`,
          method: 'DELETE',
        },
      ];

      for (const reqSpec of blockedRequests) {
        const resp = await apiCall(reqSpec.url, {
          method: reqSpec.method,
          body: reqSpec.body,
          formData: reqSpec.formData,
          cookie,
        });
        assert.equal(
          resp.status,
          403,
          `${label} devait recevoir 403 sur ${reqSpec.method || 'GET'} ${reqSpec.url} (reçu ${resp.status})`
        );
      }

      // Unauthenticated check on representative protected endpoints returns 401
      const unauthDocDl = await apiCall(
        `/api/admin/legal-dossier/documents/${docC1.id}/download`
      );
      assert.equal(unauthDocDl.status, 401);
      const unauthDossier = await apiCall(
        `/api/admin/companies/${company1Id}/legal-dossier`
      );
      assert.equal(unauthDossier.status, 401);
    }

    // D. Cross-company isolation on Client Portal GED (/api/client/*)
    const gedFormA = new FormData();
    gedFormA.append('companyId', String(company1Id));
    gedFormA.append('title', 'Facture confidentielle A');
    gedFormA.append('category', 'Factures');
    gedFormA.append('file', toBlob(makePdfBuffer('CONFIDENTIAL_A'), 'application/pdf'), 'a.pdf');
    const upGedA = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: gedFormA,
    });
    assert.equal(upGedA.status, 201);
    const localDocAId = upGedA.data.document.id;

    const folderBRes = await apiCall('/api/admin/ged/folders', {
      method: 'POST',
      cookie: adminCookie,
      body: { companyId: company2Id, name: 'Dossier Confidentiel B' },
    });
    assert.equal(folderBRes.status, 201);
    const folderBId = folderBRes.data.folder.id;

    const gedFormB = new FormData();
    gedFormB.append('companyId', String(company2Id));
    gedFormB.append('folderId', String(folderBId));
    gedFormB.append('title', 'Bilan confidentiel B');
    gedFormB.append('category', 'Bilans & états financiers');
    gedFormB.append('file', toBlob(makePdfBuffer('CONFIDENTIAL_B'), 'application/pdf'), 'b.pdf');
    const upGedB = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: gedFormB,
    });
    assert.equal(upGedB.status, 201);
    const localDocBId = upGedB.data.document.id;

    // Company A can access its own GED document, NEVER Company B's GED document or folder
    assert.equal(
      (await apiCall(`/api/client/documents/${localDocAId}`, { cookie: clientCookie })).status,
      200
    );
    for (const crossRes of [
      await apiCall(`/api/client/documents/${localDocBId}`, { cookie: clientCookie }),
      await apiCall(`/api/client/documents/${localDocBId}/download?inline=1`, { cookie: clientCookie }),
      await apiCall(`/api/client/documents/${localDocBId}/history`, { cookie: clientCookie }),
      await apiCall(`/api/client/documents/${localDocBId}`, { method: 'DELETE', cookie: clientCookie }),
    ]) {
      assert.ok(crossRes.status === 403 || crossRes.status === 404);
    }

    const aQueryFolderB = await apiCall(`/api/client/documents?folderId=${folderBId}`, {
      cookie: clientCookie,
    });
    assert.equal(aQueryFolderB.status, 200);
    assert.equal(
      aQueryFolderB.data.items.some((d: any) => d.companyId === company2Id || d.id === localDocBId),
      false
    );

    // Company A cannot submit documents into Company B's folder
    const crossSubmit = new FormData();
    crossSubmit.append('title', 'Tentative dépôt dossier B');
    crossSubmit.append('category', 'Factures');
    crossSubmit.append('folderId', String(folderBId));
    crossSubmit.append('files', toBlob(makePdfBuffer('CROSS_SUBMIT'), 'application/pdf'), 'cross.pdf');
    const crossSubmitRes = await apiCall('/api/client/documents/submit', {
      method: 'POST',
      cookie: clientCookie,
      formData: crossSubmit,
    });
    assert.ok(crossSubmitRes.status === 403 || crossSubmitRes.status === 404);

    // Company B can access its own GED document, NEVER Company A's GED document
    assert.equal(
      (await apiCall(`/api/client/documents/${localDocBId}`, { cookie: client2Cookie })).status,
      200
    );
    for (const crossResB of [
      await apiCall(`/api/client/documents/${localDocAId}`, { cookie: client2Cookie }),
      await apiCall(`/api/client/documents/${localDocAId}/download`, { cookie: client2Cookie }),
      await apiCall(`/api/client/documents/${localDocAId}/history`, { cookie: client2Cookie }),
      await apiCall(`/api/client/documents/${localDocAId}`, { method: 'DELETE', cookie: client2Cookie }),
    ]) {
      assert.ok(crossResB.status === 403 || crossResB.status === 404);
    }

    // E. Cabinet Admin retains full authorized access to Company A, Company B, unassigned & ambiguous Drive documents
    assert.equal(
      (await apiCall(`/api/admin/legal-dossier/documents/${docC1.id}/download`, { cookie: adminCookie })).status,
      200
    );
    assert.equal(
      (await apiCall(`/api/admin/legal-dossier/documents/${docC2.id}/download`, { cookie: adminCookie })).status,
      200
    );
    assert.equal(
      (await apiCall(`/api/admin/legal-dossier/documents/${docUnmatched.id}/download`, { cookie: adminCookie })).status,
      200
    );
    assert.equal(
      (await apiCall(`/api/admin/legal-dossier/documents/${docAmbiguous.id}/download`, { cookie: adminCookie })).status,
      200
    );
  });
});
