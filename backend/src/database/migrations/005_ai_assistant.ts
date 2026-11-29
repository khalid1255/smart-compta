import type Database from 'better-sqlite3';
import type { Migration } from './001_initial.ts';

export const migration005AiAssistant: Migration = {
  version: 5,
  name: '005_ai_assistant',
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        client_access_enabled INTEGER NOT NULL DEFAULT 0,
        max_messages_per_user INTEGER NOT NULL DEFAULT 100,
        max_message_length INTEGER NOT NULL DEFAULT 4000,
        daily_usage_limit INTEGER NOT NULL DEFAULT 30,
        enable_web_search INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      INSERT OR IGNORE INTO ai_settings (
        id,
        client_access_enabled,
        max_messages_per_user,
        max_message_length,
        daily_usage_limit,
        enable_web_search
      ) VALUES (1, 0, 100, 4000, 30, 1);

      CREATE TABLE IF NOT EXISTS ai_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        user_key TEXT NOT NULL,
        user_role TEXT NOT NULL CHECK (user_role IN ('ADMIN', 'CLIENT')),
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        model_used TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (
          (user_role = 'ADMIN' AND company_id IS NULL) OR
          (user_role = 'CLIENT' AND company_id IS NOT NULL)
        )
      );

      CREATE INDEX IF NOT EXISTS idx_ai_conversations_owner
        ON ai_conversations (user_role, user_key, updated_at DESC);

      CREATE TABLE IF NOT EXISTS ai_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        model_used TEXT,
        attachment_name TEXT,
        attachment_mime_type TEXT,
        grounding_sources_json TEXT,
        web_search_used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_ai_messages_conv
        ON ai_messages (conversation_id, id ASC);

      CREATE TABLE IF NOT EXISTS ai_usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_role TEXT NOT NULL CHECK (user_role IN ('ADMIN', 'CLIENT')),
        user_id INTEGER,
        user_key TEXT NOT NULL,
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        usage_date TEXT NOT NULL,
        model_used TEXT NOT NULL,
        has_document INTEGER NOT NULL DEFAULT 0,
        prompt_chars INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_ai_usage_owner_date
        ON ai_usage_events (user_role, user_key, usage_date);
    `);
  },
};
