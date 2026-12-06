import type { PgMigration } from './001_initial_pg.ts';

export const migration002CompanyCityAndArchivePg: PgMigration = {
  version: 2,
  name: '002_company_city_and_archive',
  async up(db) {
    await db.execScript(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS city TEXT;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS is_archived INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

      CREATE INDEX IF NOT EXISTS idx_companies_status_archived
        ON companies (status, is_archived);
    `);
  },
};
