import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

export const LEGAL_DOCUMENT_CATEGORIES = [
  'Statuts et modifications',
  'Registre de commerce (RC)',
  'ICE – Taxe professionnelle',
  'PV et AGE',
  'Contrats et baux',
  "Pièces d'identité des associés",
  'Autres documents juridiques',
] as const;

export const migration011LegalDossierGoogleDrive: Migration = {
  version: 11,
  name: '011_legal_dossier_google_drive',
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS google_drive_connections (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        connected_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        google_email TEXT,
        google_display_name TEXT,
        root_folder_id TEXT,
        root_folder_name TEXT,
        encrypted_refresh_token TEXT,
        token_iv TEXT,
        token_auth_tag TEXT,
        scopes TEXT,
        status TEXT NOT NULL DEFAULT 'DISCONNECTED' CHECK (
          status IN ('CONNECTED', 'DISCONNECTED', 'ERROR')
        ),
        connected_at TEXT,
        last_sync_at TEXT,
        last_sync_status TEXT,
        last_sync_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS google_oauth_states (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        state_hash TEXT NOT NULL UNIQUE,
        admin_id INTEGER REFERENCES admins(id) ON DELETE CASCADE,
        session_id INTEGER,
        redirect_uri TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_google_oauth_states_expires
        ON google_oauth_states (expires_at);

      CREATE TABLE IF NOT EXISTS company_legal_aliases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        alias_text TEXT NOT NULL,
        created_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_company_legal_aliases_unique
        ON company_legal_aliases (company_id, lower(alias_text));

      CREATE TABLE IF NOT EXISTS legal_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
        drive_file_id TEXT NOT NULL UNIQUE,
        drive_parent_id TEXT,
        drive_subfolder_name TEXT,
        drive_name TEXT NOT NULL,
        title TEXT NOT NULL,
        legal_category TEXT NOT NULL DEFAULT 'Autres documents juridiques' CHECK (
          legal_category IN (
            'Statuts et modifications',
            'Registre de commerce (RC)',
            'ICE – Taxe professionnelle',
            'PV et AGE',
            'Contrats et baux',
            'Pièces d''identité des associés',
            'Autres documents juridiques'
          )
        ),
        mime_type TEXT NOT NULL,
        file_size INTEGER,
        drive_md5_checksum TEXT,
        drive_modified_time TEXT,
        drive_web_view_link TEXT,
        match_status TEXT NOT NULL DEFAULT 'UNMATCHED' CHECK (
          match_status IN ('MATCHED', 'AMBIGUOUS', 'UNMATCHED', 'MANUAL')
        ),
        match_confidence TEXT NOT NULL DEFAULT 'NONE' CHECK (
          match_confidence IN ('EXACT_FOLDER', 'EXACT_NAME', 'ALIAS', 'MANUAL', 'NONE')
        ),
        matched_company_raw TEXT,
        candidate_company_ids_json TEXT,
        visible_to_client INTEGER NOT NULL DEFAULT 0,
        admin_notes TEXT,
        uploaded_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        is_deleted_on_drive INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        last_synced_at TEXT NOT NULL DEFAULT (datetime('now')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_legal_documents_company_cat
        ON legal_documents (company_id, legal_category, is_archived, is_deleted_on_drive);

      CREATE INDEX IF NOT EXISTS idx_legal_documents_match_status
        ON legal_documents (match_status, is_archived, is_deleted_on_drive);

      CREATE TABLE IF NOT EXISTS legal_sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        triggered_by_admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
        triggered_by_label TEXT NOT NULL,
        root_folder_id TEXT NOT NULL,
        files_scanned INTEGER NOT NULL DEFAULT 0,
        matched_count INTEGER NOT NULL DEFAULT 0,
        ambiguous_count INTEGER NOT NULL DEFAULT 0,
        unmatched_count INTEGER NOT NULL DEFAULT 0,
        missing_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (
          status IN ('RUNNING', 'SUCCESS', 'FAILED')
        ),
        error_message TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        finished_at TEXT
      );
    `);
  },
};
