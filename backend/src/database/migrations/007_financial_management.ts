import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

export const DEFAULT_EXPENSE_CATEGORIES: readonly string[] = [
  'Loyer',
  'Électricité et eau',
  'Internet et téléphone',
  'Salaires',
  'CNSS',
  'Fournitures de bureau',
  'Matériel informatique',
  'Logiciels et abonnements',
  'Transport',
  'Frais bancaires',
  'Impôts et taxes',
  'Autres dépenses',
];

export const migration007FinancialManagement: Migration = {
  version: 7,
  name: '007_financial_management',
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS financial_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        invoice_prefix TEXT NOT NULL DEFAULT 'FAC',
        invoice_number_padding INTEGER NOT NULL DEFAULT 4,
        receipt_prefix TEXT NOT NULL DEFAULT 'REC',
        fee_report_prefix TEXT NOT NULL DEFAULT 'HON',
        statement_prefix TEXT NOT NULL DEFAULT 'REL',
        bank_name TEXT,
        bank_rib TEXT,
        bank_iban TEXT,
        bank_swift TEXT,
        default_payment_terms TEXT,
        default_pdf_footer TEXT,
        show_bank_details_on_invoice INTEGER NOT NULL DEFAULT 1,
        show_header_on_pdf INTEGER NOT NULL DEFAULT 1,
        currency_display TEXT NOT NULL DEFAULT 'MAD',
        initial_cash_balance_cents INTEGER NOT NULL DEFAULT 0,
        allow_overpayment_with_confirmation INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      INSERT OR IGNORE INTO financial_settings (
        id, invoice_prefix, invoice_number_padding, receipt_prefix,
        fee_report_prefix, statement_prefix, default_payment_terms,
        default_pdf_footer, show_bank_details_on_invoice, show_header_on_pdf,
        currency_display, initial_cash_balance_cents, allow_overpayment_with_confirmation
      ) VALUES (
        1, 'FAC', 4, 'REC', 'HON', 'REL',
        'Règlement à réception ou selon la date d’échéance indiquée.',
        'En cas de retard de paiement, merci de contacter votre gestionnaire de dossier.',
        1, 1, 'MAD', 0, 1
      );

      CREATE TABLE IF NOT EXISTS client_fees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        description TEXT,
        billing_frequency TEXT NOT NULL CHECK (
          billing_frequency IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'PONCTUEL', 'CUSTOM')
        ),
        amount_ht_cents INTEGER NOT NULL CHECK (amount_ht_cents >= 0),
        tva_rate REAL NOT NULL DEFAULT 20 CHECK (tva_rate >= 0 AND tva_rate <= 100),
        is_tva_exempt INTEGER NOT NULL DEFAULT 0,
        start_date TEXT NOT NULL,
        end_date TEXT,
        internal_notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_client_fees_company ON client_fees(company_id, is_active);

      CREATE TABLE IF NOT EXISTS client_fee_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fee_id INTEGER NOT NULL REFERENCES client_fees(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        action TEXT NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'ARCHIVE', 'RESTORE')),
        snapshot_json TEXT NOT NULL,
        changed_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        changed_by_label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_client_fee_history_fee ON client_fee_history(fee_id, id DESC);

      CREATE TABLE IF NOT EXISTS invoice_sequences (
        year INTEGER PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS payment_sequences (
        year INTEGER PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference TEXT NOT NULL UNIQUE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
        status TEXT NOT NULL CHECK (
          status IN (
            'Brouillon',
            'Émise',
            'Envoyée',
            'Partiellement payée',
            'Payée',
            'En retard',
            'Annulée'
          )
        ),
        issue_date TEXT NOT NULL,
        due_date TEXT,
        discount_percent REAL NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
        discount_amount_cents INTEGER NOT NULL DEFAULT 0,
        subtotal_ht_cents INTEGER NOT NULL DEFAULT 0,
        taxable_base_cents INTEGER NOT NULL DEFAULT 0,
        additional_fees_cents INTEGER NOT NULL DEFAULT 0,
        additional_fees_tva_rate REAL NOT NULL DEFAULT 20,
        additional_fees_is_tva_exempt INTEGER NOT NULL DEFAULT 0,
        additional_fees_label TEXT,
        tva_amount_cents INTEGER NOT NULL DEFAULT 0,
        total_ttc_cents INTEGER NOT NULL DEFAULT 0,
        amount_paid_cents INTEGER NOT NULL DEFAULT 0,
        remaining_cents INTEGER NOT NULL DEFAULT 0,
        payment_terms TEXT,
        observations TEXT,
        internal_notes TEXT,
        client_snapshot_json TEXT NOT NULL,
        cancellation_reason TEXT,
        cancelled_at TEXT,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_invoices_company_status ON invoices(company_id, status);
      CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date);
      CREATE INDEX IF NOT EXISTS idx_invoices_due_date ON invoices(due_date);

      CREATE TABLE IF NOT EXISTS invoice_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        fee_id INTEGER REFERENCES client_fees(id) ON DELETE SET NULL,
        label TEXT NOT NULL,
        description TEXT,
        quantity REAL NOT NULL CHECK (quantity > 0),
        unit_label TEXT NOT NULL DEFAULT 'Forfait',
        unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
        discount_percent REAL NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
        tva_rate REAL NOT NULL DEFAULT 20 CHECK (tva_rate >= 0 AND tva_rate <= 100),
        is_tva_exempt INTEGER NOT NULL DEFAULT 0,
        line_ht_before_discount_cents INTEGER NOT NULL DEFAULT 0,
        line_discount_cents INTEGER NOT NULL DEFAULT 0,
        line_ht_cents INTEGER NOT NULL DEFAULT 0,
        line_tva_cents INTEGER NOT NULL DEFAULT 0,
        line_ttc_cents INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 1
      );

      CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id, sort_order);

      CREATE TABLE IF NOT EXISTS invoice_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT,
        actor_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        actor_label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_invoice_history_invoice ON invoice_history(invoice_id, id DESC);

      CREATE TABLE IF NOT EXISTS payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_reference TEXT NOT NULL UNIQUE,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        payment_date TEXT NOT NULL,
        payment_method TEXT NOT NULL CHECK (
          payment_method IN ('Espèces', 'Virement bancaire', 'Chèque', 'Versement', 'Autre')
        ),
        payment_reference TEXT,
        observation TEXT,
        idempotency_key TEXT,
        is_voided INTEGER NOT NULL DEFAULT 0,
        void_reason TEXT,
        voided_at TEXT,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id, is_voided);
      CREATE INDEX IF NOT EXISTS idx_payments_company_date ON payments(company_id, payment_date);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency
        ON payments(idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS payment_reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        reminder_type TEXT NOT NULL CHECK (
          reminder_type IN ('UPCOMING', 'OVERDUE', 'PARTIAL', 'MANUAL')
        ),
        channel TEXT NOT NULL CHECK (
          channel IN ('INTERNAL', 'EMAIL_PREPARED', 'WHATSAPP_PREPARED')
        ),
        prepared_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PREPARED' CHECK (
          status IN ('PREPARED', 'COMPLETED', 'CANCELLED')
        ),
        completed_at TEXT,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_payment_reminders_invoice ON payment_reminders(invoice_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_payment_reminders_company ON payment_reminders(company_id, status);

      CREATE TABLE IF NOT EXISTS expense_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT,
        category_name TEXT NOT NULL,
        description TEXT NOT NULL,
        supplier TEXT,
        reference TEXT,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        expense_date TEXT NOT NULL,
        payment_status TEXT NOT NULL CHECK (payment_status IN ('PAYÉE', 'NON PAYÉE')),
        payment_date TEXT,
        payment_method TEXT CHECK (
          payment_method IS NULL OR
          payment_method IN ('Espèces', 'Virement bancaire', 'Chèque', 'Versement', 'Autre')
        ),
        attachment_original_filename TEXT,
        attachment_stored_filename TEXT,
        attachment_mime_type TEXT,
        attachment_size INTEGER,
        notes TEXT,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_expenses_date_status ON expenses(expense_date, payment_status);
      CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category_id);

      CREATE TABLE IF NOT EXISTS cash_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        movement_type TEXT NOT NULL CHECK (
          movement_type IN ('INFLOW', 'OUTFLOW', 'CORRECTION')
        ),
        direction TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
        source_type TEXT NOT NULL CHECK (
          source_type IN ('PAYMENT', 'EXPENSE', 'MANUAL_ADJUSTMENT')
        ),
        source_id INTEGER,
        company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        movement_date TEXT NOT NULL,
        payment_method TEXT,
        reference TEXT,
        label TEXT NOT NULL,
        notes TEXT,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_cash_movements_date ON cash_movements(movement_date, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_movements_source_unique
        ON cash_movements(source_type, source_id)
        WHERE source_type IN ('PAYMENT', 'EXPENSE') AND source_id IS NOT NULL;
    `);

    const insertCategory = db.prepare(
      'INSERT OR IGNORE INTO expense_categories (name, is_default) VALUES (?, 1)'
    );
    for (const categoryName of DEFAULT_EXPENSE_CATEGORIES) {
      insertCategory.run(categoryName);
    }
  },
};
