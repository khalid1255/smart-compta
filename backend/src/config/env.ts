import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

export type DbSelectionSource =
  | 'explicit-db-path'
  | 'explicit-data-dir'
  | 'default-data-dir'
  | 'temp-fallback';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  dataDir: string;
  dbPath: string;
  documentsDir: string;
  backupsDir: string;
  dbSelectionSource: DbSelectionSource;
  isDbFallbackActive: boolean;
  sessionCookieName: string;
  sessionTtlHours: number;
  bcryptRounds: number;
  timezone: string;
  adminEmailEnv: string;
  adminPasswordEnv: string;
  appUrl: string;
  maxUploadSizeBytes: number;
  geminiApiKey: string;
  geminiModel: string;
}

let forcedFallbackDataDir: string | null = null;
let cachedDefaultDataDir: {
  cwd: string;
  dataDir: string;
  source: 'default-data-dir' | 'temp-fallback';
} | null = null;

export function getFallbackDataDir(): string {
  const uid =
    typeof process.getuid === 'function' ? String(process.getuid()) : 'app';
  return path.join(os.tmpdir(), `smart-compta-data-${uid}`);
}

export function activateFallbackDataDir(): string {
  forcedFallbackDataDir = getFallbackDataDir();
  cachedDefaultDataDir = null;
  return forcedFallbackDataDir;
}

export function resetCachedDbResolution(): void {
  forcedFallbackDataDir = null;
  cachedDefaultDataDir = null;
}

