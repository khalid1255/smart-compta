import type { PgMigration } from './001_initial_pg.ts';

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
    description:
      'Accompagnement complet à la constitution et modification de sociétés.',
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
    description:
      'Secrétariat juridique, assemblées générales et actes de société.',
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
    description:
      'Démarches auprès de la DGI, CNSS et administrations marocaines.',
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
    description:
      'Gestion mensuelle de la paie, déclarations CNSS et ressources humaines.',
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
    description:
      'Missions de conseil financier, fiscal et accompagnement stratégique.',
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

export const migration004ServiceCatalogAndQuotationsPg: PgMigration = {
  version: 4,
  name: '004_service_catalog_and_quotations',
  async up(db) {
    await db.execScript(`
      CREATE TABLE IF NOT EXISTS service_categories (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS quotation_sequences (
        year INTEGER PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0
      );

      ALTER TABLE service_catalog ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES service_categories(id) ON DELETE SET NULL;
      ALTER TABLE service_catalog ADD COLUMN IF NOT EXISTS is_archived INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE service_catalog ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

      CREATE INDEX IF NOT EXISTS idx_service_catalog_category
        ON service_catalog (category_id, is_archived, is_active);

      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS taxable_base DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS additional_fees DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS additional_fees_tva_rate DOUBLE PRECISION NOT NULL DEFAULT 20;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS additional_fees_is_tva_exempt INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS additional_fees_label TEXT;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS payment_terms TEXT;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS conditions TEXT;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS client_snapshot_json TEXT;
      ALTER TABLE quotations ADD COLUMN IF NOT EXISTS created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL;

      CREATE INDEX IF NOT EXISTS idx_quotations_company_status
        ON quotations (company_id, status);
      CREATE INDEX IF NOT EXISTS idx_quotations_issue_date
        ON quotations (issue_date DESC);

      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS category_name TEXT;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS unit_label TEXT DEFAULT 'Forfait';
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS discount_percent DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS tva_rate DOUBLE PRECISION NOT NULL DEFAULT 20;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS is_tva_exempt INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS line_ht_before_discount DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS line_discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS line_ht DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS line_tva_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
      ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS line_ttc DOUBLE PRECISION NOT NULL DEFAULT 0;

      CREATE INDEX IF NOT EXISTS idx_quotation_items_quotation
        ON quotation_items (quotation_id, sort_order);

      ALTER TABLE settings ADD COLUMN IF NOT EXISTS default_payment_terms TEXT DEFAULT 'Paiement à 30 jours à compter de la date d’acceptation, par virement bancaire ou chèque.';
      ALTER TABLE settings ADD COLUMN IF NOT EXISTS default_conditions TEXT DEFAULT 'Le présent devis est établi selon les informations transmises par le client. Toute prestation complémentaire non prévue fera l’objet d’un devis rectificatif.';
    `);

    for (const cat of DEFAULT_SERVICE_CATEGORIES) {
      await db.execute(
        `INSERT INTO service_categories (code, name, description, sort_order, is_active)
         VALUES ($1, $2, $3, $4, 1)
         ON CONFLICT (code) DO NOTHING`,
        [cat.code, cat.name, cat.description, cat.sortOrder]
      );
      const catRow = await db.queryOne<{ id: number }>(
        `SELECT id FROM service_categories WHERE code = $1`,
        [cat.code]
      );
      if (!catRow) continue;

      for (let idx = 0; idx < cat.services.length; idx++) {
        const svc = cat.services[idx];
        const exists = await db.queryOne<{ id: number }>(
          `SELECT id FROM service_catalog WHERE category_id = $1 AND LOWER(name) = LOWER($2)`,
          [catRow.id, svc.name]
        );
        if (!exists) {
          await db.execute(
            `INSERT INTO service_catalog (
              category_id, name, description, pricing_mode, default_price, unit_label, is_active, is_archived, sort_order
            ) VALUES ($1, $2, NULL, 'MANUAL', NULL, $3, 1, 0, $4)`,
            [catRow.id, svc.name, svc.unitLabel || 'Forfait', idx + 1]
          );
        }
      }
    }
  },
};
