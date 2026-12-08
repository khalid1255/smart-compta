import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  activateFallbackDataDir,
  getAppConfig,
  hasExistingBusinessData,
  type DbSelectionSource,
} from '../config/env.ts';
import { runMigrations } from './migrations/index.ts';
import {
  runPgMigrations,
  type RunPgMigrationsResult,
} from './migrations-pg/index.ts';
import { PostgresDbAdapter } from './pgPool.ts';
import { redactDatabaseUrl, sanitizeDbErrorMessage } from './sqlHelpers.ts';
import { SqliteDbAdapter } from './sqliteAdapter.ts';
import {
  DatabaseBusyError,
  DatabaseShutdownTimeoutError,
  getActiveTransactionQueryable,
  type DatabaseEngine,
  type DbAdapter,
  type DbCloseOptions,
} from './types.ts';

let dbInstance: Database.Database | null = null;
let currentDbPath: string | null = null;
let asyncAdapterInstance: DbAdapter | null = null;
let asyncSqliteBoundDb: Database.Database | null = null;
let closingPromise: Promise<void> | null = null;
let deferredClosePromise: Promise<void> | null = null;
let sqlitePhysicalCloseConfirmed = true;
let postgresPoolClosedConfirmed = true;

export interface DatabaseDiagnostics {
  engine: DatabaseEngine;
  postgresConfigured: boolean;
  dbPath: string | null;
  journalMode: string | null;
  targetDescription?: string;
  poolMax?: number;
  sslEnabled?: boolean;
  selectionSource: DbSelectionSource;
  isFallbackActive: boolean;
  fileStorageDriver: 'local' | 'external';
  isFileStoragePersistentConfirmed: boolean;
}

export interface ServerDatabaseInitResult {
  engine: DatabaseEngine;
  adapter: DbAdapter;
  diagnostics: DatabaseDiagnostics;
  pgMigrations?: RunPgMigrationsResult;
}

export function resolveDatabaseEngine(): DatabaseEngine {
  const config = getAppConfig();
  if (config.dbEngine === 'sqlite') {
    return 'sqlite';
  }
  if (config.dbEngine === 'postgres') {
    if (!config.databaseUrl) {
      throw new Error(
        'DB_ENGINE=postgres est configuré mais DATABASE_URL est absent.'
      );
    }
    return 'postgres';
  }
  return config.databaseUrl ? 'postgres' : 'sqlite';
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

function finalizeSqliteConnectionClose(expectedDb?: Database.Database): void {
  if (dbInstance && (!expectedDb || dbInstance === expectedDb)) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Ignore checkpoint error on readonly/memory DB
    }
    if (dbInstance.open) {
      dbInstance.close();
    }
    if (!dbInstance.open) {
      sqlitePhysicalCloseConfirmed = true;
    }
    dbInstance = null;
    currentDbPath = null;
  } else if (!dbInstance) {
    sqlitePhysicalCloseConfirmed = true;
  }

  if (
    asyncAdapterInstance?.engine === 'sqlite' &&
    (!expectedDb || asyncSqliteBoundDb === expectedDb)
  ) {
    asyncAdapterInstance = null;
    asyncSqliteBoundDb = null;
  }
}

export function isAsyncAdapterClosing(): boolean {
  if (closingPromise !== null || deferredClosePromise !== null) {
    return true;
  }
  if (
    asyncAdapterInstance instanceof SqliteDbAdapter &&
    asyncAdapterInstance.isClosing()
  ) {
    return true;
  }
  if (
    asyncAdapterInstance instanceof PostgresDbAdapter &&
    asyncAdapterInstance.isClosing()
  ) {
    return true;
  }
  return false;
}

export function hasActiveDatabaseWork(): boolean {
  if (
    asyncAdapterInstance instanceof SqliteDbAdapter ||
    asyncAdapterInstance instanceof PostgresDbAdapter
  ) {
    return asyncAdapterInstance.hasActiveWork();
  }
  return false;
}

