import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { initDatabase, closeDb, getDb } from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { createApiApp } from '../app.ts';
import { syncOverdueDeadlines } from '../services/deadlines.service.ts';
import { runReminderAutomation } from '../services/taxReminders.service.ts';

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

  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, cookie: extractCookie(res) };
}

describe('SMART COMPTA — Phase 6: Calendrier fiscal marocain & rappels automatiques', () => {
  let adminCookie = '';
  let client1Cookie = '';
  let client2Cookie = '';
  let client3Cookie = '';
  let company1Id = 0;
  let company2Id = 0;
  let company3Id = 0;

  let globalDeadlineId = 0;
  let multiDeadlineId = 0;
  let singleDeadlineId = 0;
  let templateId = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-p6-'));
    const dbPath = path.join(tempDir, 'test.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = dbPath;

    const db = initDatabase(dbPath);
    runMigrations(db);
    runMigrations(db); // Idempotency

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
    const boot = await apiCall('/api/auth/bootstrap', {
      method: 'POST',
      body: {
        email: 'expert.p6@smartcompta.ma',
        fullName: 'Expert Fiscal Phase 6',
        password: 'PasswordPhase6!',
      },
    });
    assert.equal(boot.status, 201);
    adminCookie = boot.cookie;

    // Create 3 companies
    const c1 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'MAROC DISTRIBUTION SARL',
        legalForm: 'SARL',
        ifNumber: '60111111',
        iceNumber: '001111111000011',
        taxRegime: 'Régime du Résultat Net Réel (RNR)',
        status: 'ACTIVE',
      },
    });
    assert.equal(c1.status, 201);
    company1Id = c1.data.company.id;

    const c2 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'CASABLANCA SERVICES SAS',
        legalForm: 'SAS',
        ifNumber: '60222222',
        iceNumber: '002222222000022',
        taxRegime: 'Régime du Résultat Net Simplifié (RNS)',
        status: 'ACTIVE',
      },
    });
    assert.equal(c2.status, 201);
    company2Id = c2.data.company.id;

    const c3 = await apiCall('/api/admin/clients', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        companyName: 'AGADIR IMPORT SARL AU',
        legalForm: 'SARL AU',
        ifNumber: '60333333',
        iceNumber: '003333333000033',
        status: 'ACTIVE',
      },
    });
    assert.equal(c3.status, 201);
    company3Id = c3.data.company.id;

    // Login clients
    const l1 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '60111111', accessCode: c1.data.generatedAccessCode },
    });
    assert.equal(l1.status, 200);
    client1Cookie = l1.cookie;

    const l2 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '60222222', accessCode: c2.data.generatedAccessCode },
    });
    assert.equal(l2.status, 200);
    client2Cookie = l2.cookie;

    const l3 = await apiCall('/api/auth/client/login', {
      method: 'POST',
      body: { ifNumber: '60333333', accessCode: c3.data.generatedAccessCode },
    });
    assert.equal(l3.status, 200);
    client3Cookie = l3.cookie;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Migration 006 appliquée, vue tax_calendar_events présente et 5 règles de rappel initialisées', async () => {
    const db = getDb();
    const migrations = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number }>;
    assert.ok(migrations.some((m) => m.version === 6));

    const viewCheck = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'tax_calendar_events'`
      )
      .get() as { name: string } | undefined;
    assert.equal(viewCheck?.name, 'tax_calendar_events');

    const rulesRes = await apiCall('/api/admin/deadlines/reminder-settings', {
      cookie: adminCookie,
    });
    assert.equal(rulesRes.status, 200);
    const keys = rulesRes.data.items.map((r: any) => r.ruleKey);
    assert.deepEqual(keys.sort(), [
      'BEFORE_1D',
      'BEFORE_3D',
      'BEFORE_7D',
      'DUE_DAY',
      'OVERDUE',
    ]);
  });

  it('2. Création échéances (globale, multi-entreprises, entreprise unique), filtrage calendrier & duplication', async () => {
    // Global deadline
    const gRes = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Acompte IS T1 2027',
        taxCategory: 'IS',
        description: 'Premier acompte provisionnel IS',
        dueDate: '2027-03-31',
        periodLabel: 'T1 2027',
        responsiblePerson: 'Pôle Fiscal',
        internalNotes: 'CONFIDENTIEL_GLOBAL',
        isGlobal: true,
      },
    });
    assert.equal(gRes.status, 201);
    globalDeadlineId = gRes.data.deadline.id;
    assert.equal(gRes.data.deadline.isGlobal, true);
    assert.equal(gRes.data.deadline.internalNotes, 'CONFIDENTIEL_GLOBAL');

    // Multi-company deadline (Company 1 & Company 2 only)
    const mRes = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Retenue à la source honoraires',
        taxCategory: 'RAS / Retenue à la source',
        dueDate: '2027-04-20',
        periodLabel: 'Mars 2027',
        isGlobal: false,
        targetCompanyIds: [company1Id, company2Id],
        status: 'À traiter',
        internalNotes: 'CONFIDENTIEL_MULTI',
      },
    });
    assert.equal(mRes.status, 201);
    multiDeadlineId = mRes.data.deadline.id;
    assert.equal(mRes.data.deadline.isGlobal, false);
    assert.deepEqual(
      mRes.data.deadline.targetCompanyIds.sort(),
      [company1Id, company2Id].sort()
    );

    // Single company deadline (Company 2 only)
    const sRes = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Déclaration TVA mensuelle',
        taxCategory: 'TVA',
        dueDate: '2027-04-20',
        periodLabel: 'Mars 2027',
        isGlobal: false,
        companyId: company2Id,
        status: 'À venir',
        internalNotes: 'CONFIDENTIEL_C2_TVA',
      },
    });
    assert.equal(sRes.status, 201);
    singleDeadlineId = sRes.data.deadline.id;

    // Filter by week (dateFrom / dateTo) & search by IF
    const weekRes = await apiCall(
      '/api/admin/deadlines?dateFrom=2027-04-19&dateTo=2027-04-25&search=60222222',
      { cookie: adminCookie }
    );
    assert.equal(weekRes.status, 200);
    const weekIds = weekRes.data.items.map((i: any) => i.id);
    assert.ok(weekIds.includes(multiDeadlineId));
    assert.ok(weekIds.includes(singleDeadlineId));
    assert.ok(!weekIds.includes(globalDeadlineId));

    // Duplicate single deadline
    const dupRes = await apiCall(
      `/api/admin/deadlines/${singleDeadlineId}/duplicate`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { dueDate: '2027-05-20', periodLabel: 'Avril 2027' },
      }
    );
    assert.equal(dupRes.status, 201);
    assert.equal(dupRes.data.deadline.dueDate, '2027-05-20');
    assert.equal(dupRes.data.deadline.periodLabel, 'Avril 2027');
    assert.equal(dupRes.data.deadline.status, 'À venir');
  });

  it('3. Cycle de vie statuts, détection automatique des retards (Casablanca) et protection des statuts Déclarée/Payée/Annulée', async () => {
    // Create 4 obligations due 2027-05-10
    const makeDl = async (title: string, status: string) => {
      const res = await apiCall('/api/admin/deadlines', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          title,
          taxCategory: 'CNSS',
          dueDate: '2027-05-10',
          status,
          isGlobal: false,
          companyId: company1Id,
        },
      });
      assert.equal(res.status, 201);
      return res.data.deadline;
    };

    const pendingDl = await makeDl('CNSS En attente', 'À traiter');
    const declaredDl = await makeDl('CNSS Déclarée', 'Déclarée');
    const paidDl = await makeDl('CNSS Payée', 'Payée');
    const cancelledDl = await makeDl('CNSS Annulée', 'Annulée');

    assert.ok(declaredDl.declaredAt);
    assert.ok(paidDl.paidAt);

    // Simulate reference date after dueDate (2027-05-11 in Casablanca)
    const transitioned = syncOverdueDeadlines('2027-05-11');
    assert.ok(transitioned >= 1);

    const checkPending = await apiCall(`/api/admin/deadlines/${pendingDl.id}`, {
      cookie: adminCookie,
    });
    const checkDeclared = await apiCall(
      `/api/admin/deadlines/${declaredDl.id}`,
      { cookie: adminCookie }
    );
    const checkPaid = await apiCall(`/api/admin/deadlines/${paidDl.id}`, {
      cookie: adminCookie,
    });
    const checkCancelled = await apiCall(
      `/api/admin/deadlines/${cancelledDl.id}`,
      { cookie: adminCookie }
    );

    assert.equal(checkPending.data.deadline.status, 'En retard');
    assert.equal(checkDeclared.data.deadline.status, 'Déclarée');
    assert.equal(checkPaid.data.deadline.status, 'Payée');
    assert.equal(checkCancelled.data.deadline.status, 'Annulée');

    // Update status with declaration & payment references
    const patchRes = await apiCall(
      `/api/admin/deadlines/${pendingDl.id}/status`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          status: 'Payée',
          declaredAt: '2027-05-11',
          paidAt: '2027-05-12',
          declarationReference: 'DAMANCOM-001',
          paymentReference: 'VIR-99881',
        },
      }
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.deadline.status, 'Payée');
    assert.equal(
      patchRes.data.deadline.declarationReference,
      'DAMANCOM-001'
    );
    assert.equal(patchRes.data.deadline.paymentReference, 'VIR-99881');
  });

  it('4. Modèles récurrents (mensuel/trimestriel/annuel) et génération idempotente sans doublons', async () => {
    const createTpl = await apiCall('/api/admin/deadlines/templates', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Déclaration TVA mensuelle (Modèle)',
        taxCategory: 'TVA',
        frequency: 'MONTHLY',
        dueDay: 20,
        startDate: '2027-06-01',
        endDate: '2027-08-31',
        scopeType: 'SINGLE_COMPANY',
        companyId: company3Id,
        responsiblePerson: 'Pôle TVA',
        defaultStatus: 'À traiter',
      },
    });
    assert.equal(createTpl.status, 201);
    templateId = createTpl.data.template.id;

    // First generation -> creates 3 occurrences (June, July, August 2027)
    const gen1 = await apiCall(
      `/api/admin/deadlines/templates/${templateId}/generate`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { referenceDate: '2027-05-01' },
      }
    );
    assert.equal(gen1.status, 200);
    assert.equal(gen1.data.createdCount, 3);
    assert.equal(gen1.data.skippedCount, 0);

    // Second generation -> creates 0, skips 3 (no duplicates!)
    const gen2 = await apiCall(
      `/api/admin/deadlines/templates/${templateId}/generate`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { referenceDate: '2027-05-01' },
      }
    );
    assert.equal(gen2.status, 200);
    assert.equal(gen2.data.createdCount, 0);
    assert.equal(gen2.data.skippedCount, 3);
  });

  it('5. Suivi par entreprise cliente et filtre obligations en attente', async () => {
    const trackRes = await apiCall(
      '/api/admin/deadlines/companies-tracking?pendingOnly=true',
      { cookie: adminCookie }
    );
    assert.equal(trackRes.status, 200);
    assert.ok(trackRes.data.items.length >= 3);
    const c3Row = trackRes.data.items.find(
      (r: any) => r.companyId === company3Id
    );
    assert.ok(c3Row);
    assert.ok(c3Row.pendingCount >= 3);
    assert.equal(typeof c3Row.complianceRate, 'number');
  });

  it('6. Moteur de rappels automatiques (J-7, J-3, J-1, Jour J, Retard), idempotence & configuration des règles', async () => {
    // Create a specific deadline for 2028-03-20 so we test exact offsets cleanly
    const dlRes = await apiCall('/api/admin/deadlines', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Déclaration IR Salaires Fév 2028',
        taxCategory: 'IR',
        dueDate: '2028-03-20',
        isGlobal: false,
        companyId: company1Id,
        status: 'À venir',
      },
    });
    assert.equal(dlRes.status, 201);
    const targetDlId = dlRes.data.deadline.id;

    // J-7 (2028-03-13)
    const run7 = runReminderAutomation({ referenceDate: '2028-03-13' });
    assert.ok(run7.remindersCreated >= 1);

    // Running again same day produces 0 new reminders for that deadline
    runReminderAutomation({ referenceDate: '2028-03-13' });
    const db = getDb();
    const logsJ7 = db
      .prepare(
        `SELECT * FROM tax_reminder_logs WHERE deadline_id = ? AND trigger_date = '2028-03-13'`
      )
      .all(targetDlId) as Array<any>;
    assert.equal(logsJ7.length, 1);
    assert.equal(logsJ7[0].rule_key, 'BEFORE_7D');

    // Disable BEFORE_3D rule via API -> running on 2028-03-17 must NOT create BEFORE_3D
    const disableRes = await apiCall(
      '/api/admin/deadlines/reminder-settings/BEFORE_3D',
      {
        method: 'PUT',
        cookie: adminCookie,
        body: { enabled: false },
      }
    );
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.data.setting.enabled, false);

    runReminderAutomation({ referenceDate: '2028-03-17' });
    const logsJ3 = db
      .prepare(
        `SELECT * FROM tax_reminder_logs WHERE deadline_id = ? AND rule_key = 'BEFORE_3D'`
      )
      .all(targetDlId) as Array<any>;
    assert.equal(logsJ3.length, 0);

    // Re-enable BEFORE_3D for subsequent tests
    await apiCall('/api/admin/deadlines/reminder-settings/BEFORE_3D', {
      method: 'PUT',
      cookie: adminCookie,
      body: { enabled: true },
    });

    // Trigger DUE_DAY (2028-03-20) and OVERDUE (2028-03-21)
    runReminderAutomation({ referenceDate: '2028-03-20' });
    runReminderAutomation({ referenceDate: '2028-03-21' });

    const allLogsForDl = db
      .prepare(
        `SELECT rule_key FROM tax_reminder_logs WHERE deadline_id = ? ORDER BY id ASC`
      )
      .all(targetDlId) as Array<{ rule_key: string }>;
    assert.deepEqual(
      allLogsForDl.map((l) => l.rule_key),
      ['BEFORE_7D', 'DUE_DAY', 'OVERDUE']
    );

    // Verify reminder logs API & mark treated
    const logsApi = await apiCall('/api/admin/deadlines/reminder-logs', {
      cookie: adminCookie,
    });
    assert.equal(logsApi.status, 200);
    const firstLog = logsApi.data.items[0];
    assert.ok(firstLog);

    const treatRes = await apiCall(
      `/api/admin/deadlines/reminder-logs/${firstLog.id}/treat`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { isTreated: true },
      }
    );
    assert.equal(treatRes.status, 200);
    assert.equal(treatRes.data.log.isTreated, true);

    // Verify manual API run endpoint works
    const manualRun = await apiCall('/api/admin/deadlines/reminders/run', {
      method: 'POST',
      cookie: adminCookie,
      body: { referenceDate: '2028-03-20' },
    });
    assert.equal(manualRun.status, 200);
    assert.equal(manualRun.data.summary.referenceDate, '2028-03-20');
  });

  it('7. Centre de notifications Admin (liste, lecture unitaire, lecture groupée) & Tableau de bord enrichi', async () => {
    const notifRes = await apiCall('/api/admin/notifications', {
      cookie: adminCookie,
    });
    assert.equal(notifRes.status, 200);
    assert.ok(notifRes.data.items.length >= 3);
    assert.ok(notifRes.data.unreadCount >= 3);

    const firstId = notifRes.data.items[0].id;
    const readOne = await apiCall(`/api/admin/notifications/${firstId}/read`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { isRead: true },
    });
    assert.equal(readOne.status, 200);
    assert.equal(readOne.data.notification.isRead, true);

    const readAll = await apiCall('/api/admin/notifications/read-all', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(readAll.status, 200);
    assert.equal(readAll.data.unreadCount, 0);

    // Dashboard stats enriched
    const dash = await apiCall('/api/admin/dashboard', {
      cookie: adminCookie,
    });
    assert.equal(dash.status, 200);
    assert.ok(dash.data.alerts);
    assert.equal(typeof dash.data.alerts.overdueCount, 'number');
    assert.ok(Array.isArray(dash.data.monthlyDeadlinesTrend));
    assert.equal(dash.data.monthlyDeadlinesTrend.length, 6);
    assert.ok(dash.data.remindersSentCount >= 3);
  });

  it('8. Portail Client (lecture seule, isolation stricte multi-entreprises, masquage notes internes, documents liés & blocage RBAC)', async () => {
    // Upload a TVA document for Company 2 so it links to Company 2's TVA deadline
    const db = getDb();
    db.prepare(
      `INSERT INTO documents (
        company_id, title, category, original_filename, stored_filename, mime_type, file_size
      ) VALUES (?, 'Déclaration TVA Mars 2027', 'Déclarations TVA', 'tva-mars.pdf', 'uuid-tva-mars.pdf', 'application/pdf', 1024)`
    ).run(company2Id);

    // Company 1 sees global + multiDeadlineId (1&2), does NOT see singleDeadlineId (2 only)
    const c1Dl = await apiCall('/api/client/deadlines', {
      cookie: client1Cookie,
    });
    assert.equal(c1Dl.status, 200);
    const c1Ids = c1Dl.data.items.map((d: any) => d.id);
    assert.ok(c1Ids.includes(globalDeadlineId));
    assert.ok(c1Ids.includes(multiDeadlineId));
    assert.ok(!c1Ids.includes(singleDeadlineId));

    // Verify internalNotes is NEVER leaked to Client
    for (const item of c1Dl.data.items) {
      assert.equal(item.internalNotes, undefined);
      assert.equal(
        JSON.stringify(item).includes('CONFIDENTIEL_'),
        false
      );
    }

    // Company 2 sees singleDeadlineId with linkedDocuments containing the TVA PDF
    const c2Dl = await apiCall('/api/client/deadlines', {
      cookie: client2Cookie,
    });
    assert.equal(c2Dl.status, 200);
    const c2Tva = c2Dl.data.items.find((d: any) => d.id === singleDeadlineId);
    assert.ok(c2Tva);
    assert.ok(Array.isArray(c2Tva.linkedDocuments));
    assert.equal(c2Tva.linkedDocuments.length, 1);
    assert.equal(c2Tva.linkedDocuments[0].title, 'Déclaration TVA Mars 2027');

    // Company 3 does NOT see multiDeadlineId (1&2) or singleDeadlineId (2)
    const c3Dl = await apiCall('/api/client/deadlines', {
      cookie: client3Cookie,
    });
    assert.equal(c3Dl.status, 200);
    const c3Ids = c3Dl.data.items.map((d: any) => d.id);
    assert.ok(c3Ids.includes(globalDeadlineId));
    assert.ok(!c3Ids.includes(multiDeadlineId));
    assert.ok(!c3Ids.includes(singleDeadlineId));

    // Client RBAC restrictions (403 on all Admin Phase 6 routes)
    const r1 = await apiCall('/api/admin/deadlines/templates', {
      cookie: client1Cookie,
    });
    const r2 = await apiCall('/api/admin/deadlines/reminders/run', {
      method: 'POST',
      cookie: client1Cookie,
      body: {},
    });
    const r3 = await apiCall('/api/admin/notifications', {
      cookie: client1Cookie,
    });
    const r4 = await apiCall('/api/admin/deadlines/companies-tracking', {
      cookie: client1Cookie,
    });
    assert.equal(r1.status, 403);
    assert.equal(r2.status, 403);
    assert.equal(r3.status, 403);
    assert.equal(r4.status, 403);
  });
});
