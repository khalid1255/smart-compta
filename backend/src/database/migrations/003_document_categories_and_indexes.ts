import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

const DEFAULT_DOCUMENT_CATEGORIES = [
  'Déclarations TVA',
  'Déclarations IS',
  'Déclarations IR',
  'Documents CNSS',
  'Bilans',
  'États financiers',
  'Factures',
  'Contrats',
  'Attestations',
  'Documents juridiques',
  'Autres',
];

export const migration003DocumentCategoriesAndIndexes: Migration = {
  version: 3,
  name: '003_document_categories_and_indexes',
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS document_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_documents_category
        ON documents (category);

      CREATE INDEX IF NOT EXISTS idx_documents_created_at
        ON documents (created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_tax_deadlines_company_status
        ON tax_deadlines (company_id, is_global, status, due_date);
    `);

    const insertCat = db.prepare(
      `INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 1)`
    );
    for (const cat of DEFAULT_DOCUMENT_CATEGORIES) {
      insertCat.run(cat);
    }
  },
};
