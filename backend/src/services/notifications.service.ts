import { getAsyncDb, getDb } from '../database/connection.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';

export type NotificationSeverity = 'INFO' | 'WARNING' | 'URGENT';

export interface NotificationDto {
  id: number;
  recipientRole: 'ADMIN' | 'CLIENT';
  companyId: number | null;
  companyName: string | null;
  deadlineId: number | null;
  deadlineTitle: string | null;
  deadlineDueDate: string | null;
  deadlineStatus: string | null;
  reminderLogId: number | null;
  documentId: number | null;
  submissionId: number | null;
  requestId: number | null;
  notificationType: string;
  taxCategory: string | null;
  severity: NotificationSeverity;
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface CreateNotificationInput {
  recipientRole: 'ADMIN' | 'CLIENT';
  companyId?: number | null;
  deadlineId?: number | null;
  reminderLogId?: number | null;
  documentId?: number | null;
  submissionId?: number | null;
  requestId?: number | null;
  notificationType: string;
  eventKey?: string | null;
  taxCategory?: string | null;
  severity?: NotificationSeverity;
  title: string;
  message: string;
}

interface NotificationRow {
  id: number;
  recipient_role: 'ADMIN' | 'CLIENT';
  company_id: number | null;
  company_name: string | null;
  deadline_id: number | null;
  deadline_title: string | null;
  deadline_due_date: string | null;
  deadline_status: string | null;
  reminder_log_id: number | null;
  document_id: number | null;
  submission_id: number | null;
  request_id: number | null;
  notification_type: string | null;
  tax_category: string | null;
  severity: NotificationSeverity;
  title: string;
  message: string;
  is_read: number;
  read_at: string | null;
  created_at: string;
}

const INSERT_NOTIFICATION_SQL = `INSERT INTO notifications (
  recipient_role, company_id, deadline_id, reminder_log_id,
  document_id, submission_id, request_id, notification_type,
  event_key, tax_category, severity, title, message
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT DO NOTHING
RETURNING id`;

const INSERT_NOTIFICATION_SYNC_SQL = `INSERT OR IGNORE INTO notifications (
  recipient_role, company_id, deadline_id, reminder_log_id,
  document_id, submission_id, request_id, notification_type,
  event_key, tax_category, severity, title, message
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function buildCreateNotificationParams(input: CreateNotificationInput): unknown[] {
  return [
    input.recipientRole,
    input.companyId ?? null,
    input.deadlineId ?? null,
    input.reminderLogId ?? null,
    input.documentId ?? null,
    input.submissionId ?? null,
    input.requestId ?? null,
    input.notificationType,
    input.eventKey ?? null,
    input.taxCategory ?? null,
    input.severity ?? 'INFO',
    input.title,
    input.message,
  ];
}

function mapNotificationRow(r: NotificationRow): NotificationDto {
  return {
    id: Number(r.id),
    recipientRole: r.recipient_role,
    companyId: r.company_id !== null && r.company_id !== undefined ? Number(r.company_id) : null,
    companyName: r.company_name ?? null,
    deadlineId: r.deadline_id !== null && r.deadline_id !== undefined ? Number(r.deadline_id) : null,
    deadlineTitle: r.deadline_title ?? null,
    deadlineDueDate: r.deadline_due_date ?? null,
    deadlineStatus: r.deadline_status ?? null,
    reminderLogId:
      r.reminder_log_id !== null && r.reminder_log_id !== undefined
        ? Number(r.reminder_log_id)
        : null,
    documentId:
      r.document_id !== null && r.document_id !== undefined ? Number(r.document_id) : null,
    submissionId:
      r.submission_id !== null && r.submission_id !== undefined
        ? Number(r.submission_id)
        : null,
    requestId:
      r.request_id !== null && r.request_id !== undefined ? Number(r.request_id) : null,
    notificationType: r.notification_type || 'TAX_REMINDER',
    taxCategory: r.tax_category ?? null,
    severity: r.severity,
    title: r.title,
    message: r.message,
    isRead: Number(r.is_read) === 1,
    readAt: r.read_at ?? null,
    createdAt: r.created_at,
  };
}

function buildListNotificationsQuery(params: {
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  unreadOnly?: boolean;
  category?: string;
  severity?: string;
  notificationType?: string;
  limit?: number;
}): { sql: string; sqlParams: Array<string | number> } {
  const role = params.recipientRole || 'ADMIN';
  const where: string[] = ['n.recipient_role = ?'];
  const sqlParams: Array<string | number> = [role];

  if (params.companyId && params.companyId > 0) {
    where.push('n.company_id = ?');
    sqlParams.push(params.companyId);
  }

  if (params.unreadOnly) {
    where.push('n.is_read = 0');
  }

  if (params.category && params.category !== 'ALL') {
    where.push('n.tax_category = ?');
    sqlParams.push(params.category);
  }

  if (params.severity && params.severity !== 'ALL') {
    where.push('n.severity = ?');
    sqlParams.push(params.severity);
  }

  if (params.notificationType && params.notificationType !== 'ALL') {
    where.push('n.notification_type = ?');
    sqlParams.push(params.notificationType);
  }

  const safeLimit = Math.min(Math.max(1, params.limit || 60), 200);
  sqlParams.push(safeLimit);

  const sql = `SELECT n.id, n.recipient_role, n.company_id, c.company_name,
          n.deadline_id, td.title as deadline_title, td.due_date as deadline_due_date,
          td.status as deadline_status,
          n.reminder_log_id, n.document_id, n.submission_id, n.request_id,
          n.notification_type, n.tax_category, n.severity,
          n.title, n.message, n.is_read, n.read_at, n.created_at
   FROM notifications n
   LEFT JOIN companies c ON c.id = n.company_id
   LEFT JOIN tax_deadlines td ON td.id = n.deadline_id
   WHERE ${where.join(' AND ')}
   ORDER BY n.is_read ASC, n.id DESC
   LIMIT ?`;

  return { sql, sqlParams };
}

const SELECT_NOTIFICATION_BY_ID_SQL = `SELECT n.id, n.recipient_role, n.company_id, c.company_name,
        n.deadline_id, td.title as deadline_title, td.due_date as deadline_due_date,
        td.status as deadline_status,
        n.reminder_log_id, n.document_id, n.submission_id, n.request_id,
        n.notification_type, n.tax_category, n.severity,
        n.title, n.message, n.is_read, n.read_at, n.created_at
 FROM notifications n
 LEFT JOIN companies c ON c.id = n.company_id
 LEFT JOIN tax_deadlines td ON td.id = n.deadline_id
 WHERE n.id = ? AND n.recipient_role = ?`;

export async function createNotificationAsync(
  input: CreateNotificationInput,
  queryable?: DbQueryable
): Promise<number | null> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const res = await executor.execute(
    INSERT_NOTIFICATION_SQL,
    buildCreateNotificationParams(input)
  );
  return res.rowCount > 0 && res.lastInsertId ? Number(res.lastInsertId) : null;
}

export function createNotification(input: CreateNotificationInput): number | null {
  const db = getDb();
  const res = db
    .prepare(INSERT_NOTIFICATION_SYNC_SQL)
    .run(...buildCreateNotificationParams(input));
  return res.changes > 0 ? Number(res.lastInsertRowid) : null;
}

export async function listNotificationsAsync(
  params: {
    recipientRole?: 'ADMIN' | 'CLIENT';
    companyId?: number;
    unreadOnly?: boolean;
    category?: string;
    severity?: string;
    notificationType?: string;
    limit?: number;
  },
  queryable?: DbQueryable
): Promise<NotificationDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const { sql, sqlParams } = buildListNotificationsQuery(params);
  const rows = await executor.queryAll<NotificationRow>(sql, sqlParams);
  return rows.map(mapNotificationRow);
}

export function listNotifications(params: {
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  unreadOnly?: boolean;
  category?: string;
  severity?: string;
  notificationType?: string;
  limit?: number;
}): NotificationDto[] {
  const db = getDb();
  const { sql, sqlParams } = buildListNotificationsQuery(params);
  const rows = db.prepare(sql).all(...sqlParams) as NotificationRow[];
  return rows.map(mapNotificationRow);
}

export async function getUnreadNotificationCountAsync(
  recipientRole: 'ADMIN' | 'CLIENT' = 'ADMIN',
  companyId?: number,
  queryable?: DbQueryable
): Promise<number> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  if (companyId && companyId > 0) {
    const row = await executor.queryOne<{ total: number }>(
      `SELECT COUNT(*) as total FROM notifications
       WHERE recipient_role = ? AND company_id = ? AND is_read = 0`,
      [recipientRole, companyId]
    );
    return Number(row?.total ?? 0);
  }
  const row = await executor.queryOne<{ total: number }>(
    `SELECT COUNT(*) as total FROM notifications
     WHERE recipient_role = ? AND is_read = 0`,
    [recipientRole]
  );
  return Number(row?.total ?? 0);
}

export function getUnreadNotificationCount(
  recipientRole: 'ADMIN' | 'CLIENT' = 'ADMIN',
  companyId?: number
): number {
  const db = getDb();
  if (companyId && companyId > 0) {
    const row = db
      .prepare(
        `SELECT COUNT(*) as total FROM notifications
         WHERE recipient_role = ? AND company_id = ? AND is_read = 0`
      )
      .get(recipientRole, companyId) as { total: number };
    return row.total ?? 0;
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) as total FROM notifications
       WHERE recipient_role = ? AND is_read = 0`
    )
    .get(recipientRole) as { total: number };
  return row.total ?? 0;
}

