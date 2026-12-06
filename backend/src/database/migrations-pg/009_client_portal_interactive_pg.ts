import type { PgMigration } from './001_initial_pg.ts';

export const migration009ClientPortalInteractivePg: PgMigration = {
  version: 9,
  name: '009_client_portal_interactive',
  async up(db) {
    await db.execScript(`
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS decision_status TEXT;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS decision_at TIMESTAMPTZ;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS decision_by_company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL;

      ALTER TABLE documents ADD COLUMN IF NOT EXISTS uploaded_by_role TEXT NOT NULL DEFAULT 'ADMIN';
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS uploaded_by_company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL;

      ALTER TABLE notifications ADD COLUMN IF NOT EXISTS event_type TEXT;
      ALTER TABLE notifications ADD COLUMN IF NOT EXISTS entity_type TEXT;
      ALTER TABLE notifications ADD COLUMN IF NOT EXISTS entity_id INTEGER;

      CREATE INDEX IF NOT EXISTS idx_notifications_recipient_company
        ON notifications (recipient_role, company_id, is_read, id DESC);

      CREATE INDEX IF NOT EXISTS idx_documents_uploaded_by
        ON documents (company_id, uploaded_by_role, created_at DESC);
    `);
  },
};
