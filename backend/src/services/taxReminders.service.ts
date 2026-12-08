import { getAsyncDb, getDb } from '../database/connection.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import {
  diffDaysIso,
  getCasablancaToday,
  syncOverdueDeadlines,
  syncOverdueDeadlinesAsync,
} from './deadlines.service.ts';
import {
  createNotificationAsync,
  type NotificationSeverity,
} from './notifications.service.ts';

export interface TaxReminderSettingDto {
  id: number;
  ruleKey: string;
  label: string;
  enabled: boolean;
  offsetDays: number;
  categories: string[];
  companyIds: number[];
  channelInternal: boolean;
  channelEmailPrepared: boolean;
  channelWhatsappPrepared: boolean;
  updatedAt: string;
}

export interface TaxReminderLogDto {
  id: number;
  deadlineId: number;
  deadlineTitle: string | null;
  deadlineCategory: string | null;
  deadlineStatus: string | null;
  companyName: string | null;
  ruleKey: string;
  triggerDate: string;
  dueDateSnapshot: string;
  channel: string;
  dispatchStatus: 'DELIVERED' | 'SKIPPED_NOT_CONFIGURED' | 'FAILED';
  isTreated: boolean;
  treatedAt: string | null;
  message: string;
  createdAt: string;
}

export interface ReminderAutomationSummary {
  referenceDate: string;
  overdueTransitioned: number;
  remindersCreated: number;
  notificationsCreated: number;
  skippedDuplicates: number;
  externalChannelsSkipped: number;
}

// In-process concurrency guard so simultaneous boot/cron/API invocations never overlap
let isAutomationRunning = false;

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((v) => String(v).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function parseNumberArray(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    );
  } catch {
    return [];
  }
}

function mapSettingRow(row: {
  id: number;
  rule_key: string;
  label: string;
  enabled: number;
  offset_days: number;
  categories_json: string | null;
  company_ids_json: string | null;
  channel_internal: number;
  channel_email_prepared: number;
  channel_whatsapp_prepared: number;
  updated_at: string;
}): TaxReminderSettingDto {
  return {
    id: Number(row.id),
    ruleKey: row.rule_key,
    label: row.label,
    enabled: Number(row.enabled) === 1,
    offsetDays: Number(row.offset_days),
    categories: parseStringArray(row.categories_json),
    companyIds: parseNumberArray(row.company_ids_json),
    channelInternal: Number(row.channel_internal) === 1,
    channelEmailPrepared: Number(row.channel_email_prepared) === 1,
    channelWhatsappPrepared: Number(row.channel_whatsapp_prepared) === 1,
    updatedAt: row.updated_at,
  };
}

