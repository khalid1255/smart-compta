import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';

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
  taxCategory: string | null;
  eventType: string | null;
  entityType: string | null;
  entityId: number | null;
  severity: NotificationSeverity;
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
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
  tax_category: string | null;
  event_type: string | null;
  entity_type: string | null;
  entity_id: number | null;
  severity: NotificationSeverity;
  title: string;
  message: string;
  is_read: number;
  read_at: string | null;
  created_at: string;
}

function mapNotificationRow(r: NotificationRow): NotificationDto {
  return {
    id: r.id,
    recipientRole: r.recipient_role,
    companyId: r.company_id,
    companyName: r.company_name,
    deadlineId: r.deadline_id,
    deadlineTitle: r.deadline_title,
    deadlineDueDate: r.deadline_due_date,
    deadlineStatus: r.deadline_status,
    reminderLogId: r.reminder_log_id,
    taxCategory: r.tax_category,
    eventType: r.event_type ?? null,
    entityType: r.entity_type ?? null,
    entityId: r.entity_id ?? null,
    severity: r.severity,
    title: r.title,
    message: r.message,
    isRead: r.is_read === 1,
    readAt: r.read_at,
    createdAt: r.created_at,
  };
}

function getNotificationByIdRaw(id: number): NotificationDto | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT n.id, n.recipient_role, n.company_id, c.company_name,
              n.deadline_id, td.title as deadline_title, td.due_date as deadline_due_date,
              td.status as deadline_status,
              n.reminder_log_id, n.tax_category,
              n.event_type, n.entity_type, n.entity_id,
              n.severity, n.title, n.message, n.is_read, n.read_at, n.created_at
       FROM notifications n
       LEFT JOIN companies c ON c.id = n.company_id
       LEFT JOIN tax_deadlines td ON td.id = n.deadline_id
       WHERE n.id = ?`
    )
    .get(id) as NotificationRow | undefined;
  return row ? mapNotificationRow(row) : null;
}

export function createNotification(params: {
  recipientRole: 'ADMIN' | 'CLIENT';
  companyId?: number | null;
  deadlineId?: number | null;
  taxCategory?: string | null;
  eventType?: string | null;
  entityType?: string | null;
  entityId?: number | null;
  severity?: NotificationSeverity;
  title: string;
  message: string;
}): NotificationDto {
  if (
    params.recipientRole === 'CLIENT' &&
    (!params.companyId || params.companyId <= 0)
  ) {
    throw new Error(
      'Une notification client doit obligatoirement être associée à une entreprise.'
    );
  }

  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO notifications (
        recipient_role, company_id, deadline_id, tax_category,
        event_type, entity_type, entity_id,
        severity, title, message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.recipientRole,
      params.companyId ?? null,
      params.deadlineId ?? null,
      params.taxCategory ?? null,
      params.eventType ?? null,
      params.entityType ?? null,
      params.entityId ?? null,
      params.severity ?? 'INFO',
      params.title.trim(),
      params.message.trim()
    );

  const created = getNotificationByIdRaw(Number(res.lastInsertRowid));
  if (!created) {
    throw new Error('Impossible de relire la notification créée.');
  }
  return created;
}

export function listNotifications(params: {
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  unreadOnly?: boolean;
  category?: string;
  eventType?: string;
  severity?: string;
  limit?: number;
}): NotificationDto[] {
  const db = getDb();
  const role = params.recipientRole || 'ADMIN';

  if (role === 'CLIENT' && (!params.companyId || params.companyId <= 0)) {
    return [];
  }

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

  if (params.eventType && params.eventType !== 'ALL') {
    where.push('n.event_type = ?');
    sqlParams.push(params.eventType);
  }

  if (params.severity && params.severity !== 'ALL') {
    where.push('n.severity = ?');
    sqlParams.push(params.severity);
  }

  const safeLimit = Math.min(Math.max(1, params.limit || 60), 200);
  sqlParams.push(safeLimit);

  const rows = db
    .prepare(
      `SELECT n.id, n.recipient_role, n.company_id, c.company_name,
              n.deadline_id, td.title as deadline_title, td.due_date as deadline_due_date,
              td.status as deadline_status,
              n.reminder_log_id, n.tax_category,
              n.event_type, n.entity_type, n.entity_id,
              n.severity, n.title, n.message, n.is_read, n.read_at, n.created_at
       FROM notifications n
       LEFT JOIN companies c ON c.id = n.company_id
       LEFT JOIN tax_deadlines td ON td.id = n.deadline_id
       WHERE ${where.join(' AND ')}
       ORDER BY n.is_read ASC, n.id DESC
       LIMIT ?`
    )
    .all(...sqlParams) as NotificationRow[];

  return rows.map(mapNotificationRow);
}

export function getUnreadNotificationCount(
  recipientRole: 'ADMIN' | 'CLIENT' = 'ADMIN',
  companyId?: number
): number {
  const db = getDb();
  if (recipientRole === 'CLIENT') {
    if (!companyId || companyId <= 0) return 0;
    const row = db
      .prepare(
        `SELECT COUNT(*) as total FROM notifications
         WHERE recipient_role = 'CLIENT' AND company_id = ? AND is_read = 0`
      )
      .get(companyId) as { total: number };
    return row.total ?? 0;
  }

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

export function markNotificationRead(params: {
  notificationId: number;
  recipientRole?: 'ADMIN' | 'CLIENT';
  companyId?: number;
  isRead?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): NotificationDto | null {
  const db = getDb();
  const role = params.recipientRole || 'ADMIN';
  if (role === 'CLIENT' && (!params.companyId || params.companyId <= 0)) {
    return null;
  }

  const markAsRead = params.isRead !== false ? 1 : 0;
  const res =
    role === 'CLIENT'
      ? db
          .prepare(
            `UPDATE notifications
             SET is_read = ?,
                 read_at = CASE WHEN ? = 1 THEN COALESCE(read_at, datetime('now')) ELSE NULL END
             WHERE id = ? AND recipient_role = 'CLIENT' AND company_id = ?`
          )
          .run(markAsRead, markAsRead, params.notificationId, params.companyId)
      : db
          .prepare(
            `UPDATE notifications
             SET is_read = ?,
                 read_at = CASE WHEN ? = 1 THEN COALESCE(read_at, datetime('now')) ELSE NULL END
             WHERE id = ? AND recipient_role = 'ADMIN'`
          )
          .run(markAsRead, markAsRead, params.notificationId);

  if (res.changes === 0) return null;

  recordAuditLog({
    actorRole: role,
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action:
      role === 'CLIENT'
        ? 'CLIENT_NOTIFICATION_MARK_READ'
        : 'NOTIFICATION_MARK_READ',
    targetType: 'notification',
    targetId: params.notificationId,
    details: { isRead: markAsRead === 1, companyId: params.companyId ?? null },
    ipAddress: params.ipAddress,
  });

  return getNotificationByIdRaw(params.notificationId);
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
  if (role === 'CLIENT' && (!params.companyId || params.companyId <= 0)) {
    return 0;
  }

  const res =
    role === 'CLIENT'
      ? db
          .prepare(
            `UPDATE notifications
             SET is_read = 1,
                 read_at = COALESCE(read_at, datetime('now'))
             WHERE recipient_role = 'CLIENT' AND company_id = ? AND is_read = 0`
          )
          .run(params.companyId)
      : db
          .prepare(
            `UPDATE notifications
             SET is_read = 1,
                 read_at = COALESCE(read_at, datetime('now'))
             WHERE recipient_role = 'ADMIN' AND is_read = 0`
          )
          .run();

  if (res.changes > 0) {
    recordAuditLog({
      actorRole: role,
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action:
        role === 'CLIENT'
          ? 'CLIENT_NOTIFICATIONS_READ_ALL'
          : 'NOTIFICATIONS_READ_ALL',
      targetType: 'notification',
      details: {
        markedCount: res.changes,
        companyId: params.companyId ?? null,
      },
      ipAddress: params.ipAddress,
    });
  }

  return res.changes;
}