export function isDatabasePhysicallyClosed(): boolean {
  if (!sqlitePhysicalCloseConfirmed || !postgresPoolClosedConfirmed) {
    return false;
  }
  if (dbInstance !== null && dbInstance.open) {
    return false;
  }
  if (asyncAdapterInstance !== null) {
    if (
      asyncAdapterInstance instanceof SqliteDbAdapter &&
      !asyncAdapterInstance.isClosed()
    ) {
      return false;
    }
    if (
      asyncAdapterInstance instanceof PostgresDbAdapter &&
      !asyncAdapterInstance.isClosed()
    ) {
      return false;
    }
  }
  if (closingPromise !== null || deferredClosePromise !== null) {
    return false;
  }
  return true;
}

export function initDatabase(customDbPath?: string): Database.Database {
  if (isAsyncAdapterClosing()) {
    throw new DatabaseBusyError('La base de données est en cours de fermeture.');
  }

  const config = getAppConfig();
  const targetPath = customDbPath || config.dbPath;

  if (dbInstance && currentDbPath === targetPath && dbInstance.open) {
    return dbInstance;
  }

  if (
    asyncAdapterInstance instanceof SqliteDbAdapter &&
    asyncSqliteBoundDb === dbInstance &&
    asyncAdapterInstance.hasActiveWork()
  ) {
    throw new DatabaseBusyError(
      'Impossible de remplacer la base SQLite pendant que des opérations ou transactions asynchrones sont actives.'
    );
  }

  if (
    asyncAdapterInstance instanceof SqliteDbAdapter &&
    asyncSqliteBoundDb === dbInstance
  ) {
    asyncAdapterInstance.markDetachedClosed();
    asyncAdapterInstance = null;
    asyncSqliteBoundDb = null;
  }

  if (dbInstance) {
    if (dbInstance.open) {
      dbInstance.close();
    }
    if (!dbInstance.open) {
      sqlitePhysicalCloseConfirmed = true;
    }
    dbInstance = null;
    currentDbPath = null;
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
  sqlitePhysicalCloseConfirmed = false;
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance || !dbInstance.open) {
    return initDatabase();
  }
  return dbInstance;
}

export async function initAsyncDatabase(options?: {
  engine?: DatabaseEngine;
  customDbPath?: string;
  schemaName?: string;
}): Promise<DbAdapter> {
  if (isAsyncAdapterClosing()) {
    throw new DatabaseBusyError('La base de données est en cours de fermeture.');
  }

  const config = getAppConfig();
  const engine = options?.engine ?? resolveDatabaseEngine();

  if (engine === 'sqlite') {
    const requestedPath = options?.customDbPath || config.dbPath;
    if (
      asyncAdapterInstance instanceof SqliteDbAdapter &&
      !asyncAdapterInstance.isClosing() &&
      !asyncAdapterInstance.isClosed() &&
      dbInstance &&
      dbInstance.open &&
      asyncSqliteBoundDb === dbInstance &&
      currentDbPath === requestedPath
    ) {
      return asyncAdapterInstance;
    }

    if (asyncAdapterInstance) {
      await closeAsyncDb();
    }

    const sqliteDb = initDatabase(options?.customDbPath);
    const adapter = new SqliteDbAdapter(
      sqliteDb,
      currentDbPath || config.dbPath,
      () => finalizeSqliteConnectionClose(sqliteDb)
    );
    asyncAdapterInstance = adapter;
    asyncSqliteBoundDb = sqliteDb;
    return adapter;
  }

  if (
    asyncAdapterInstance instanceof PostgresDbAdapter &&
    !asyncAdapterInstance.isClosing() &&
    !asyncAdapterInstance.isClosed() &&
    !options?.schemaName
  ) {
    return asyncAdapterInstance;
  }

  if (asyncAdapterInstance) {
    await closeAsyncDb();
  }

  const pgAdapter = new PostgresDbAdapter({
    connectionString: config.databaseUrl,
    poolMax: config.pgPoolMax,
    sslMode: config.pgSslMode,
    schemaName: options?.schemaName,
  });
  postgresPoolClosedConfirmed = false;
  asyncAdapterInstance = pgAdapter;
  asyncSqliteBoundDb = null;
  return asyncAdapterInstance;
}

