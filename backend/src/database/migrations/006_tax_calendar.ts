import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

export const migration006TaxCalendar: Migration = {
  version: 6,
  name: '006_tax_calendar',
  up: (db: Database.Database) => {
    // 1. Upgrade tax_deadlines table safely while preserving all existing Phase 1-5 records & IDs
    db.exec(`
      CREATE TABLE tax_deadlines_v6 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        is_global INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        tax_category TEXT NOT NULL,
        description TEXT,
        due_date TEXT NOT NULL,
        period_label TEXT,
        responsible_person TEXT,
        internal_notes TEXT,
        declared_at TEXT,
        paid_at TEXT,
        declaration_reference TEXT,
        payment_reference TEXT,
        template_id INTEGER,
        recurrence_key TEXT,
        status TEXT NOT NULL DEFAULT 'À venir' CHECK (
          status IN ('À venir', 'À traiter', 'En cours', 'Déclarée', 'Payée', 'En retard', 'Annulée')
        ),
        source_type TEXT NOT NULL DEFAULT 'CUSTOM' CHECK (source_type IN ('OFFICIAL', 'CUSTOM')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      INSERT INTO tax_deadlines_v6 (
        id, company_id, is_global, title, tax_category, description,
        due_date, status, source_type, created_at, updated_at
      )
      SELECT
        id, company_id, is_global, title, tax_category, description,
        due_date, status, source_type, created_at, updated_at
      FROM tax_deadlines;

      DROP TABLE tax_deadlines;
      ALTER TABLE tax_deadlines_v6 RENAME TO tax_deadlines;

      CREATE INDEX IF NOT EXISTS idx_tax_deadlines_due_date
        ON tax_deadlines (due_date);

      CREATE INDEX IF NOT EXISTS idx_tax_deadlines_company_status
        ON tax_deadlines (company_id, is_global, status, due_date);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_deadlines_recurrence_key
        ON tax_deadlines (recurrence_key)
        WHERE recurrence_key IS NOT NULL;

      -- 2. Templates for recurring obligations
      CREATE TABLE IF NOT EXISTS tax_calendar_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        tax_category TEXT NOT NULL,
        description TEXT,
        frequency TEXT NOT NULL CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')),
        custom_interval_days INTEGER,
        due_day INTEGER NOT NULL DEFAULT 20 CHECK (due_day >= 1 AND due_day <= 31),
        start_date TEXT NOT NULL,
        end_date TEXT,
        scope_type TEXT NOT NULL DEFAULT 'GLOBAL' CHECK (scope_type IN ('GLOBAL', 'MULTI_COMPANY', 'SINGLE_COMPANY')),
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        target_company_ids_json TEXT,
        responsible_person TEXT,
        default_status TEXT NOT NULL DEFAULT 'À venir' CHECK (default_status IN ('À venir', 'À traiter')),
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      -- 3. Junction table for multi-company deadlines
      CREATE TABLE IF NOT EXISTS tax_deadline_companies (
        deadline_id INTEGER NOT NULL REFERENCES tax_deadlines(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        PRIMARY KEY (deadline_id, company_id)
      );

      CREATE INDEX IF NOT EXISTS idx_tax_deadline_companies_company
        ON tax_deadline_companies (company_id);

      -- 4. Reminder rules configuration
      CREATE TABLE IF NOT EXISTS tax_reminder_settings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rule_key TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        offset_days INTEGER NOT NULL,
        categories_json TEXT,
        company_ids_json TEXT,
        channel_internal INTEGER NOT NULL DEFAULT 1,
        channel_email_prepared INTEGER NOT NULL DEFAULT 0,
        channel_whatsapp_prepared INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      -- 5. Reminder execution logs (strict idempotency against duplicates)
      CREATE TABLE IF NOT EXISTS tax_reminder_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deadline_id INTEGER NOT NULL REFERENCES tax_deadlines(id) ON DELETE CASCADE,
        rule_key TEXT NOT NULL,
        trigger_date TEXT NOT NULL,
        due_date_snapshot TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'INTERNAL',
        dispatch_status TEXT NOT NULL DEFAULT 'DELIVERED' CHECK (dispatch_status IN ('DELIVERED', 'SKIPPED_NOT_CONFIGURED', 'FAILED')),
        is_treated INTEGER NOT NULL DEFAULT 0,
        treated_at TEXT,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_reminder_logs_unique
        ON tax_reminder_logs (deadline_id, rule_key, trigger_date);

      CREATE INDEX IF NOT EXISTS idx_tax_reminder_logs_created
        ON tax_reminder_logs (created_at DESC);

      -- 6. Internal Notification Center
      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_role TEXT NOT NULL DEFAULT 'ADMIN' CHECK (recipient_role IN ('ADMIN', 'CLIENT')),
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        deadline_id INTEGER REFERENCES tax_deadlines(id) ON DELETE CASCADE,
        reminder_log_id INTEGER REFERENCES tax_reminder_logs(id) ON DELETE CASCADE,
        tax_category TEXT,
        severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'URGENT')),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        read_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_notifications_unread
        ON notifications (recipient_role, is_read, created_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_reminder_unique
        ON notifications (reminder_log_id)
        WHERE reminder_log_id IS NOT NULL;

      -- 7. Compatibility view exposing tax_calendar_events over tax_deadlines
      CREATE VIEW IF NOT EXISTS tax_calendar_events AS
      SELECT * FROM tax_deadlines;
    `);

    // Seed default configurable reminder rules
    const insertRule = db.prepare(`
      INSERT OR IGNORE INTO tax_reminder_settings (
        rule_key, label, enabled, offset_days, channel_internal, channel_email_prepared, channel_whatsapp_prepared
      ) VALUES (?, ?, ?, ?, 1, 0, 0)
    `);

    insertRule.run('BEFORE_7D', '7 jours avant l’échéance', 1, -7);
    insertRule.run('BEFORE_3D', '3 jours avant l’échéance', 1, -3);
    insertRule.run('BEFORE_1D', '1 jour avant l’échéance', 1, -1);
    insertRule.run('DUE_DAY', 'Le jour de l’échéance', 1, 0);
    insertRule.run('OVERDUE', 'Après dépassement de la date limite', 1, 1);
  },
};