export function listReminderSettings(): TaxReminderSettingDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, rule_key, label, enabled, offset_days, categories_json, company_ids_json,
              channel_internal, channel_email_prepared, channel_whatsapp_prepared, updated_at
       FROM tax_reminder_settings
       ORDER BY offset_days ASC, id ASC`
    )
    .all() as Array<any>;
  return rows.map(mapSettingRow);
}

export async function listReminderSettingsAsync(
  queryable?: DbQueryable
): Promise<TaxReminderSettingDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const rows = await executor.queryAll<any>(
    `SELECT id, rule_key, label, enabled, offset_days, categories_json, company_ids_json,
            channel_internal, channel_email_prepared, channel_whatsapp_prepared, updated_at
     FROM tax_reminder_settings
     ORDER BY offset_days ASC, id ASC`
  );
  return rows.map(mapSettingRow);
}

export function updateReminderSetting(params: {
  ruleKey: string;
  label?: string;
  enabled: boolean;
  offsetDays?: number;
  categories?: string[];
  companyIds?: number[];
  channelInternal?: boolean;
  channelEmailPrepared?: boolean;
  channelWhatsappPrepared?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxReminderSettingDto | null {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM tax_reminder_settings WHERE rule_key = ?')
    .get(params.ruleKey) as any;

  if (!existing) return null;

  const cleanCats = Array.from(
    new Set((params.categories || []).map((c) => c.trim()).filter(Boolean))
  );
  const cleanCompanyIds = Array.from(
    new Set(
      (params.companyIds || []).filter((id) => Number.isInteger(id) && id > 0)
    )
  );

  db.prepare(
    `UPDATE tax_reminder_settings
     SET label = ?,
         enabled = ?,
         offset_days = ?,
         categories_json = ?,
         company_ids_json = ?,
         channel_internal = ?,
         channel_email_prepared = ?,
         channel_whatsapp_prepared = ?,
         updated_at = datetime('now')
     WHERE rule_key = ?`
  ).run(
    params.label?.trim() || existing.label,
    params.enabled ? 1 : 0,
    params.offsetDays !== undefined ? params.offsetDays : existing.offset_days,
    cleanCats.length > 0 ? JSON.stringify(cleanCats) : null,
    cleanCompanyIds.length > 0 ? JSON.stringify(cleanCompanyIds) : null,
    params.channelInternal === false ? 0 : 1,
    params.channelEmailPrepared ? 1 : 0,
    params.channelWhatsappPrepared ? 1 : 0,
    params.ruleKey
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'REMINDER_SETTING_UPDATE',
    targetType: 'tax_reminder_setting',
    targetId: existing.id,
    details: {
      ruleKey: params.ruleKey,
      enabled: params.enabled,
      offsetDays:
        params.offsetDays !== undefined
          ? params.offsetDays
          : existing.offset_days,
    },
    ipAddress: params.ipAddress,
  });

  const updated = db
    .prepare('SELECT * FROM tax_reminder_settings WHERE rule_key = ?')
    .get(params.ruleKey) as any;
  return updated ? mapSettingRow(updated) : null;
}

export async function updateReminderSettingAsync(params: {
  ruleKey: string;
  label?: string;
  enabled: boolean;
  offsetDays?: number;
  categories?: string[];
  companyIds?: number[];
  channelInternal?: boolean;
  channelEmailPrepared?: boolean;
  channelWhatsappPrepared?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxReminderSettingDto | null> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<any>(
      'SELECT * FROM tax_reminder_settings WHERE rule_key = ?',
      [params.ruleKey]
    );

    if (!existing) return null;

    const cleanCats = Array.from(
      new Set((params.categories || []).map((c) => c.trim()).filter(Boolean))
    );
    const cleanCompanyIds = Array.from(
      new Set(
        (params.companyIds || []).filter((id) => Number.isInteger(id) && id > 0)
      )
    );

    await tx.execute(
      `UPDATE tax_reminder_settings
       SET label = ?,
           enabled = ?,
           offset_days = ?,
           categories_json = ?,
           company_ids_json = ?,
           channel_internal = ?,
           channel_email_prepared = ?,
           channel_whatsapp_prepared = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE rule_key = ?`,
      [
        params.label?.trim() || existing.label,
        params.enabled ? 1 : 0,
        params.offsetDays !== undefined
          ? params.offsetDays
          : Number(existing.offset_days),
        cleanCats.length > 0 ? JSON.stringify(cleanCats) : null,
        cleanCompanyIds.length > 0 ? JSON.stringify(cleanCompanyIds) : null,
        params.channelInternal === false ? 0 : 1,
        params.channelEmailPrepared ? 1 : 0,
        params.channelWhatsappPrepared ? 1 : 0,
        params.ruleKey,
      ]
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'REMINDER_SETTING_UPDATE',
        targetType: 'tax_reminder_setting',
        targetId: Number(existing.id),
        details: {
          ruleKey: params.ruleKey,
          enabled: params.enabled,
          offsetDays:
            params.offsetDays !== undefined
              ? params.offsetDays
              : Number(existing.offset_days),
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const updated = await tx.queryOne<any>(
      'SELECT * FROM tax_reminder_settings WHERE rule_key = ?',
      [params.ruleKey]
    );
    return updated ? mapSettingRow(updated) : null;
  });
}

/**
 * Modular stub for future Email / WhatsApp providers.
 * Never claims an external message was sent unless a real provider is configured.
 */
function dispatchPreparedExternalChannel(channel: 'EMAIL' | 'WHATSAPP'): {
  dispatchStatus: 'SKIPPED_NOT_CONFIGURED';
  note: string;
} {
  return {
    dispatchStatus: 'SKIPPED_NOT_CONFIGURED',
    note: `Canal ${channel} préparé mais fournisseur externe non configuré.`,
  };
}

function resolveNotificationSeverity(offsetDays: number): NotificationSeverity {
  if (offsetDays >= 0) return 'URGENT';
  if (offsetDays >= -3) return 'WARNING';
  return 'INFO';
}

function buildReminderTitleAndMessage(params: {
  ruleKey: string;
  offsetDays: number;
  title: string;
  taxCategory: string;
  dueDate: string;
  companyName: string | null;
  isGlobal: boolean;
  targetCount: number;
}): { notifTitle: string; message: string } {
  const scopeLabel = params.companyName
    ? params.companyName
    : params.isGlobal
    ? 'Toutes les entreprises (globale)'
    : params.targetCount > 1
    ? `${params.targetCount} entreprises ciblées`
    : 'Cabinet';

  if (params.offsetDays < 0) {
    const daysLeft = Math.abs(params.offsetDays);
    return {
      notifTitle: `Rappel J-${daysLeft} · ${params.taxCategory}`,
      message: `Échéance « ${params.title} » (${scopeLabel}) prévue le ${params.dueDate} (dans ${daysLeft} jour${
        daysLeft > 1 ? 's' : ''
      }).`,
    };
  }
  if (params.offsetDays === 0) {
    return {
      notifTitle: `Échéance aujourd’hui · ${params.taxCategory}`,
      message: `L’obligation « ${params.title} » (${scopeLabel}) arrive à échéance aujourd’hui (${params.dueDate}).`,
    };
  }
  return {
    notifTitle: `Échéance en retard · ${params.taxCategory}`,
    message: `L’obligation « ${params.title} » (${scopeLabel}) a dépassé la date limite du ${params.dueDate}.`,
  };
}

export function runReminderAutomation(params?: {
  referenceDate?: string;
  actorId?: number | null;
  actorLabel?: string;
  ipAddress?: string | null;
  recordExecutionAudit?: boolean;
}): ReminderAutomationSummary {
  const today = getCasablancaToday(params?.referenceDate);

  if (isAutomationRunning) {
    return {
      referenceDate: today,
      overdueTransitioned: 0,
      remindersCreated: 0,
      notificationsCreated: 0,
      skippedDuplicates: 0,
      externalChannelsSkipped: 0,
    };
  }

  isAutomationRunning = true;
  try {
    const overdueTransitioned = syncOverdueDeadlines(today);
    const db = getDb();

    const rules = listReminderSettings().filter((r) => r.enabled);
    if (rules.length === 0) {
      return {
        referenceDate: today,
        overdueTransitioned,
        remindersCreated: 0,
        notificationsCreated: 0,
        skippedDuplicates: 0,
        externalChannelsSkipped: 0,
      };
    }

    // Never trigger reminders on completed ('Déclarée', 'Payée') or cancelled ('Annulée') deadlines
    const activeDeadlines = db
      .prepare(
        `SELECT td.id, td.company_id, c.company_name, td.is_global,
                td.title, td.tax_category, td.due_date, td.status
         FROM tax_deadlines td
         LEFT JOIN companies c ON c.id = td.company_id
         WHERE td.status IN ('À venir', 'À traiter', 'En cours', 'En retard')`
      )
      .all() as Array<{
      id: number;
      company_id: number | null;
      company_name: string | null;
      is_global: number;
      title: string;
      tax_category: string;
      due_date: string;
      status: string;
    }>;

    const multiTargets = db
      .prepare(`SELECT deadline_id, company_id FROM tax_deadline_companies`)
      .all() as Array<{ deadline_id: number; company_id: number }>;

    const targetMap = new Map<number, number[]>();
    for (const row of multiTargets) {
      const arr = targetMap.get(row.deadline_id) || [];
      arr.push(row.company_id);
      targetMap.set(row.deadline_id, arr);
    }

    let remindersCreated = 0;
    let notificationsCreated = 0;
    let skippedDuplicates = 0;
    let externalChannelsSkipped = 0;

    const insertLog = db.prepare(
      `INSERT OR IGNORE INTO tax_reminder_logs (
        deadline_id, rule_key, trigger_date, due_date_snapshot,
        channel, dispatch_status, message
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    const insertNotif = db.prepare(
      `INSERT OR IGNORE INTO notifications (
        recipient_role, company_id, deadline_id, reminder_log_id,
        tax_category, severity, title, message
      ) VALUES ('ADMIN', ?, ?, ?, ?, ?, ?, ?)`
    );

    db.transaction(() => {
      for (const dl of activeDeadlines) {
        const diffDays = diffDaysIso(today, dl.due_date);
        const dlTargetIds = targetMap.get(dl.id) || [];
        const associatedCompanyIds =
          dl.company_id !== null ? [dl.company_id] : dlTargetIds;

        for (const rule of rules) {
          // Category filter
          if (
            rule.categories.length > 0 &&
            !rule.categories.includes(dl.tax_category)
          ) {
            continue;
          }

          // Company filter (if configured on the rule)
          if (rule.companyIds.length > 0 && dl.is_global === 0) {
            const matchesCompany = associatedCompanyIds.some((cid) =>
              rule.companyIds.includes(cid)
            );
            if (!matchesCompany) continue;
          }

          const shouldTrigger =
            rule.offsetDays <= 0
              ? diffDays === rule.offsetDays
              : diffDays >= rule.offsetDays;

          if (!shouldTrigger) continue;

          const { notifTitle, message } = buildReminderTitleAndMessage({
            ruleKey: rule.ruleKey,
            offsetDays: rule.offsetDays,
            title: dl.title,
            taxCategory: dl.tax_category,
            dueDate: dl.due_date,
            companyName: dl.company_name,
            isGlobal: dl.is_global === 1,
            targetCount: dlTargetIds.length,
          });

          const logRes = insertLog.run(
            dl.id,
            rule.ruleKey,
            today,
            dl.due_date,
            'INTERNAL',
            'DELIVERED',
            message
          );

          if (logRes.changes === 0) {
            skippedDuplicates++;
            continue;
          }

          remindersCreated++;
          const logId = Number(logRes.lastInsertRowid);

          if (rule.channelInternal) {
            const notifRes = insertNotif.run(
              dl.company_id,
              dl.id,
              logId,
              dl.tax_category,
              resolveNotificationSeverity(rule.offsetDays),
              notifTitle,
              message
            );
            if (notifRes.changes > 0) {
              notificationsCreated++;
            }
          }

          if (rule.channelEmailPrepared) {
            dispatchPreparedExternalChannel('EMAIL');
            externalChannelsSkipped++;
          }
          if (rule.channelWhatsappPrepared) {
            dispatchPreparedExternalChannel('WHATSAPP');
            externalChannelsSkipped++;
          }
        }
      }
    })();

    if (
      params?.recordExecutionAudit ||
      remindersCreated > 0 ||
      overdueTransitioned > 0
    ) {
      recordAuditLog({
        actorRole: params?.actorId ? 'ADMIN' : 'SYSTEM',
        actorId: params?.actorId ?? null,
        actorLabel: params?.actorLabel || 'Moteur automatique SMART COMPTA',
        action: 'REMINDER_AUTOMATION_RUN',
        targetType: 'tax_reminder_logs',
        details: {
          referenceDate: today,
          overdueTransitioned,
          remindersCreated,
          notificationsCreated,
        },
        ipAddress: params?.ipAddress ?? null,
      });
    }

    return {
      referenceDate: today,
      overdueTransitioned,
      remindersCreated,
      notificationsCreated,
      skippedDuplicates,
      externalChannelsSkipped,
    };
  } finally {
    isAutomationRunning = false;
  }
}