export async function getAsyncDb(): Promise<DbAdapter> {
  const activeTx = getActiveTransactionQueryable();
  if (
    asyncAdapterInstance &&
    activeTx &&
    activeTx.engine === asyncAdapterInstance.engine &&
    !(
      asyncAdapterInstance instanceof SqliteDbAdapter &&
      asyncAdapterInstance.isClosed()
    ) &&
    !(
      asyncAdapterInstance instanceof PostgresDbAdapter &&
      asyncAdapterInstance.isClosed()
    )
  ) {
    return asyncAdapterInstance;
  }

  if (isAsyncAdapterClosing()) {
    throw new DatabaseBusyError('La base de données est en cours de fermeture.');
  }

  if (asyncAdapterInstance) {
    return asyncAdapterInstance;
  }

  return initAsyncDatabase();
}

export function getDatabaseDiagnostics(): DatabaseDiagnostics {
  const config = getAppConfig();
  let journalMode: string | null = null;
  if (dbInstance && dbInstance.open) {
    try {
      journalMode = String(dbInstance.pragma('journal_mode', { simple: true }));
    } catch {
      journalMode = null;
    }
  }
  const activeEngine = asyncAdapterInstance?.engine ?? resolveDatabaseEngine();
  const adapterDiagnostics = asyncAdapterInstance?.getDiagnostics();
  return {
    engine: activeEngine,
    postgresConfigured: Boolean(config.databaseUrl),
    dbPath:
      activeEngine === 'postgres' ? null : currentDbPath || config.dbPath,
    journalMode: activeEngine === 'postgres' ? null : journalMode,
    targetDescription:
      activeEngine === 'postgres'
        ? (adapterDiagnostics?.targetDescription ??
          redactDatabaseUrl(config.databaseUrl))
        : (currentDbPath || config.dbPath),
    poolMax: activeEngine === 'postgres' ? config.pgPoolMax : undefined,
    sslEnabled:
      activeEngine === 'postgres' ? adapterDiagnostics?.sslEnabled : undefined,
    selectionSource: config.dbSelectionSource,
    isFallbackActive: config.isDbFallbackActive,
    fileStorageDriver: config.fileStorageDriver,
    isFileStoragePersistentConfirmed: config.isFileStoragePersistentConfirmed,
  };
}

export async function initializeServerDatabase(options?: {
  engine?: DatabaseEngine;
  customDbPath?: string;
  schemaName?: string;
}): Promise<ServerDatabaseInitResult> {
  if (isAsyncAdapterClosing()) {
    throw new DatabaseBusyError('La base de données est en cours de fermeture.');
  }

  const config = getAppConfig();
  const engine = options?.engine ?? resolveDatabaseEngine();

  if (engine === 'sqlite') {
    const adapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: options?.customDbPath ?? config.dbPath,
    });
    runMigrations(getDb());
    const probe = await adapter.queryOne<{ ok: number }>('SELECT 1 AS ok');
    if (probe?.ok !== 1) {
      throw new Error('Vérification SQLite échouée au démarrage.');
    }
    return {
      engine: 'sqlite',
      adapter,
      diagnostics: getDatabaseDiagnostics(),
    };
  }

  // PostgreSQL mode: strict initialization without ever opening or falling back to SQLite
  const prevAdapter = asyncAdapterInstance;
  const adapter = await initAsyncDatabase({
    engine: 'postgres',
    schemaName: options?.schemaName,
  });
  const createdNewAdapter = adapter !== prevAdapter;

  try {
    if (adapter instanceof PostgresDbAdapter) {
      await adapter.verifyConnection();
    } else {
      const probe = await adapter.queryOne<{ ok: number }>('SELECT 1 AS ok');
      if (probe?.ok !== 1) {
        throw new Error('Vérification PostgreSQL échouée au démarrage.');
      }
    }

    const pgMigrations = await runPgMigrations(adapter);
    return {
      engine: 'postgres',
      adapter,
      diagnostics: getDatabaseDiagnostics(),
      pgMigrations,
    };
  } catch (err) {
    if (createdNewAdapter && asyncAdapterInstance === adapter) {
      try {
        await closeAsyncDb({ timeoutMs: 2000 });
      } catch {
        // Ignore cleanup failure after unsuccessful startup probe
      }
    }
    const safeMsg = sanitizeDbErrorMessage(
      err instanceof Error ? err.message : String(err)
    );
    throw new Error(safeMsg);
  }
}