export async function markNotificationReadAsync(params: {
  notificationId: number;
  isRead?: boolean;
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<NotificationDto | null> {
  const role = params.recipientRole || 'ADMIN';
  if (role === 'CLIENT' && !params.companyId) {
    return null;
  }

  const db = await getAsyncDb();
  const markAsRead = params.isRead !== false ? 1 : 0;

  const whereParts = ['id = ?', 'recipient_role = ?'];
  const sqlParams: Array<string | number> = [
    markAsRead,
    markAsRead,
    params.notificationId,
    role,
  ];
  if (role === 'CLIENT' && params.companyId) {
    whereParts.push('company_id = ?');
    sqlParams.push(params.companyId);
  }

  return db.transaction(async (tx) => {
    const res = await tx.execute(
      `UPDATE notifications
       SET is_read = ?,
           read_at = CASE WHEN CAST(? AS INTEGER) = 1 THEN COALESCE(read_at, CURRENT_TIMESTAMP) ELSE NULL END
       WHERE ${whereParts.join(' AND ')}`,
      sqlParams
    );

    if (res.rowCount === 0) return null;

    await recordAuditLogAsync(
      {
        actorRole: role,
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'NOTIFICATION_MARK_READ',
        targetType: 'notification',
        targetId: params.notificationId,
        details: { isRead: markAsRead === 1 },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const row =
      role === 'CLIENT' && params.companyId
        ? await tx.queryOne<NotificationRow>(
            `${SELECT_NOTIFICATION_BY_ID_SQL} AND n.company_id = ?`,
            [params.notificationId, role, params.companyId]
          )
        : await tx.queryOne<NotificationRow>(SELECT_NOTIFICATION_BY_ID_SQL, [
            params.notificationId,
            role,
          ]);

    return row ? mapNotificationRow(row) : null;
  });
}

export function markNotificationRead(params: {
  notificationId: number;
  isRead?: boolean;
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): NotificationDto | null {
  const db = getDb();
  const markAsRead = params.isRead !== false ? 1 : 0;
  const role = params.recipientRole || 'ADMIN';

  const whereParts = ['id = ?', 'recipient_role = ?'];
  const sqlParams: Array<string | number> = [
    markAsRead,
    markAsRead,
    params.notificationId,
    role,
  ];
  if (role === 'CLIENT') {
    if (!params.companyId) return null;
    whereParts.push('company_id = ?');
    sqlParams.push(params.companyId);
  }

  const res = db
    .prepare(
      `UPDATE notifications
       SET is_read = ?,
           read_at = CASE WHEN ? = 1 THEN COALESCE(read_at, datetime('now')) ELSE NULL END
       WHERE ${whereParts.join(' AND ')}`
    )
    .run(...sqlParams);

  if (res.changes === 0) return null;

  recordAuditLog({
    actorRole: role,
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'NOTIFICATION_MARK_READ',
    targetType: 'notification',
    targetId: params.notificationId,
    details: { isRead: markAsRead === 1 },
    ipAddress: params.ipAddress,
  });

  const list = listNotifications({
    recipientRole: role,
    companyId: params.companyId,
    limit: 200,
  });
  return list.find((n) => n.id === params.notificationId) || null;
}

export async function markAllNotificationsReadAsync(params: {
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<number> {
  const role = params.recipientRole || 'ADMIN';
  if (role === 'CLIENT' && !params.companyId) {
    return 0;
  }

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const res =
      role === 'CLIENT' && params.companyId
        ? await tx.execute(
            `UPDATE notifications
             SET is_read = 1,
                 read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
             WHERE recipient_role = 'CLIENT' AND company_id = ? AND is_read = 0`,
            [params.companyId]
          )
        : await tx.execute(
            `UPDATE notifications
             SET is_read = 1,
                 read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
             WHERE recipient_role = ? AND is_read = 0`,
            [role]
          );

    if (res.rowCount > 0) {
      await recordAuditLogAsync(
        {
          actorRole: role,
          actorId: params.actorId,
          actorLabel: params.actorLabel,
          action: 'NOTIFICATIONS_READ_ALL',
          targetType: 'notification',
          details: { markedCount: res.rowCount, companyId: params.companyId ?? null },
          ipAddress: params.ipAddress,
        },
        tx
      );
    }

    return res.rowCount;
  });
}

export function markAllNotificationsRead(params: {
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): number {
  const db = getDb();
  const role = params.recipientRole || 'ADMIN';
  let res: { changes: number };

  if (role === 'CLIENT') {
    if (!params.companyId) return 0;
    res = db
      .prepare(
        `UPDATE notifications
         SET is_read = 1,
             read_at = COALESCE(read_at, datetime('now'))
         WHERE recipient_role = 'CLIENT' AND company_id = ? AND is_read = 0`
      )
      .run(params.companyId);
  } else {
    res = db
      .prepare(
        `UPDATE notifications
         SET is_read = 1,
             read_at = COALESCE(read_at, datetime('now'))
         WHERE recipient_role = ? AND is_read = 0`
      )
      .run(role);
  }

  if (res.changes > 0) {
    recordAuditLog({
      actorRole: role,
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'NOTIFICATIONS_READ_ALL',
      targetType: 'notification',
      details: { markedCount: res.changes, companyId: params.companyId ?? null },
      ipAddress: params.ipAddress,
    });
  }

  return res.changes;
}
