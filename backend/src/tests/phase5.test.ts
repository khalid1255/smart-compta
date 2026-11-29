import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import { setAiProviderForTests } from '../services/ai.service.ts';

let tempDir: string;
let server: Server;
let baseUrl: string;

const VALID_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'ascii'
);

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52,
]);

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

  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }

  return {
    status: res.status,
    data,
    headers: res.headers,
    cookie: extractCookie(res),
  };
}

describe('SMART COMPTA — Phase 5: Assistant Comptable IA (Gemini)', () => {
  let adminCookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company1Cookie = '';
  let company2Cookie = '';
  let docCompany1Id = 0;
  let docCompany2Id = 0;
  let adminConvId = 0;
  let client1ConvId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
    delete process.env.GEMINI_API_KEY;
    process.env.GEMINI_MODEL = 'gemini-4-hydrogen';

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p5-'));
    const dbPath = path.join(tempDir, 'test-p5.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);

    const app = createApiApp({
      loginMaxAttempts: 50,
      loginWindowMs: 60_000,
      aiMaxRequests: 12,
      aiWindowMs: 60_000,
    });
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
        fullName: 'Expert Smart Compta',
        password: 'AdminPassword2026!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    // Create two companies
    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'MAGHREB LOGISTIQUE SARL',
        legalForm: 'SARL',
        ifNumber: '11223344',
        iceNumber: '001122334000011',
        city: 'Casablanca',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'TANGER TEXTILE SARL AU',
        legalForm: 'SARL AU',
        ifNumber: '55667788',
        iceNumber: '005566778000022',
        city: 'Tanger',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    // Login both clients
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

    // Upload one document for company 1 and one for company 2
    const fd1 = new FormData();
    fd1.append('companyId', String(company1Id));
    fd1.append('title', 'Facture TVA Mars');
    fd1.append('category', 'Déclarations TVA');
    fd1.append(
      'file',
      new Blob([VALID_PDF_BYTES], { type: 'application/pdf' }),
      'facture_c1.pdf'
    );
    const d1 = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: fd1,
    });
    assert.equal(d1.status, 201);
    docCompany1Id = d1.data.document.id;

    const fd2 = new FormData();
    fd2.append('companyId', String(company2Id));
    fd2.append('title', 'Bilan Confidentiel Société 2');
    fd2.append('category', 'Bilans');
    fd2.append(
      'file',
      new Blob([VALID_PDF_BYTES], { type: 'application/pdf' }),
      'bilan_c2.pdf'
    );
    const d2 = await apiCall('/api/admin/documents', {
      method: 'POST',
      cookie: adminCookie,
      formData: fd2,
    });
    assert.equal(d2.status, 201);
    docCompany2Id = d2.data.document.id;
  });

  afterEach(() => {
    setAiProviderForTests(null);
  });

  after(async () => {
    setAiProviderForTests(null);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 005 appliquée & gestion propre de clé GEMINI_API_KEY manquante (503 sans crash)', async () => {
    const db = getDb();
    const versions = (
      db
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
        .all() as Array<{ version: number }>
    ).map((r) => r.version);
    assert.ok(versions.includes(5));

    const statusRes = await apiCall('/api/ai/status', { cookie: adminCookie });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.apiKeyConfigured, false);
    assert.equal(statusRes.data.modelName, 'gemini-4-hydrogen');
    assert.equal(statusRes.data.enabledForUser, true);

    const convRes = await apiCall('/api/ai/conversations', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: 'Test sans clé' },
    });
    assert.equal(convRes.status, 201);
    adminConvId = convRes.data.conversation.id;

    // Attempting to send message without GEMINI_API_KEY returns 503 clearly
    const msgRes = await apiCall(`/api/ai/conversations/${adminConvId}/messages`, {
      method: 'POST',
      cookie: adminCookie,
      body: { message: 'Explique-moi la TVA au Maroc.' },
    });
    assert.equal(msgRes.status, 503);
    assert.equal(msgRes.data.code, 'GEMINI_API_KEY_MISSING');
  });

  it('2. Rejet des requêtes non authentifiées et invalides', async () => {
    const unauth = await apiCall('/api/ai/status');
    assert.equal(unauth.status, 401);

    const emptyMsg = await apiCall(`/api/ai/conversations/${adminConvId}/messages`, {
      method: 'POST',
      cookie: adminCookie,
      body: { message: '   ' },
    });
    assert.equal(emptyMsg.status, 400);

    const badDocId = await apiCall(`/api/ai/conversations/${adminConvId}/messages`, {
      method: 'POST',
      cookie: adminCookie,
      body: { message: 'Analyse', documentId: -5 },
    });
    assert.equal(badDocId.status, 400);
  });

  it('3. Service Gemini (mocké), historique, renommage, recherche, vidage et suppression', async () => {
    let capturedSystemPrompt = '';
    let capturedHistoryLength = -1;

    setAiProviderForTests({
      generateReply: async (params) => {
        capturedSystemPrompt = params.systemInstruction;
        capturedHistoryLength = params.history.length;
        return {
          text: '### TVA au Maroc\nSelon la DGI, la TVA comporte plusieurs taux (CGI en vigueur).',
          sources: [
            { title: 'Direction Générale des Impôts', uri: 'https://www.tax.gov.ma' },
          ],
          webSearchUsed: true,
        };
      },
    });

    const m1 = await apiCall(`/api/ai/conversations/${adminConvId}/messages`, {
      method: 'POST',
      cookie: adminCookie,
      body: { message: 'Explique-moi la TVA au Maroc.' },
    });
    assert.equal(m1.status, 201);
    assert.equal(capturedHistoryLength, 0);
    assert.ok(capturedSystemPrompt.includes('Plan Comptable Marocain'));
    assert.ok(capturedSystemPrompt.includes('Direction Générale des Impôts'));
    assert.equal(m1.data.assistantMessage.sources.length, 1);
    assert.equal(m1.data.assistantMessage.webSearchUsed, true);

    // Second turn verifies history forwarding
    const m2 = await apiCall(`/api/ai/conversations/${adminConvId}/messages`, {
      method: 'POST',
      cookie: adminCookie,
      body: { message: 'Donne-moi une écriture comptable.' },
    });
    assert.equal(m2.status, 201);
    assert.equal(capturedHistoryLength, 2);

    // Rename conversation
    const ren = await apiCall(`/api/ai/conversations/${adminConvId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { title: 'TVA & Écritures PCM' },
    });
    assert.equal(ren.status, 200);
    assert.equal(ren.data.conversation.title, 'TVA & Écritures PCM');

    // Search history
    const listSearch = await apiCall('/api/ai/conversations?search=Écritures', {
      cookie: adminCookie,
    });
    assert.equal(listSearch.status, 200);
    assert.equal(listSearch.data.conversations.length, 1);

    // Clear messages
    const clearRes = await apiCall(`/api/ai/conversations/${adminConvId}/clear`, {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.data.conversation.messageCount, 0);

    // Create & delete secondary conversation
    const tempConv = await apiCall('/api/ai/conversations', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: 'À supprimer' },
    });
    assert.equal(tempConv.status, 201);
    const delRes = await apiCall(
      `/api/ai/conversations/${tempConv.data.conversation.id}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    assert.equal(delRes.status, 200);
  });

  it('4. Permissions Admin/Client, activation par Admin & isolation stricte des conversations', async () => {
    // Client cannot access Admin AI settings
    const forbiddenSettings = await apiCall('/api/admin/ai/settings', {
      cookie: company1Cookie,
    });
    assert.equal(forbiddenSettings.status, 403);

    // Client access is disabled by default
    const disabledStatus = await apiCall('/api/ai/status', {
      cookie: company1Cookie,
    });
    assert.equal(disabledStatus.status, 200);
    assert.equal(disabledStatus.data.enabledForUser, false);

    const blockedConv = await apiCall('/api/ai/conversations', {
      method: 'POST',
      cookie: company1Cookie,
      body: { title: 'Tentative client' },
    });
    assert.equal(blockedConv.status, 403);

    // Admin enables client access and sets usage limits
    const enableRes = await apiCall('/api/admin/ai/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        clientAccessEnabled: true,
        maxMessagesPerUser: 50,
        maxMessageLength: 200,
        dailyUsageLimit: 3,
        enableWebSearch: true,
      },
    });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.data.settings.clientAccessEnabled, true);

    // Audit log recorded for settings change
    const logsRes = await apiCall('/api/admin/audit-logs?limit=5', {
      cookie: adminCookie,
    });
    assert.ok(logsRes.data.logs.some((l: any) => l.action === 'AI_SETTINGS_UPDATE'));

    // Client 1 creates a private conversation
    const c1Conv = await apiCall('/api/ai/conversations', {
      method: 'POST',
      cookie: company1Cookie,
      body: { title: 'Question CNSS Société 1' },
    });
    assert.equal(c1Conv.status, 201);
    client1ConvId = c1Conv.data.conversation.id;

    // Client 2 cannot read, rename, clear, delete, or post to Client 1's conversation
    const c2ReadC1 = await apiCall(`/api/ai/conversations/${client1ConvId}`, {
      cookie: company2Cookie,
    });
    assert.equal(c2ReadC1.status, 403);

    const c2DelC1 = await apiCall(`/api/ai/conversations/${client1ConvId}`, {
      method: 'DELETE',
      cookie: company2Cookie,
    });
    assert.equal(c2DelC1.status, 403);

    // Client 1 cannot access Admin conversation
    const c1ReadAdmin = await apiCall(`/api/ai/conversations/${adminConvId}`, {
      cookie: company1Cookie,
    });
    assert.equal(c1ReadAdmin.status, 403);

    // Admin does NOT see Client 1's private conversation in Admin conversation list
    const adminList = await apiCall('/api/ai/conversations', {
      cookie: adminCookie,
    });
    assert.equal(
      adminList.data.conversations.some((c: any) => c.id === client1ConvId),
      false
    );
  });

  it('5. Analyse de documents sécurisée : consentement requis & blocage accès inter-entreprises', async () => {
    setAiProviderForTests({
      generateReply: async (params) => {
        assert.ok(params.attachment, 'Attachment bytes should reach AI service');
        return {
          text: `Résumé de ${params.attachment.filename} : montant et date extraits.`,
          sources: [],
          webSearchUsed: false,
        };
      },
    });

    // Missing consent is rejected with 400
    const noConsent = await apiCall(`/api/ai/conversations/${client1ConvId}/messages`, {
      method: 'POST',
      cookie: company1Cookie,
      body: {
        message: 'Analyse cette facture',
        documentId: docCompany1Id,
        externalAiConsent: false,
      },
    });
    assert.equal(noConsent.status, 400);
    assert.equal(noConsent.data.code, 'AI_CONSENT_REQUIRED');

    // Cross-company document access is strictly blocked (403)
    const crossDoc = await apiCall(`/api/ai/conversations/${client1ConvId}/messages`, {
      method: 'POST',
      cookie: company1Cookie,
      body: {
        message: 'Analyse ce bilan',
        documentId: docCompany2Id,
        externalAiConsent: true,
      },
    });
    assert.equal(crossDoc.status, 403);

    // Client 1 analyzing its own vault document succeeds
    const ownVaultDoc = await apiCall(
      `/api/ai/conversations/${client1ConvId}/messages`,
      {
        method: 'POST',
        cookie: company1Cookie,
        body: {
          message: 'Résume cette facture TVA',
          documentId: docCompany1Id,
          externalAiConsent: true,
        },
      }
    );
    assert.equal(ownVaultDoc.status, 201);
    assert.equal(ownVaultDoc.data.userMessage.attachmentName, 'facture_c1.pdf');

    // Client 1 uploading a direct PNG image for analysis succeeds
    const uploadFd = new FormData();
    uploadFd.append('message', 'Vérifie ce justificatif PNG');
    uploadFd.append('externalAiConsent', 'true');
    uploadFd.append(
      'file',
      new Blob([VALID_PNG_BYTES], { type: 'image/png' }),
      'recu_cnss.png'
    );
    const ownUpload = await apiCall(
      `/api/ai/conversations/${client1ConvId}/messages`,
      {
        method: 'POST',
        cookie: company1Cookie,
        formData: uploadFd,
      }
    );
    assert.equal(ownUpload.status, 201);
    assert.equal(ownUpload.data.userMessage.attachmentName, 'recu_cnss.png');

    // Invalid file extension uploaded to AI endpoint is rejected
    const badFd = new FormData();
    badFd.append('message', 'Analyse');
    badFd.append('externalAiConsent', 'true');
    badFd.append(
      'file',
      new Blob([Buffer.from('hello')], { type: 'text/plain' }),
      'script.txt'
    );
    const badUpload = await apiCall(
      `/api/ai/conversations/${client1ConvId}/messages`,
      {
        method: 'POST',
        cookie: company1Cookie,
        formData: badFd,
      }
    );
    assert.equal(badUpload.status, 400);
  });

  it('6. Limites d’utilisation configurables (longueur message & quota quotidien) et limitation de débit (Rate Limiting)', async () => {
    setAiProviderForTests({
      generateReply: async () => ({
        text: 'Réponse test quota',
        sources: [],
        webSearchUsed: false,
      }),
    });

    // Exceed maxMessageLength (configured to 200 in Test 4)
    const tooLong = await apiCall(`/api/ai/conversations/${client1ConvId}/messages`, {
      method: 'POST',
      cookie: company1Cookie,
      body: { message: 'A'.repeat(250) },
    });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.data.code, 'MESSAGE_TOO_LONG');

    // Client 1 already sent 2 messages in Test 5 (dailyUsageLimit is 3) -> 3rd succeeds, 4th blocked
    const thirdMsg = await apiCall(`/api/ai/conversations/${client1ConvId}/messages`, {
      method: 'POST',
      cookie: company1Cookie,
      body: { message: 'Troisième question du jour' },
    });
    assert.equal(thirdMsg.status, 201);

    const fourthMsg = await apiCall(`/api/ai/conversations/${client1ConvId}/messages`, {
      method: 'POST',
      cookie: company1Cookie,
      body: { message: 'Quatrième question dépassant le quota' },
    });
    assert.equal(fourthMsg.status, 429);
    assert.equal(fourthMsg.data.code, 'DAILY_LIMIT_EXCEEDED');

    // Rate limiting check on Client 2 (aiMaxRequests = 12 per minute, raise daily limit first)
    await apiCall('/api/admin/ai/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        clientAccessEnabled: true,
        maxMessagesPerUser: 500,
        maxMessageLength: 4000,
        dailyUsageLimit: 500,
        enableWebSearch: true,
      },
    });

    const c2Conv = await apiCall('/api/ai/conversations', {
      method: 'POST',
      cookie: company2Cookie,
      body: { title: 'Test rate limit' },
    });
    const c2ConvId = c2Conv.data.conversation.id;

    let hitRateLimit = false;
    for (let i = 0; i < 15; i++) {
      const r = await apiCall(`/api/ai/conversations/${c2ConvId}/messages`, {
        method: 'POST',
        cookie: company2Cookie,
        body: { message: `Ping ${i}` },
      });
      if (r.status === 429) {
        hitRateLimit = true;
        break;
      }
    }
    assert.equal(hitRateLimit, true);
  });
});
