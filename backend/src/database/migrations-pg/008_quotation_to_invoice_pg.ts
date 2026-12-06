import type { PgMigration } from './001_initial_pg.ts';

export const migration008QuotationToInvoicePg: PgMigration = {
  version: 8,
  name: '008_quotation_to_invoice',
  async up(db) {
    await db.execScript(`
      ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_quotation_unique
        ON invoices(quotation_id)
        WHERE quotation_id IS NOT NULL;
    `);
  },
};
