import type { DbAdapter } from '../types.ts';
import { migration001InitialPg, type PgMigration } from './001_initial_pg.ts';
import { migration002CompanyCityAndArchivePg } from './002_company_city_and_archive_pg.ts';
import { migration003DocumentCategoriesAndIndexesPg } from './003_document_categories_and_indexes_pg.ts';
import { migration004ServiceCatalogAndQuotationsPg } from './004_service_catalog_and_quotations_pg.ts';
import { migration005LegacySlotPg } from './005_legacy_slot_pg.ts';
import { migration006TaxCalendarPg } from './006_tax_calendar_pg.ts';
import { migration007FinancialManagementPg } from './007_financial_management_pg.ts';
import { migration008QuotationToInvoicePg } from './008_quotation_to_invoice_pg.ts';
import { migration009ClientPortalInteractivePg } from './009_client_portal_interactive_pg.ts';
import { migration010DocumentManagementPg } from './010_document_management_pg.ts';
import { migration011LegalDossierGoogleDrivePg } from './011_legal_dossier_google_drive_pg.ts';
import { migration012PaymentTrackingEnhancementsPg } from './012_payment_tracking_enhancements_pg.ts';

export const PG_MIGRATIONS: readonly PgMigration[] = [
  migration001InitialPg,
  migration002CompanyCityAndArchivePg,
  migration003DocumentCategoriesAndIndexesPg,
  migration004ServiceCatalogAndQuotationsPg,
  migration005LegacySlotPg,
  migration006TaxCalendarPg,
  migration007FinancialManagementPg,
  migration008QuotationToInvoicePg,
  migration009ClientPortalInteractivePg,
  migration010DocumentManagementPg,
  migration011LegalDossierGoogleDrivePg,
  migration012PaymentTrackingEnhancementsPg,
];

export interface RunPgMigrationsResult {
  appliedVersions: number[];
  totalMigrations: number;
}

export async function runPgMigrations(
  db: DbAdapter
): Promise<RunPgMigrationsResult> {
  if (db.engine !== 'postgres') {
    throw new Error(
      `runPgMigrations attend un adaptateur PostgreSQL (reçu: ${db.engine}).`
    );
  }

  await db.execScript(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const appliedRows = await db.queryAll<{ version: number }>(
    `SELECT version FROM schema_migrations`
  );
  const appliedVersions = new Set(appliedRows.map((row) => Number(row.version)));
  const newlyApplied: number[] = [];

  for (const migration of PG_MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    await db.transaction(async (tx) => {
      await migration.up(tx);
      await tx.execute(
        `INSERT INTO schema_migrations (version, name) VALUES ($1, $2)`,
        [migration.version, migration.name]
      );
    });

    newlyApplied.push(migration.version);
  }

  return {
    appliedVersions: newlyApplied,
    totalMigrations: PG_MIGRATIONS.length,
  };
}