export function closeDb(): void {
  if (
    asyncAdapterInstance instanceof SqliteDbAdapter &&
    (!dbInstance || asyncSqliteBoundDb === dbInstance) &&
    asyncAdapterInstance.hasActiveWork()
  ) {
    throw new DatabaseBusyError(
      'Impossible de fermer la base SQLite : des opérations ou transactions asynchrones sont encore actives.'
    );
  }

  if (asyncAdapterInstance instanceof SqliteDbAdapter) {
    asyncAdapterInstance.markDetachedClosed();
    asyncAdapterInstance = null;
    asyncSqliteBoundDb = null;
  }

  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Ignore checkpoint error on readonly/memory DB
    }
    if (dbInstance.open) {
      dbInstance.close();
    }
    if (!dbInstance.open) {
      sqlitePhysicalCloseConfirmed = true;
    }
    dbInstance = null;
    currentDbPath = null;
  } else {
    sqlitePhysicalCloseConfirmed = true;
  }
}

export async function closeAsyncDb(options?: DbCloseOptions): Promise<void> {
  if (closingPromise) {
    return closingPromise;
  }

  if (deferredClosePromise) {
    if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = await Promise.race([
        deferredClosePromise.then(
          () => false,
          () => false
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), options.timeoutMs);
        }),
      ]);
      if (timer) {
        clearTimeout(timer);
      }
      if (timedOut) {
        const counts =
          asyncAdapterInstance instanceof SqliteDbAdapter ||
          asyncAdapterInstance instanceof PostgresDbAdapter
            ? asyncAdapterInstance.getActiveCounts()
            : { activeOperations: 0, activeTransactions: 0 };
        throw new DatabaseShutdownTimeoutError({
          activeOperations: counts.activeOperations,
          activeTransactions: counts.activeTransactions,
          waitUntilClosed: deferredClosePromise,
        });
      }
    }
    await deferredClosePromise;
    return;
  }

  if (!asyncAdapterInstance) {
    closeDb();
    return;
  }

  const adapter = asyncAdapterInstance;

  const finalizeAdapterPostClose = () => {
    if (adapter.engine === 'postgres') {
      if (adapter instanceof PostgresDbAdapter && adapter.isClosed()) {
        postgresPoolClosedConfirmed = true;
      }
      if (asyncAdapterInstance === adapter && postgresPoolClosedConfirmed) {
        asyncAdapterInstance = null;
      }
      return;
    }

    if (
      asyncAdapterInstance === adapter &&
      adapter instanceof SqliteDbAdapter &&
      adapter.isClosed()
    ) {
      asyncAdapterInstance = null;
      asyncSqliteBoundDb = null;
    }
  };

  let runClose!: Promise<void>;
  runClose = (async () => {
    try {
      await adapter.close(options);
      finalizeAdapterPostClose();
    } catch (err) {
      if (err instanceof DatabaseShutdownTimeoutError) {
        console.error(
          `SMART COMPTA DB timeout fermeture ${adapter.engine === 'postgres' ? 'PostgreSQL' : 'SQLite'}: ${err.activeOperations} opération(s), ${err.activeTransactions} transaction(s) active(s). Fermeture différée programmée.`
        );
        if (!deferredClosePromise) {
          deferredClosePromise = err.waitUntilClosed
            .then(() => {
              finalizeAdapterPostClose();
            })
            .finally(() => {
              deferredClosePromise = null;
            });
        }
        throw new DatabaseShutdownTimeoutError({
          activeOperations: err.activeOperations,
          activeTransactions: err.activeTransactions,
          waitUntilClosed: deferredClosePromise,
          message: err.message,
        });
      }
      throw err;
    } finally {
      if (closingPromise === runClose) {
        closingPromise = null;
      }
    }
  })();

  closingPromise = runClose;
  await runClose;
}