export async function runReminderAutomationAsync(params?: {
  referenceDate?: string;
  actorId?: number | null;
  actorLabel?: string;
  ipAddress?: string | null;
  recordExecutionAudit?: boolean;
}): Promise<ReminderAutomationSummary> {
  const today = getCasablancaToday(params?.referenceDate);

  if (isAutomationRunning) {
    return {
      referenceDate: today,
      overdueTransitioned: 0,
      remindersCreated: 0,
      notificationsCreated: 0,
      skippedDuplicates: 0,
      externalChannelsSkipped: 0,
    };
  }

  isAutomationRunning = true;
  try {
    const db = await getAsyncDb();
    return await db.transaction(async (tx) => {
      const overdueTransitioned = await syncOverdueDeadlinesAsync(today, tx);
      const rules = (await listReminderSettingsAsync(tx)).filter(
        (r) => r.enabled
      );

      if (rules.length === 0) {
        if (params?.recordExecutionAudit || overdueTransitioned > 0) {
          await recordAuditLogAsync(
            {
              actorRole: params?.actorId ? 'ADMIN' : 'SYSTEM',
              actorId: params?.actorId ?? null,
              actorLabel:
                params?.actorLabel || 'Moteur automatique SMART COMPTA',
              action: 'REMINDER_AUTOMATION_RUN',
              targetType: 'tax_reminder_logs',
              details: {
                referenceDate: today,
                overdueTransitioned,
                remindersCreated: 0,
                notificationsCreated: 0,
              },
              ipAddress: params?.ipAddress ?? null,
            },
            tx
          );
        }
        return {
          referenceDate: today,
          overdueTransitioned,
          remindersCreated: 0,
          notificationsCreated: 0,
          skippedDuplicates: 0,
          externalChannelsSkipped: 0,
        };
      }

      const activeDeadlines = await tx.queryAll<{
        id: number;
        company_id: number | null;
        company_name: string | null;
        is_global: number;
        title: string;
        tax_category: string;
        due_date: string;
        status: string;
      }>(
        `SELECT td.id, td.company_id, c.company_name, td.is_global,
                td.title, td.tax_category, td.due_date, td.status
         FROM tax_deadlines td
         LEFT JOIN companies c ON c.id = td.company_id
         WHERE td.status IN ('À venir', 'À traiter', 'En cours', 'En retard')`
      );

      const multiTargets = await tx.queryAll<{
        deadline_id: number;
        company_id: number;
      }>(`SELECT deadline_id, company_id FROM tax_deadline_companies`);

      const targetMap = new Map<number, number[]>();
      for (const row of multiTargets) {
        const dlId = Number(row.deadline_id);
        const arr = targetMap.get(dlId) || [];
        arr.push(Number(row.company_id));
        targetMap.set(dlId, arr);
      }

      let remindersCreated = 0;
      let notificationsCreated = 0;
      let skippedDuplicates = 0;
      let externalChannelsSkipped = 0;

      for (const dl of activeDeadlines) {
        const dlId = Number(dl.id);
        const dlCompanyId =
          dl.company_id !== null && dl.company_id !== undefined
            ? Number(dl.company_id)
            : null;
        const dlIsGlobal = Number(dl.is_global) === 1;
        const diffDays = diffDaysIso(today, dl.due_date);
        const dlTargetIds = targetMap.get(dlId) || [];
        const associatedCompanyIds =
          dlCompanyId !== null ? [dlCompanyId] : dlTargetIds;

        for (const rule of rules) {
          if (
            rule.categories.length > 0 &&
            !rule.categories.includes(dl.tax_category)
          ) {
            continue;
          }

          if (rule.companyIds.length > 0 && !dlIsGlobal) {
            const matchesCompany = associatedCompanyIds.some((cid) =>
              rule.companyIds.includes(cid)
            );
            if (!matchesCompany) continue;
          }

          const shouldTrigger =
            rule.offsetDays <= 0
              ? diffDays === rule.offsetDays
              : diffDays >= rule.offsetDays;

          if (!shouldTrigger) continue;

          const { notifTitle, message } = buildReminderTitleAndMessage({
            ruleKey: rule.ruleKey,
            offsetDays: rule.offsetDays,
            title: dl.title,
            taxCategory: dl.tax_category,
            dueDate: dl.due_date,
            companyName: dl.company_name,
            isGlobal: dlIsGlobal,
            targetCount: dlTargetIds.length,
          });

          const logRes = await tx.execute(
            `INSERT INTO tax_reminder_logs (
              deadline_id, rule_key, trigger_date, due_date_snapshot,
              channel, dispatch_status, message
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (deadline_id, rule_key, trigger_date) DO NOTHING
            RETURNING id`,
            [
              dlId,
              rule.ruleKey,
              today,
              dl.due_date,
              'INTERNAL',
              'DELIVERED',
              message,
            ]
          );

          if (logRes.rowCount === 0 || !logRes.lastInsertId) {
            skippedDuplicates++;
            continue;
          }

          remindersCreated++;
          const logId = Number(logRes.lastInsertId);

          if (rule.channelInternal) {
            const notifId = await createNotificationAsync(
              {
                recipientRole: 'ADMIN',
                companyId: dlCompanyId,
                deadlineId: dlId,
                reminderLogId: logId,
                notificationType: 'TAX_REMINDER',
                taxCategory: dl.tax_category,
                severity: resolveNotificationSeverity(rule.offsetDays),
                title: notifTitle,
                message,
              },
              tx
            );
            if (notifId !== null) {
              notificationsCreated++;
            }
          }

          if (rule.channelEmailPrepared) {
            dispatchPreparedExternalChannel('EMAIL');
            externalChannelsSkipped++;
          }
          if (rule.channelWhatsappPrepared) {
            dispatchPreparedExternalChannel('WHATSAPP');
            externalChannelsSkipped++;
          }
        }
      }

      if (
        params?.recordExecutionAudit ||
        remindersCreated > 0 ||
        overdueTransitioned > 0
      ) {
        await recordAuditLogAsync(
          {
            actorRole: params?.actorId ? 'ADMIN' : 'SYSTEM',
            actorId: params?.actorId ?? null,
            actorLabel: params?.actorLabel || 'Moteur automatique SMART COMPTA',
            action: 'REMINDER_AUTOMATION_RUN',
            targetType: 'tax_reminder_logs',
            details: {
              referenceDate: today,
              overdueTransitioned,
              remindersCreated,
              notificationsCreated,
            },
            ipAddress: params?.ipAddress ?? null,
          },
          tx
        );
      }

      return {
        referenceDate: today,
        overdueTransitioned,
        remindersCreated,
        notificationsCreated,
        skippedDuplicates,
        externalChannelsSkipped,
      };
    });
  } finally {
    isAutomationRunning = false;
  }
}

