import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getAppConfig } from '../config/env.ts';

let dbInstance: Database.Database | null = null;
let currentDbPath: string | null = null;

export function initDatabase(customDbPath?: string): Database.Database {
  const config = getAppConfig();
  const targetPath = customDbPath || config.dbPath;

  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }

  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }

  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(config.documentsDir, { recursive: true });
  }

  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}
