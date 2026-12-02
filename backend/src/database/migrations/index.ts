import type Database from 'better-sqlite3';
import { migration001Initial, type Migration } from './001_initial.ts';
import { migration002CompanyCityAndArchive } from './002_company_city_and_archive.ts';
import { migration003DocumentCategoriesAndIndexes } from './003_document_categories_and_indexes.ts';
import { migration004ServiceCatalogAndQuotations } from './004_service_catalog_and_quotations.ts';
import { migration005AiAssistant } from './005_ai_assistant.ts';
import { migration006TaxCalendar } from './006_tax_calendar.ts';
import { migration007FinancialManagement } from './007_financial_management.ts';
import { migration008QuotationToInvoice } from './008_quotation_to_invoice.ts';
import { migration009ClientPortalInteractive } from './009_client_portal_interactive.ts';
import { migration010DocumentManagement } from './008_document_management.ts';
import { migration011LegalDossierGoogleDrive } from './010_legal_dossier_google_drive.ts';
import { migration012PaymentTrackingEnhancements } from './011_payment_tracking_enhancements.ts';

const MIGRATIONS: Migration[] = [
  migration001Initial,
  migration002CompanyCityAndArchive,
  migration003DocumentCategoriesAndIndexes,
  migration004ServiceCatalogAndQuotations,
  migration005AiAssistant,
  migration006TaxCalendar,
  migration007FinancialManagement,
  migration008QuotationToInvoice,
  migration009ClientPortalInteractive,
  migration010DocumentManagement,
  migration011LegalDossierGoogleDrive,
  migration012PaymentTrackingEnhancements,
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const appliedVersions = new Set(appliedRows.map((row) => row.version));

  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    const applyTx = db.transaction(() => {
      migration.up(db);
      db.prepare(
        'INSERT INTO schema_migrations (version, name) VALUES (?, ?)'
      ).run(migration.version, migration.name);
    });

    applyTx();
  }
}
