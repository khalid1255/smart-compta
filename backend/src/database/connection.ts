import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  activateFallbackDataDir,
  getAppConfig,
  hasExistingBusinessData,
  type DbSelectionSource,
} from '../config/env.ts';

let dbInstance: Database.Database | null = null;
let currentDbPath: string | null = null;

export interface DatabaseDiagnostics {
  dbPath: string | null;
  journalMode: string | null;
  selectionSource: DbSelectionSource;
  isFallbackActive: boolean;
}

function openSqliteDatabase(
  targetPath: string,
  documentsDir: string
): Database.Database {
  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(documentsDir, { recursive: true });
  }

  const db = new Database(targetPath);
  try {
    db.pragma('journal_mode = WAL');
  } catch (walErr) {
    const walPath = targetPath === ':memory:' ? '' : `${targetPath}-wal`;
    const hasNonEmptyWal =
      Boolean(walPath) &&
      fs.existsSync(walPath) &&
      fs.statSync(walPath).size > 0;
    if (hasNonEmptyWal) {
      db.close();
      throw walErr;
    }
    db.pragma('journal_mode = DELETE');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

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

  const docsDir =
    targetPath === ':memory:'
      ? config.documentsDir
      : path.join(path.dirname(targetPath), 'documents');

  let db: Database.Database;
  let resolvedPath = targetPath;

  try {
    db = openSqliteDatabase(targetPath, docsDir);
  } catch (err) {
    const canFallback =
      targetPath !== ':memory:' &&
      config.dbSelectionSource === 'default-data-dir' &&
      (!customDbPath || customDbPath === config.dbPath) &&
      !hasExistingBusinessData(targetPath);

    if (!canFallback) {
      throw err;
    }

    const fallbackDir = activateFallbackDataDir();
    const fallbackConfig = getAppConfig();
    resolvedPath = fallbackConfig.dbPath;
    db = openSqliteDatabase(
      resolvedPath,
      path.join(fallbackDir, 'documents')
    );
  }

  dbInstance = db;
  currentDbPath = resolvedPath;
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function getDatabaseDiagnostics(): DatabaseDiagnostics {
  const config = getAppConfig();
  let journalMode: string | null = null;
  if (dbInstance) {
    try {
      journalMode = String(dbInstance.pragma('journal_mode', { simple: true }));
    } catch {
      journalMode = null;
    }
  }
  return {
    dbPath: currentDbPath || config.dbPath,
    journalMode,
    selectionSource: config.dbSelectionSource,
    isFallbackActive: config.isDbFallbackActive,
  };
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Ignore checkpoint error on readonly/memory DB
    }
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}
