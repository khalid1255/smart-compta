import type Database from 'better-sqlite3';

export interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

export const migration001Initial: Migration = {
  version: 1,
  name: '001_initial_schema',
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        last_login_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS companies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_name TEXT NOT NULL,
        legal_form TEXT NOT NULL DEFAULT 'SARL',
        if_number TEXT NOT NULL UNIQUE,
        ice_number TEXT,
        rc_number TEXT,
        cnss_number TEXT,
        address TEXT,
        phone TEXT,
        email TEXT,
        main_activity TEXT,
        tax_regime TEXT DEFAULT 'Régime du Résultat Net Réel (RNR)',
        accounting_notes TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
        access_code_hash TEXT,
        access_code_updated_at TEXT,
        last_login_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_ice_unique
        ON companies (ice_number)
        WHERE ice_number IS NOT NULL AND trim(ice_number) != '';

      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('ADMIN', 'CLIENT')),
        admin_id INTEGER REFERENCES admins(id) ON DELETE CASCADE,
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        ip_address TEXT,
        user_agent TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (
          (role = 'ADMIN' AND company_id IS NULL) OR
          (role = 'CLIENT' AND company_id IS NOT NULL AND admin_id IS NULL)
        )
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_role TEXT NOT NULL,
        actor_id INTEGER,
        actor_label TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id INTEGER,
        details_json TEXT,
        ip_address TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);

      CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT,
        original_filename TEXT NOT NULL,
        stored_filename TEXT NOT NULL UNIQUE,
        mime_type TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        uploaded_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_documents_company_id ON documents (company_id);

      CREATE TABLE IF NOT EXISTS tax_deadlines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        is_global INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        tax_category TEXT NOT NULL,
        description TEXT,
        due_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'À venir' CHECK (status IN ('À venir', 'En cours', 'Déclarée', 'Payée', 'En retard')),
        source_type TEXT NOT NULL DEFAULT 'CUSTOM' CHECK (source_type IN ('OFFICIAL', 'CUSTOM')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_tax_deadlines_due_date ON tax_deadlines (due_date);

      CREATE TABLE IF NOT EXISTS service_catalog (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        pricing_mode TEXT NOT NULL DEFAULT 'MANUAL' CHECK (pricing_mode IN ('FIXED', 'VARIABLE', 'MANUAL', 'ON_REQUEST')),
        default_price REAL,
        unit_label TEXT DEFAULT 'Forfait',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS quotations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference TEXT NOT NULL UNIQUE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'Brouillon' CHECK (status IN ('Brouillon', 'Envoyé', 'Accepté', 'Refusé', 'Expiré')),
        issue_date TEXT NOT NULL,
        valid_until TEXT,
        discount_percent REAL NOT NULL DEFAULT 0,
        subtotal_ht REAL NOT NULL DEFAULT 0,
        tva_rate REAL NOT NULL DEFAULT 20,
        tva_amount REAL NOT NULL DEFAULT 0,
        total_ttc REAL NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS quotation_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
        service_id INTEGER REFERENCES service_catalog(id) ON DELETE SET NULL,
        label TEXT NOT NULL,
        description TEXT,
        quantity REAL NOT NULL DEFAULT 1,
        pricing_mode TEXT NOT NULL DEFAULT 'MANUAL' CHECK (pricing_mode IN ('FIXED', 'VARIABLE', 'MANUAL', 'ON_REQUEST')),
        unit_price REAL,
        line_total REAL NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        due_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED')),
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        cabinet_name TEXT NOT NULL DEFAULT 'SMART COMPTA',
        legal_notice TEXT,
        logo_url TEXT,
        address TEXT,
        phone TEXT,
        email TEXT,
        city TEXT DEFAULT 'Casablanca',
        if_number TEXT,
        ice_number TEXT,
        rc_number TEXT,
        currency TEXT NOT NULL DEFAULT 'MAD',
        timezone TEXT NOT NULL DEFAULT 'Africa/Casablanca',
        default_tva_rate REAL NOT NULL DEFAULT 20,
        quotation_prefix TEXT NOT NULL DEFAULT 'DEV',
        quotation_validity_days INTEGER NOT NULL DEFAULT 30,
        session_ttl_hours INTEGER NOT NULL DEFAULT 12,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      INSERT OR IGNORE INTO settings (id, cabinet_name, currency, timezone)
      VALUES (1, 'SMART COMPTA', 'MAD', 'Africa/Casablanca');
    `);
  },
};
