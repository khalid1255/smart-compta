import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

interface SeedCategory {
  code: string;
  name: string;
  description: string;
  sortOrder: number;
  services: Array<{ name: string; unitLabel?: string }>;
}

const DEFAULT_SERVICE_CATEGORIES: SeedCategory[] = [
  {
    code: 'COMPTABILITE',
    name: 'COMPTABILITÉ',
    description: 'Travaux comptables courants, révision et arrêtés des comptes.',
    sortOrder: 1,
    services: [
      { name: 'Tenue de comptabilité', unitLabel: 'Mois' },
      { name: 'Saisie comptable', unitLabel: 'Mois' },
      { name: 'Révision comptable', unitLabel: 'Forfait' },
      { name: 'Préparation du bilan', unitLabel: 'Exercice' },
      { name: 'États de synthèse', unitLabel: 'Exercice' },
      { name: 'Travaux de clôture', unitLabel: 'Exercice' },
      { name: 'Autres prestations comptables', unitLabel: 'Forfait' },
    ],
  },
  {
    code: 'FISCALITE',
    name: 'FISCALITÉ',
    description: 'Déclarations fiscales marocaines, réclamations et attestations.',
    sortOrder: 2,
    services: [
      { name: 'Déclaration TVA', unitLabel: 'Déclaration' },
      { name: 'Déclaration IS', unitLabel: 'Exercice' },
      { name: 'Déclaration IR', unitLabel: 'Déclaration' },
      { name: 'Liasse fiscale', unitLabel: 'Exercice' },
      { name: 'Déclarations fiscales diverses', unitLabel: 'Forfait' },
      { name: 'Réclamation fiscale', unitLabel: 'Dossier' },
      { name: 'Demande de remise gracieuse', unitLabel: 'Dossier' },
      { name: 'Attestations fiscales', unitLabel: 'Attestation' },
      { name: 'Autres prestations fiscales', unitLabel: 'Forfait' },
    ],
  },
  {
    code: 'CREATION_SOCIETES',
    name: 'CRÉATION DE SOCIÉTÉS',
    description: 'Accompagnement complet à la constitution et modification de sociétés.',
    sortOrder: 3,
    services: [
      { name: 'Création SARL', unitLabel: 'Dossier' },
      { name: 'Création SARL AU', unitLabel: 'Dossier' },
      { name: 'Rédaction des statuts', unitLabel: 'Acte' },
      { name: 'Constitution du dossier de création', unitLabel: 'Dossier' },
      { name: 'Formalités administratives', unitLabel: 'Forfait' },
      { name: 'Modification de société', unitLabel: 'Dossier' },
      { name: 'Autres prestations de création', unitLabel: 'Forfait' },
    ],
  },
  {
    code: 'JURIDIQUE',
    name: 'JURIDIQUE',
    description: 'Secrétariat juridique, assemblées générales et actes de société.',
    sortOrder: 4,
    services: [
      { name: 'Procès-verbal AGE', unitLabel: 'Acte' },
      { name: 'Procès-verbal AGO', unitLabel: 'Acte' },
      { name: 'Cession de parts sociales', unitLabel: 'Dossier' },
      { name: 'Changement de gérant', unitLabel: 'Dossier' },
      { name: 'Augmentation de capital', unitLabel: 'Dossier' },
      { name: 'Réduction de capital', unitLabel: 'Dossier' },
      { name: 'Transfert de siège social', unitLabel: 'Dossier' },
      { name: 'Modification des statuts', unitLabel: 'Acte' },
      { name: 'Dissolution', unitLabel: 'Dossier' },
      { name: 'Liquidation', unitLabel: 'Dossier' },
      { name: 'Autres actes juridiques', unitLabel: 'Acte' },
    ],
  },
  {
    code: 'ADMINISTRATIF',
    name: 'ADMINISTRATIF',
    description: 'Démarches auprès de la DGI, CNSS et administrations marocaines.',
    sortOrder: 5,
    services: [
      { name: 'Formalités DGI', unitLabel: 'Dossier' },
      { name: 'Formalités CNSS', unitLabel: 'Dossier' },
      { name: 'Radiation de patente', unitLabel: 'Dossier' },
      { name: 'Réactivation fiscale', unitLabel: 'Dossier' },
      { name: 'Réclamations administratives', unitLabel: 'Dossier' },
      { name: 'Attestations administratives', unitLabel: 'Attestation' },
      { name: 'Déclarations diverses', unitLabel: 'Forfait' },
      { name: 'Autres formalités', unitLabel: 'Forfait' },
    ],
  },
  {
    code: 'SOCIAL_PAIE',
    name: 'SOCIAL & PAIE',
    description: 'Gestion mensuelle de la paie, déclarations CNSS et ressources humaines.',
    sortOrder: 6,
    services: [
      { name: 'Gestion de la paie', unitLabel: 'Mois' },
      { name: 'Bulletins de paie', unitLabel: 'Bulletin' },
      { name: 'Déclarations CNSS', unitLabel: 'Mois' },
      { name: 'Gestion du personnel', unitLabel: 'Mois' },
      { name: 'Attestations de travail', unitLabel: 'Attestation' },
      { name: 'Autres prestations sociales', unitLabel: 'Forfait' },
    ],
  },
  {
    code: 'CONSEIL_ACCOMPAGNEMENT',
    name: 'CONSEIL & ACCOMPAGNEMENT',
    description: 'Missions de conseil financier, fiscal et accompagnement stratégique.',
    sortOrder: 7,
    services: [
      { name: 'Conseil comptable', unitLabel: 'Heure' },
      { name: 'Conseil fiscal', unitLabel: 'Heure' },
      { name: 'Accompagnement administratif', unitLabel: 'Forfait' },
      { name: 'Étude financière', unitLabel: 'Mission' },
      { name: 'Business plan', unitLabel: 'Dossier' },
      { name: 'Accompagnement à la création', unitLabel: 'Forfait' },
      { name: 'Autres prestations de conseil', unitLabel: 'Forfait' },
    ],
  },
  {
    code: 'AUTRES_SERVICES',
    name: 'AUTRES SERVICES',
    description: 'Prestations sur mesure et services complémentaires du cabinet.',
    sortOrder: 8,
    services: [],
  },
];