export function listReminderLogs(params?: {
  ruleKey?: string;
  isTreated?: 'ALL' | 'TREATED' | 'UNTREATED';
  limit?: number;
}): TaxReminderLogDto[] {
  const db = getDb();
  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params?.ruleKey && params.ruleKey !== 'ALL') {
    where.push('rl.rule_key = ?');
    sqlParams.push(params.ruleKey);
  }
  if (params?.isTreated === 'TREATED') {
    where.push('rl.is_treated = 1');
  } else if (params?.isTreated === 'UNTREATED') {
    where.push('rl.is_treated = 0');
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(1, params?.limit || 100), 300);
  sqlParams.push(safeLimit);

  const rows = db
    .prepare(
      `SELECT rl.*, td.title as deadline_title, td.tax_category as deadline_category,
              td.status as deadline_status, c.company_name
       FROM tax_reminder_logs rl
       LEFT JOIN tax_deadlines td ON td.id = rl.deadline_id
       LEFT JOIN companies c ON c.id = td.company_id
       ${whereSql}
       ORDER BY rl.id DESC
       LIMIT ?`
    )
    .all(...sqlParams) as Array<any>;

  return rows.map((r) => ({
    id: Number(r.id),
    deadlineId: Number(r.deadline_id),
    deadlineTitle: r.deadline_title ?? null,
    deadlineCategory: r.deadline_category ?? null,
    deadlineStatus: r.deadline_status ?? null,
    companyName: r.company_name ?? null,
    ruleKey: r.rule_key,
    triggerDate: r.trigger_date,
    dueDateSnapshot: r.due_date_snapshot,
    channel: r.channel,
    dispatchStatus: r.dispatch_status,
    isTreated: Number(r.is_treated) === 1,
    treatedAt: r.treated_at ?? null,
    message: r.message,
    createdAt: r.created_at,
  }));
}

