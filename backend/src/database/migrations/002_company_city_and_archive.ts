import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

export const migration002CompanyCityAndArchive: Migration = {
  version: 2,
  name: '002_company_city_and_archive',
  up: (db: Database.Database) => {
    const columns = db
      .prepare(`PRAGMA table_info(companies)`)
      .all() as Array<{ name: string }>;
    const existingNames = new Set(columns.map((c) => c.name));

    if (!existingNames.has('city')) {
      db.exec(`ALTER TABLE companies ADD COLUMN city TEXT;`);
    }
    if (!existingNames.has('is_archived')) {
      db.exec(
        `ALTER TABLE companies ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;`
      );
    }
    if (!existingNames.has('archived_at')) {
      db.exec(`ALTER TABLE companies ADD COLUMN archived_at TEXT;`);
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_companies_status_archived
      ON companies (status, is_archived);
    `);
  },
};
