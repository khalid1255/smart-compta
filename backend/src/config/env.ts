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

export type ConfiguredDbEngine = 'auto' | 'postgres' | 'sqlite';
export type PgSslMode = 'auto' | 'disable' | 'require' | 'verify-full';
export type FileStorageDriver = 'local' | 'external';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  databaseUrl: string;
  dbEngine: ConfiguredDbEngine;
  pgPoolMax: number;
  pgSslMode: PgSslMode;
  dataDir: string;
  dbPath: string;
  documentsDir: string;
  backupsDir: string;
  fileStorageDriver: FileStorageDriver;
  isFileStoragePersistentConfirmed: boolean;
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
  googleClientId: string;
  googleClientSecret: string;
  googleOauthRedirectUri: string;
  googleDriveLegalRootFolderId: string;
  driveTokenEncryptionKey: string;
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
    try {
      if (fs.statSync(dbFile).size > 0) {
        return true;
      }
    } catch {
      return true;
    }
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
  let dbPath: string;
  let dbSelectionSource: DbSelectionSource;

  const resolvedEnvDb =
    envDbPath && envDbPath !== ':memory:' ? path.resolve(cwd, envDbPath) : '';
  const envDbIsExistingDir =
    Boolean(resolvedEnvDb) &&
    fs.existsSync(resolvedEnvDb) &&
    (() => {
      try {
        return fs.statSync(resolvedEnvDb).isDirectory();
      } catch {
        return false;
      }
    })();

  if (envDbPath === ':memory:') {
    dataDir = envDataDir ? path.resolve(cwd, envDataDir) : defaultDataDir;
    dbPath = ':memory:';
    dbSelectionSource = 'explicit-db-path';
  } else if (envDbPath && !envDbIsExistingDir) {
    dbPath = resolvedEnvDb;
    dataDir = envDataDir
      ? path.resolve(cwd, envDataDir)
      : path.dirname(resolvedEnvDb);
    dbSelectionSource = 'explicit-db-path';
  } else if (envDbIsExistingDir && envDataDir) {
    console.warn(
      `SMART COMPTA AVERTISSEMENT: DB_PATH (${resolvedEnvDb}) pointe vers un dossier et non un fichier SQLite ; utilisation de DATA_DIR.`
    );
    dataDir = path.resolve(cwd, envDataDir);
    dbPath = path.join(dataDir, 'smart_compta.sqlite');
    dbSelectionSource = 'explicit-data-dir';
  } else if (envDbIsExistingDir) {
    console.warn(
      `SMART COMPTA AVERTISSEMENT: DB_PATH (${resolvedEnvDb}) pointe vers un dossier ; utilisation de smart_compta.sqlite dans ce dossier.`
    );
    dataDir = resolvedEnvDb;
    dbPath = path.join(resolvedEnvDb, 'smart_compta.sqlite');
    dbSelectionSource = 'explicit-db-path';
  } else if (envDataDir) {
    dataDir = path.resolve(cwd, envDataDir);
    dbPath = path.join(dataDir, 'smart_compta.sqlite');
    dbSelectionSource = 'explicit-data-dir';
  } else if (forcedFallbackDataDir) {
    dataDir = forcedFallbackDataDir;
    dbPath = path.join(dataDir, 'smart_compta.sqlite');
    dbSelectionSource = 'temp-fallback';
  } else if (cachedDefaultDataDir && cachedDefaultDataDir.cwd === cwd) {
    dataDir = cachedDefaultDataDir.dataDir;
    dbPath = path.join(dataDir, 'smart_compta.sqlite');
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
    dbPath = path.join(dataDir, 'smart_compta.sqlite');
    cachedDefaultDataDir = { cwd, dataDir, source: dbSelectionSource };
  }

  const envDocumentsDir = (process.env.DOCUMENTS_DIR || '').trim();
  const documentsDir = envDocumentsDir
    ? path.resolve(cwd, envDocumentsDir)
    : dbPath === ':memory:'
      ? path.join(dataDir, 'documents')
      : path.join(path.dirname(dbPath), 'documents');
  const envBackupDir = (process.env.BACKUP_DIR || '').trim();
  const backupsDir = envBackupDir
    ? path.resolve(cwd, envBackupDir)
    : dbPath === ':memory:'
      ? path.join(dataDir, 'backups')
      : path.join(path.dirname(dbPath), 'backups');
  const maxMb = Math.max(1, Number(process.env.MAX_UPLOAD_SIZE_MB || 10));

  const sanitizeEnvSecret = (
    rawValue: string | undefined,
    options: { envVarName?: string; stripAllWhitespace?: boolean } = {}
  ): string => {
    let value = (rawValue || '')
      .replace(/[\u200B-\u200D\uFEFF\r\n]/g, '')
      .trim();

    while (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1).trim();
    }

    if (options.envVarName) {
      const prefix = `${options.envVarName}=`;
      if (value.startsWith(prefix)) {
        value = value.slice(prefix.length).trim();
        while (
          value.length >= 2 &&
          ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'")))
        ) {
          value = value.slice(1, -1).trim();
        }
      }
    }

    if (options.stripAllWhitespace) {
      value = value.replace(/\s+/g, '');
    }

    return value;
  };

  const rawAppUrl = sanitizeEnvSecret(process.env.APP_URL, {
    envVarName: 'APP_URL',
  });
  const appUrl =
    rawAppUrl === 'MY_APP_URL' ? '' : rawAppUrl.replace(/\/+$/, '');
  const googleClientId = sanitizeEnvSecret(process.env.GOOGLE_CLIENT_ID, {
    envVarName: 'GOOGLE_CLIENT_ID',
    stripAllWhitespace: true,
  });
  const googleClientSecret = sanitizeEnvSecret(
    process.env.GOOGLE_CLIENT_SECRET,
    {
      envVarName: 'GOOGLE_CLIENT_SECRET',
      stripAllWhitespace: true,
    }
  );
  const rawRedirectUri = sanitizeEnvSecret(
    process.env.GOOGLE_OAUTH_REDIRECT_URI,
    {
      envVarName: 'GOOGLE_OAUTH_REDIRECT_URI',
      stripAllWhitespace: true,
    }
  );
  const googleOauthRedirectUri =
    rawRedirectUri ||
    (appUrl ? `${appUrl}/api/admin/google-drive/oauth/callback` : '');
  const googleDriveLegalRootFolderId = sanitizeEnvSecret(
    process.env.GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID,
    {
      envVarName: 'GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID',
      stripAllWhitespace: true,
    }
  );
  const driveTokenEncryptionKey = sanitizeEnvSecret(
    process.env.DRIVE_TOKEN_ENCRYPTION_KEY,
    {
      envVarName: 'DRIVE_TOKEN_ENCRYPTION_KEY',
    }
  );

  const databaseUrl = sanitizeEnvSecret(process.env.DATABASE_URL, {
    envVarName: 'DATABASE_URL',
  });
  const rawDbEngine = (process.env.DB_ENGINE || '').trim().toLowerCase();
  const dbEngine: ConfiguredDbEngine =
    rawDbEngine === 'postgres' || rawDbEngine === 'sqlite'
      ? rawDbEngine
      : 'auto';

  const rawPgPoolMax = Number(process.env.PG_POOL_MAX || 10);
  const pgPoolMax = Number.isFinite(rawPgPoolMax)
    ? Math.min(50, Math.max(1, Math.floor(rawPgPoolMax)))
    : 10;

  const rawPgSslMode = (process.env.PG_SSL_MODE || '').trim().toLowerCase();
  const pgSslMode: PgSslMode =
    rawPgSslMode === 'disable' ||
    rawPgSslMode === 'require' ||
    rawPgSslMode === 'verify-full'
      ? rawPgSslMode
      : 'auto';

  const rawFileStorageDriver = (process.env.FILE_STORAGE_DRIVER || '')
    .trim()
    .toLowerCase();
  const fileStorageDriver: FileStorageDriver =
    rawFileStorageDriver === 'external' ? 'external' : 'local';
  const persistentConfirmedEnv =
    (process.env.PERSISTENT_STORAGE_CONFIRMED || '').trim().toLowerCase() ===
    'true';
  const isFileStoragePersistentConfirmed =
    fileStorageDriver === 'external' || persistentConfirmedEnv;

  const port =
    process.env.NGINX_PORT || process.env.NODE_ENV !== 'production'
      ? Number(process.env.DEFAULT_APP_PORT || 3000)
      : Number(process.env.PORT || process.env.DEFAULT_APP_PORT || 3000);

  return {
    port,
    nodeEnv: process.env.NODE_ENV || 'development',
    databaseUrl,
    dbEngine,
    pgPoolMax,
    pgSslMode,
    dataDir,
    dbPath,
    documentsDir,
    backupsDir,
    fileStorageDriver,
    isFileStoragePersistentConfirmed,
    dbSelectionSource,
    isDbFallbackActive: dbSelectionSource === 'temp-fallback',
    sessionCookieName: 'smart_compta_session',
    sessionTtlHours: Math.max(1, Number(process.env.SESSION_TTL_HOURS || 12)),
    bcryptRounds: process.env.NODE_ENV === 'test' ? 4 : 12,
    timezone: 'Africa/Casablanca',
    adminEmailEnv: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPasswordEnv: process.env.ADMIN_PASSWORD || '',
    appUrl,
    maxUploadSizeBytes: Number(
      process.env.MAX_UPLOAD_SIZE_BYTES || maxMb * 1024 * 1024
    ),
    googleClientId,
    googleClientSecret,
    googleOauthRedirectUri,
    googleDriveLegalRootFolderId,
    driveTokenEncryptionKey,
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
