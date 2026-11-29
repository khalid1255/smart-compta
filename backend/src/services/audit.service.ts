import { getDb } from '../database/connection.ts';

export interface AuditLogInput {
  actorRole: 'ADMIN' | 'CLIENT' | 'SYSTEM';
  actorId?: number | null;
  actorLabel: string;
  action: string;
  targetType?: string | null;
  targetId?: number | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

export interface AuditLogRecord {
  id: number;
  actor_role: string;
  actor_id: number | null;
  actor_label: string;
  action: string;
  target_type: string | null;
  target_id: number | null;
  details_json: string | null;
  ip_address: string | null;
  created_at: string;
}

export function recordAuditLog(input: AuditLogInput): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (
      actor_role, actor_id, actor_label, action, target_type, target_id, details_json, ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.actorRole,
    input.actorId ?? null,
    input.actorLabel,
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    input.details ? JSON.stringify(input.details) : null,
    input.ipAddress ?? null
  );
}

export function getRecentAuditLogs(limit = 20): AuditLogRecord[] {
  const db = getDb();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
  return db
    .prepare(
      `SELECT id, actor_role, actor_id, actor_label, action, target_type, target_id, details_json, ip_address, created_at
       FROM audit_logs
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(safeLimit) as AuditLogRecord[];
}