function isWritableDir(dir: string): boolean {
  try {
    if (fs.existsSync(dir)) {
      fs.accessSync(
        dir,
        fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK
      );
      const probe = path.join(
        dir,
        `.sc-write-probe-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
      );
      fs.writeFileSync(probe, '');
      fs.unlinkSync(probe);
    } else {
      let current = path.dirname(dir);
      while (!fs.existsSync(current)) {
        const next = path.dirname(current);
        if (next === current) break;
        current = next;
      }
      fs.accessSync(
        current,
        fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK
      );
    }
    return true;
  } catch {
    return false;
  }
}

function isWritableDirAndDb(dir: string, dbFile: string): boolean {
  try {
    if (!isWritableDir(dir)) {
      return false;
    }
    const docsDir = path.join(dir, 'documents');
    if (fs.existsSync(docsDir) && !isWritableDir(docsDir)) {
      return false;
    }
    for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
      if (fs.existsSync(file)) {
        fs.accessSync(file, fs.constants.R_OK | fs.constants.W_OK);
      }
    }
    return true;
  } catch {
    return false;
  }
}

const BUSINESS_DATA_TABLES = [
  'admins',
  'companies',
  'documents',
  'tax_deadlines',
  'tax_calendar_templates',
  'quotations',
  'invoices',
  'payments',
  'expenses',
  'cash_movements',
  'ai_conversations',
  'notifications',
] as const;

export function hasExistingBusinessData(dbFile: string): boolean {
  if (!fs.existsSync(dbFile)) {
    return false;
  }

  let db: Database.Database | null = null;
  try {
    db = new Database(dbFile, { readonly: true, fileMustExist: true });
    for (const table of BUSINESS_DATA_TABLES) {
      const exists = db
        .prepare(
          `SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = ?`
        )
        .get(table) as { ok: number } | undefined;
      if (!exists) continue;
      const row = db
        .prepare(`SELECT COUNT(*) as count FROM "${table}"`)
        .get() as { count: number };
      if ((row?.count ?? 0) > 0) {
        return true;
      }
    }
    return false;
  } catch {
    // If an existing database or its active WAL cannot be safely inspected
    // read-only, refuse silent fallback so potential business data is never hidden.
    const walFile = `${dbFile}-wal`;
    if (fs.existsSync(walFile)) {
      try {
        return fs.statSync(walFile).size > 0;
      } catch {
        return true;
      }
    }
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors on readonly check
      }
    }
  }
}

export function getAppConfig(): AppConfig {
  const envDataDir = (process.env.DATA_DIR || '').trim();
  const envDbPath = (process.env.DB_PATH || '').trim();
  const cwd = process.cwd();
  const defaultDataDir = path.resolve(cwd, './data');

  let dataDir: string;
  let dbSelectionSource: DbSelectionSource;

  if (envDbPath) {
    const resolvedDb = path.resolve(cwd, envDbPath);
    dataDir = envDataDir
      ? path.resolve(cwd, envDataDir)
      : path.dirname(resolvedDb);
    dbSelectionSource = 'explicit-db-path';
  } else if (envDataDir) {
    dataDir = path.resolve(cwd, envDataDir);
    dbSelectionSource = 'explicit-data-dir';
  } else if (forcedFallbackDataDir) {
    dataDir = forcedFallbackDataDir;
    dbSelectionSource = 'temp-fallback';
  } else if (cachedDefaultDataDir && cachedDefaultDataDir.cwd === cwd) {
    dataDir = cachedDefaultDataDir.dataDir;
    dbSelectionSource = cachedDefaultDataDir.source;
  } else {
    const defaultDbFile = path.join(defaultDataDir, 'smart_compta.sqlite');
    if (isWritableDirAndDb(defaultDataDir, defaultDbFile)) {
      dataDir = defaultDataDir;
      dbSelectionSource = 'default-data-dir';
    } else if (hasExistingBusinessData(defaultDbFile)) {
      throw new Error(
        `Base de données existante non accessible en écriture (${defaultDbFile}). Bascule temporaire bloquée pour préserver les données métier.`
      );
    } else {
      dataDir = getFallbackDataDir();
      dbSelectionSource = 'temp-fallback';
    }
    cachedDefaultDataDir = { cwd, dataDir, source: dbSelectionSource };
  }

  const dbPath = envDbPath
    ? path.resolve(cwd, envDbPath)
    : path.join(dataDir, 'smart_compta.sqlite');
  const documentsDir = path.join(path.dirname(dbPath), 'documents');
  const envBackupDir = (process.env.BACKUP_DIR || '').trim();
  const backupsDir = envBackupDir
    ? path.resolve(cwd, envBackupDir)
    : path.join(path.dirname(dbPath), 'backups');
  const maxMb = Math.max(1, Number(process.env.MAX_UPLOAD_SIZE_MB || 10));

  const rawGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const geminiApiKey =
    rawGeminiKey === 'MY_GEMINI_API_KEY' ? '' : rawGeminiKey;
  const geminiModel =
    (process.env.GEMINI_MODEL || '').trim() || 'gemini-4-hydrogen';

  const port =
    process.env.NGINX_PORT || process.env.NODE_ENV !== 'production'
      ? Number(process.env.DEFAULT_APP_PORT || 3000)
      : Number(process.env.PORT || process.env.DEFAULT_APP_PORT || 3000);

  return {
    port,
    nodeEnv: process.env.NODE_ENV || 'development',
    dataDir,
    dbPath,
    documentsDir,
    backupsDir,
    dbSelectionSource,
    isDbFallbackActive: dbSelectionSource === 'temp-fallback',
    sessionCookieName: 'smart_compta_session',
    sessionTtlHours: Math.max(1, Number(process.env.SESSION_TTL_HOURS || 12)),
    bcryptRounds: process.env.NODE_ENV === 'test' ? 4 : 12,
    timezone: 'Africa/Casablanca',
    adminEmailEnv: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPasswordEnv: process.env.ADMIN_PASSWORD || '',
    appUrl: process.env.APP_URL || '',
    maxUploadSizeBytes: Number(
      process.env.MAX_UPLOAD_SIZE_BYTES || maxMb * 1024 * 1024
    ),
    geminiApiKey,
    geminiModel,
  };
}

export function isPathInTempDir(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  const candidates = ['/tmp', os.tmpdir()];
  for (const base of candidates) {
    const resolvedBase = path.resolve(base);
    if (
      resolved === resolvedBase ||
      resolved.startsWith(resolvedBase + path.sep)
    ) {
      return true;
    }
  }
  return false;
}