function mapReminderLogRow(r: any): TaxReminderLogDto {
  return {
    id: Number(r.id),
    deadlineId: Number(r.deadline_id),
    deadlineTitle: r.deadline_title ?? null,
    deadlineCategory: r.deadline_category ?? null,
    deadlineStatus: r.deadline_status ?? null,
    companyName: r.company_name ?? null,
    ruleKey: r.rule_key,
    triggerDate: r.trigger_date,
    dueDateSnapshot: r.due_date_snapshot,
    channel: r.channel,
    dispatchStatus: r.dispatch_status,
    isTreated: Number(r.is_treated) === 1,
    treatedAt: r.treated_at ?? null,
    message: r.message,
    createdAt: r.created_at,
  };
}

export async function listReminderLogsAsync(
  params?: {
    ruleKey?: string;
    isTreated?: 'ALL' | 'TREATED' | 'UNTREATED';
    limit?: number;
  },
  queryable?: DbQueryable
): Promise<TaxReminderLogDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params?.ruleKey && params.ruleKey !== 'ALL') {
    where.push('rl.rule_key = ?');
    sqlParams.push(params.ruleKey);
  }
  if (params?.isTreated === 'TREATED') {
    where.push('rl.is_treated = 1');
  } else if (params?.isTreated === 'UNTREATED') {
    where.push('rl.is_treated = 0');
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(1, params?.limit || 100), 300);
  sqlParams.push(safeLimit);

  const rows = await executor.queryAll<any>(
    `SELECT rl.*, td.title as deadline_title, td.tax_category as deadline_category,
            td.status as deadline_status, c.company_name
     FROM tax_reminder_logs rl
     LEFT JOIN tax_deadlines td ON td.id = rl.deadline_id
     LEFT JOIN companies c ON c.id = td.company_id
     ${whereSql}
     ORDER BY rl.id DESC
     LIMIT ?`,
    sqlParams
  );

  return rows.map(mapReminderLogRow);
}

