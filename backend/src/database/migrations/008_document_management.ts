import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

export const GED_INITIAL_CATEGORIES: readonly string[] = [
  'Documents comptables',
  "Factures d'achat",
  'Factures de vente',
  'Relevés bancaires',
  'Déclarations TVA',
  'Déclarations IS',
  'Déclarations IR',
  'Documents CNSS',
  'Bulletins de paie',
  'Documents juridiques',
  'Contrats',
  'Attestations',
  'Documents fiscaux',
  'Autres documents',
];

function getTableColumns(db: Database.Database, tableName: string): Set<string> {
  const rows = db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

export const migration010DocumentManagement: Migration = {
  version: 10,
  name: '010_document_management',
  up(db: Database.Database) {
    // 1. GED Categories & Sub-categories catalog (keeps Phase 3 document_categories intact)
    db.exec(`
      CREATE TABLE IF NOT EXISTS ged_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_id INTEGER REFERENCES ged_categories(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_default INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_ged_categories_unique
        ON ged_categories (COALESCE(parent_id, 0), lower(name));

      CREATE TABLE IF NOT EXISTS document_folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES document_folders(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        folder_type TEXT NOT NULL DEFAULT 'CUSTOM' CHECK (
          folder_type IN ('COMPANY_ROOT', 'YEAR', 'MONTH', 'CATEGORY', 'CUSTOM')
        ),
        year INTEGER,
        month INTEGER CHECK (month IS NULL OR (month >= 1 AND month <= 12)),
        category_name TEXT,
        is_system INTEGER NOT NULL DEFAULT 0,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_doc_folders_unique_sibling
        ON document_folders (company_id, COALESCE(parent_id, 0), lower(name));

      CREATE INDEX IF NOT EXISTS idx_doc_folders_lookup
        ON document_folders (company_id, year, month, category_name);
    `);

    const insertCat = db.prepare(
      `INSERT OR IGNORE INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, ?, 1, 1)`
    );
    GED_INITIAL_CATEGORIES.forEach((name, idx) => {
      insertCat.run(name, idx + 1);
    });

    // 2. Extend existing documents table cleanly without touching existing rows/IDs
    const docCols = getTableColumns(db, 'documents');
    const alterStatements: Array<[string, string]> = [
      [
        'folder_id',
        'ALTER TABLE documents ADD COLUMN folder_id INTEGER REFERENCES document_folders(id) ON DELETE SET NULL',
      ],
      ['year', 'ALTER TABLE documents ADD COLUMN year INTEGER'],
      [
        'month',
        'ALTER TABLE documents ADD COLUMN month INTEGER',
      ],
      [
        'accounting_period',
        'ALTER TABLE documents ADD COLUMN accounting_period TEXT',
      ],
      [
        'tax_deadline_id',
        'ALTER TABLE documents ADD COLUMN tax_deadline_id INTEGER REFERENCES tax_deadlines(id) ON DELETE SET NULL',
      ],
      [
        'invoice_id',
        'ALTER TABLE documents ADD COLUMN invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL',
      ],
      [
        'source_origin',
        "ALTER TABLE documents ADD COLUMN source_origin TEXT NOT NULL DEFAULT 'ADMIN'",
      ],
      [
        'document_status',
        "ALTER TABLE documents ADD COLUMN document_status TEXT NOT NULL DEFAULT 'Validé'",
      ],
      ['client_comment', 'ALTER TABLE documents ADD COLUMN client_comment TEXT'],
      ['internal_notes', 'ALTER TABLE documents ADD COLUMN internal_notes TEXT'],
      [
        'uploaded_by_client_company_id',
        'ALTER TABLE documents ADD COLUMN uploaded_by_client_company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL',
      ],
      [
        'is_archived',
        'ALTER TABLE documents ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0',
      ],
      ['archived_at', 'ALTER TABLE documents ADD COLUMN archived_at TEXT'],
      [
        'archived_by_admin_id',
        'ALTER TABLE documents ADD COLUMN archived_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL',
      ],
    ];

    for (const [col, stmt] of alterStatements) {
      if (!docCols.has(col)) {
        db.exec(stmt);
      }
    }

    db.exec(`
      UPDATE documents
      SET year = COALESCE(year, CAST(strftime('%Y', created_at) AS INTEGER)),
          month = COALESCE(month, CAST(strftime('%m', created_at) AS INTEGER))
      WHERE year IS NULL OR month IS NULL;

      CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id);
      CREATE INDEX IF NOT EXISTS idx_documents_year_month ON documents(company_id, year, month);
      CREATE INDEX IF NOT EXISTS idx_documents_status_archived ON documents(company_id, document_status, is_archived);
      CREATE INDEX IF NOT EXISTS idx_documents_deadline ON documents(tax_deadline_id);
      CREATE INDEX IF NOT EXISTS idx_documents_invoice ON documents(invoice_id);
    `);

    // 3. Tags, Requests, Submissions, Submission History & Document Activity Logs
    db.exec(`
      CREATE TABLE IF NOT EXISTS document_tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_document_tags_unique
        ON document_tags (document_id, lower(tag));

      CREATE INDEX IF NOT EXISTS idx_document_tags_tag
        ON document_tags (lower(tag));

      CREATE TABLE IF NOT EXISTS document_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        category TEXT NOT NULL,
        period_label TEXT,
        due_date TEXT,
        admin_comment TEXT,
        internal_notes TEXT,
        status TEXT NOT NULL DEFAULT 'En attente' CHECK (
          status IN (
            'En attente',
            'Document transmis',
            'En vérification',
            'Accepté',
            'Refusé',
            'En retard',
            'Annulé'
          )
        ),
        satisfied_at TEXT,
        cancelled_at TEXT,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_document_requests_company_status
        ON document_requests (company_id, status, due_date);

      CREATE TABLE IF NOT EXISTS document_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        request_id INTEGER REFERENCES document_requests(id) ON DELETE SET NULL,
        submission_batch_key TEXT,
        category TEXT NOT NULL,
        period_label TEXT,
        client_description TEXT,
        status TEXT NOT NULL DEFAULT 'Envoyé' CHECK (
          status IN (
            'Envoyé',
            'Reçu',
            'En cours de traitement',
            'Validé',
            'Refusé',
            'Document à corriger'
          )
        ),
        admin_comment TEXT,
        internal_notes TEXT,
        reviewed_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_document_submissions_company_status
        ON document_submissions (company_id, status, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_document_submissions_request
        ON document_submissions (request_id);

      CREATE TABLE IF NOT EXISTS document_submission_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        submission_id INTEGER NOT NULL REFERENCES document_submissions(id) ON DELETE CASCADE,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        previous_status TEXT,
        new_status TEXT NOT NULL,
        comment TEXT,
        actor_role TEXT NOT NULL CHECK (actor_role IN ('ADMIN', 'CLIENT', 'SYSTEM')),
        actor_id INTEGER,
        actor_label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_doc_submission_history_sub
        ON document_submission_history (submission_id, id DESC);

      CREATE TABLE IF NOT EXISTS document_activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT,
        is_internal_only INTEGER NOT NULL DEFAULT 0,
        actor_role TEXT NOT NULL CHECK (actor_role IN ('ADMIN', 'CLIENT', 'SYSTEM')),
        actor_id INTEGER,
        actor_label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_document_activity_logs_doc
        ON document_activity_logs (document_id, id DESC);
    `);

    // 4. Extend Phase 6 notifications table non-destructively so document/request alerts live in the single existing notification center
    const notifCols = getTableColumns(db, 'notifications');
    if (!notifCols.has('notification_type')) {
      const hasEventType = notifCols.has('event_type');
      const hasEntityType = notifCols.has('entity_type');
      const hasEntityId = notifCols.has('entity_id');

      db.exec(`
        CREATE TABLE notifications_v10 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recipient_role TEXT NOT NULL DEFAULT 'ADMIN' CHECK (recipient_role IN ('ADMIN', 'CLIENT')),
          company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
          deadline_id INTEGER REFERENCES tax_deadlines(id) ON DELETE CASCADE,
          reminder_log_id INTEGER REFERENCES tax_reminder_logs(id) ON DELETE CASCADE,
          document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
          submission_id INTEGER REFERENCES document_submissions(id) ON DELETE CASCADE,
          request_id INTEGER REFERENCES document_requests(id) ON DELETE CASCADE,
          notification_type TEXT NOT NULL DEFAULT 'TAX_REMINDER',
          event_type TEXT,
          entity_type TEXT,
          entity_id INTEGER,
          event_key TEXT,
          tax_category TEXT,
          severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'URGENT')),
          title TEXT NOT NULL,
          message TEXT NOT NULL,
          is_read INTEGER NOT NULL DEFAULT 0,
          read_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        INSERT INTO notifications_v10 (
          id, recipient_role, company_id, deadline_id, reminder_log_id,
          event_type, entity_type, entity_id,
          tax_category, severity, title, message, is_read, read_at, created_at
        )
        SELECT
          id, recipient_role, company_id, deadline_id, reminder_log_id,
          ${hasEventType ? 'event_type' : 'NULL'},
          ${hasEntityType ? 'entity_type' : 'NULL'},
          ${hasEntityId ? 'entity_id' : 'NULL'},
          tax_category, severity, title, message, is_read, read_at, created_at
        FROM notifications;

        DROP TABLE notifications;
        ALTER TABLE notifications_v10 RENAME TO notifications;

        CREATE INDEX IF NOT EXISTS idx_notifications_unread
          ON notifications (recipient_role, is_read, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_notifications_company_unread
          ON notifications (recipient_role, company_id, is_read, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_notifications_recipient_company
          ON notifications (recipient_role, company_id, is_read, id DESC);

        CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_reminder_unique
          ON notifications (reminder_log_id)
          WHERE reminder_log_id IS NOT NULL;

        CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_event_key_unique
          ON notifications (event_key)
          WHERE event_key IS NOT NULL;
      `);
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_notifications_recipient_company
        ON notifications (recipient_role, company_id, is_read, id DESC);
    `);
  },
};