function getTableColumns(db: Database.Database, tableName: string): Set<string> {
  const rows = db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function addColumnIfMissing(
  db: Database.Database,
  tableName: string,
  columnName: string,
  columnDefinition: string
): void {
  const cols = getTableColumns(db, tableName);
  if (!cols.has(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`);
  }
}

export const migration004ServiceCatalogAndQuotations: Migration = {
  version: 4,
  name: '004_service_catalog_and_quotations',
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS service_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS quotation_sequences (
        year INTEGER PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0
      );
    `);

    // Extend service_catalog non-destructively
    addColumnIfMissing(
      db,
      'service_catalog',
      'category_id',
      'INTEGER REFERENCES service_categories(id) ON DELETE SET NULL'
    );
    addColumnIfMissing(
      db,
      'service_catalog',
      'is_archived',
      'INTEGER NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'service_catalog',
      'sort_order',
      'INTEGER NOT NULL DEFAULT 0'
    );

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_service_catalog_category
        ON service_catalog (category_id, is_archived, is_active);
    `);

    // Extend quotations non-destructively
    addColumnIfMissing(
      db,
      'quotations',
      'discount_amount',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotations',
      'taxable_base',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotations',
      'additional_fees',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotations',
      'additional_fees_tva_rate',
      'REAL NOT NULL DEFAULT 20'
    );
    addColumnIfMissing(
      db,
      'quotations',
      'additional_fees_is_tva_exempt',
      'INTEGER NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotations',
      'additional_fees_label',
      'TEXT'
    );
    addColumnIfMissing(db, 'quotations', 'payment_terms', 'TEXT');
    addColumnIfMissing(db, 'quotations', 'conditions', 'TEXT');
    addColumnIfMissing(db, 'quotations', 'client_snapshot_json', 'TEXT');
    addColumnIfMissing(
      db,
      'quotations',
      'created_by_admin_id',
      'INTEGER REFERENCES admins(id) ON DELETE SET NULL'
    );

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_quotations_company_status
        ON quotations (company_id, status);
      CREATE INDEX IF NOT EXISTS idx_quotations_issue_date
        ON quotations (issue_date DESC);
    `);

    // Extend quotation_items non-destructively
    addColumnIfMissing(db, 'quotation_items', 'category_name', 'TEXT');
    addColumnIfMissing(
      db,
      'quotation_items',
      'unit_label',
      "TEXT DEFAULT 'Forfait'"
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'discount_percent',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'tva_rate',
      'REAL NOT NULL DEFAULT 20'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'is_tva_exempt',
      'INTEGER NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'line_ht_before_discount',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'line_discount_amount',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'line_ht',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'line_tva_amount',
      'REAL NOT NULL DEFAULT 0'
    );
    addColumnIfMissing(
      db,
      'quotation_items',
      'line_ttc',
      'REAL NOT NULL DEFAULT 0'
    );

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_quotation_items_quotation
        ON quotation_items (quotation_id, sort_order);
    `);

    // Extend settings for quotation PDF defaults
    addColumnIfMissing(
      db,
      'settings',
      'default_payment_terms',
      "TEXT DEFAULT 'Paiement à 30 jours à compter de la date d’acceptation, par virement bancaire ou chèque.'"
    );
    addColumnIfMissing(
      db,
      'settings',
      'default_conditions',
      "TEXT DEFAULT 'Le présent devis est établi selon les informations transmises par le client. Toute prestation complémentaire non prévue fera l’objet d’un devis rectificatif.'"
    );

    // Seed categories and services WITHOUT inventing or imposing fixed prices (default_price = NULL, pricing_mode = 'MANUAL')
    const insertCategory = db.prepare(`
      INSERT OR IGNORE INTO service_categories (code, name, description, sort_order, is_active)
      VALUES (?, ?, ?, ?, 1)
    `);
    const selectCategoryByCode = db.prepare(`
      SELECT id FROM service_categories WHERE code = ?
    `);
    const findExistingService = db.prepare(`
      SELECT id FROM service_catalog WHERE category_id = ? AND lower(name) = lower(?)
    `);
    const insertService = db.prepare(`
      INSERT INTO service_catalog (
        category_id, name, description, pricing_mode, default_price, unit_label, is_active, is_archived, sort_order
      ) VALUES (?, ?, NULL, 'MANUAL', NULL, ?, 1, 0, ?)
    `);

    for (const cat of DEFAULT_SERVICE_CATEGORIES) {
      insertCategory.run(cat.code, cat.name, cat.description, cat.sortOrder);
      const catRow = selectCategoryByCode.get(cat.code) as
        | { id: number }
        | undefined;
      if (!catRow) continue;

      cat.services.forEach((svc, idx) => {
        const exists = findExistingService.get(catRow.id, svc.name) as
          | { id: number }
          | undefined;
        if (!exists) {
          insertService.run(
            catRow.id,
            svc.name,
            svc.unitLabel || 'Forfait',
            idx + 1
          );
        }
      });
    }
  },
};