export function markReminderLogTreated(params: {
  logId: number;
  isTreated: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxReminderLogDto | null {
  const db = getDb();
  const val = params.isTreated ? 1 : 0;
  const res = db
    .prepare(
      `UPDATE tax_reminder_logs
       SET is_treated = ?,
           treated_at = CASE WHEN ? = 1 THEN COALESCE(treated_at, datetime('now')) ELSE NULL END
       WHERE id = ?`
    )
    .run(val, val, params.logId);

  if (res.changes === 0) return null;

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'REMINDER_LOG_TREATED',
    targetType: 'tax_reminder_log',
    targetId: params.logId,
    details: { isTreated: params.isTreated },
    ipAddress: params.ipAddress,
  });

  const logs = listReminderLogs({ limit: 300 });
  return logs.find((l) => l.id === params.logId) || null;
}

export async function markReminderLogTreatedAsync(params: {
  logId: number;
  isTreated: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxReminderLogDto | null> {
  const db = await getAsyncDb();
  const val = params.isTreated ? 1 : 0;

  return db.transaction(async (tx) => {
    const res = await tx.execute(
      `UPDATE tax_reminder_logs
       SET is_treated = ?,
           treated_at = CASE WHEN CAST(? AS INTEGER) = 1 THEN COALESCE(treated_at, CURRENT_TIMESTAMP) ELSE NULL END
       WHERE id = ?`,
      [val, val, params.logId]
    );

    if (res.rowCount === 0) return null;

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'REMINDER_LOG_TREATED',
        targetType: 'tax_reminder_log',
        targetId: params.logId,
        details: { isTreated: params.isTreated },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const row = await tx.queryOne<any>(
      `SELECT rl.*, td.title as deadline_title, td.tax_category as deadline_category,
              td.status as deadline_status, c.company_name
       FROM tax_reminder_logs rl
       LEFT JOIN tax_deadlines td ON td.id = rl.deadline_id
       LEFT JOIN companies c ON c.id = td.company_id
       WHERE rl.id = ?`,
      [params.logId]
    );

    return row ? mapReminderLogRow(row) : null;
  });
}
