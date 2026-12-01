import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

function hasColumn(
  db: Database.Database,
  tableName: string,
  columnName: string
): boolean {
  const cols = db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return cols.some((c) => c.name === columnName);
}

export const migration009ClientPortalInteractive: Migration = {
  version: 9,
  name: '009_client_portal_interactive',
  up: (db: Database.Database) => {
    // 1. Quotations: record client decision metadata
    if (!hasColumn(db, 'quotations', 'decision_status')) {
      db.exec(`ALTER TABLE quotations ADD COLUMN decision_status TEXT;`);
    }
    if (!hasColumn(db, 'quotations', 'decision_at')) {
      db.exec(`ALTER TABLE quotations ADD COLUMN decision_at TEXT;`);
    }
    if (!hasColumn(db, 'quotations', 'decision_by_company_id')) {
      db.exec(
        `ALTER TABLE quotations ADD COLUMN decision_by_company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL;`
      );
    }

    // 2. Documents: distinguish admin vs client uploader while preserving existing admin rows
    if (!hasColumn(db, 'documents', 'uploaded_by_role')) {
      db.exec(
        `ALTER TABLE documents ADD COLUMN uploaded_by_role TEXT NOT NULL DEFAULT 'ADMIN';`
      );
    }
    if (!hasColumn(db, 'documents', 'uploaded_by_company_id')) {
      db.exec(
        `ALTER TABLE documents ADD COLUMN uploaded_by_company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL;`
      );
    }

    // 3. Notifications: event type & entity linkage for client & admin workflows
    if (!hasColumn(db, 'notifications', 'event_type')) {
      db.exec(`ALTER TABLE notifications ADD COLUMN event_type TEXT;`);
    }
    if (!hasColumn(db, 'notifications', 'entity_type')) {
      db.exec(`ALTER TABLE notifications ADD COLUMN entity_type TEXT;`);
    }
    if (!hasColumn(db, 'notifications', 'entity_id')) {
      db.exec(`ALTER TABLE notifications ADD COLUMN entity_id INTEGER;`);
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_notifications_recipient_company
        ON notifications (recipient_role, company_id, is_read, id DESC);

      CREATE INDEX IF NOT EXISTS idx_documents_uploaded_by
        ON documents (company_id, uploaded_by_role, created_at DESC);
    `);
  },
};
