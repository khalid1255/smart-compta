import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

function getTableColumns(db: Database.Database, tableName: string): Set<string> {
  const rows = db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

export const migration012PaymentTrackingEnhancements: Migration = {
  version: 12,
  name: '012_payment_tracking_enhancements',
  up(db: Database.Database) {
    const paymentCols = getTableColumns(db, 'payments');

    if (!paymentCols.has('updated_at')) {
      db.exec('ALTER TABLE payments ADD COLUMN updated_at TEXT;');
    }
    if (!paymentCols.has('corrected_at')) {
      db.exec('ALTER TABLE payments ADD COLUMN corrected_at TEXT;');
    }
    if (!paymentCols.has('last_correction_reason')) {
      db.exec('ALTER TABLE payments ADD COLUMN last_correction_reason TEXT;');
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS payment_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_id INTEGER NOT NULL,
        invoice_id INTEGER NOT NULL,
        company_id INTEGER NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'VOID')),
        amount_cents INTEGER NOT NULL,
        payment_date TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        payment_reference TEXT,
        reason TEXT,
        snapshot_json TEXT,
        actor_id INTEGER,
        actor_label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
        FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_payment_history_payment
        ON payment_history(payment_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_payment_history_company
        ON payment_history(company_id, created_at DESC);

      INSERT INTO payment_history (
        payment_id,
        invoice_id,
        company_id,
        action,
        amount_cents,
        payment_date,
        payment_method,
        payment_reference,
        reason,
        snapshot_json,
        actor_id,
        actor_label,
        created_at
      )
      SELECT
        p.id,
        p.invoice_id,
        p.company_id,
        'CREATE',
        p.amount_cents,
        p.payment_date,
        p.payment_method,
        p.payment_reference,
        NULL,
        NULL,
        p.created_by_admin_id,
        COALESCE((SELECT u.email FROM admins u WHERE u.id = p.created_by_admin_id), 'admin'),
        p.created_at
      FROM payments p
      WHERE NOT EXISTS (
        SELECT 1 FROM payment_history ph
        WHERE ph.payment_id = p.id AND ph.action = 'CREATE'
      );

      INSERT INTO payment_history (
        payment_id,
        invoice_id,
        company_id,
        action,
        amount_cents,
        payment_date,
        payment_method,
        payment_reference,
        reason,
        snapshot_json,
        actor_id,
        actor_label,
        created_at
      )
      SELECT
        p.id,
        p.invoice_id,
        p.company_id,
        'VOID',
        p.amount_cents,
        p.payment_date,
        p.payment_method,
        p.payment_reference,
        p.void_reason,
        NULL,
        p.created_by_admin_id,
        'admin',
        COALESCE(p.voided_at, p.created_at)
      FROM payments p
      WHERE p.is_voided = 1
        AND NOT EXISTS (
          SELECT 1 FROM payment_history ph
          WHERE ph.payment_id = p.id AND ph.action = 'VOID'
        );
    `);
  },
};
