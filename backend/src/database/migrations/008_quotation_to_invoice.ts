import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

function hasColumn(
  db: Database.Database,
  tableName: string,
  columnName: string
): boolean {
  const rows = db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return rows.some((row) => row.name === columnName);
}

export const migration008QuotationToInvoice: Migration = {
  version: 8,
  name: '008_quotation_to_invoice',
  up(db: Database.Database) {
    if (!hasColumn(db, 'invoices', 'quotation_id')) {
      db.exec(
        'ALTER TABLE invoices ADD COLUMN quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL'
      );
    }

    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_quotation_unique
        ON invoices(quotation_id)
        WHERE quotation_id IS NOT NULL;
    `);
  },
};
