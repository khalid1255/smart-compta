import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getAppConfig, isPathInTempDir } from '../config/env.ts';
import {
  closeDb,
  getAsyncDb,
  getDatabaseDiagnostics,
  getDb,
  initDatabase,
} from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';

export class BackupServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BackupServiceError';
    this.statusCode = statusCode;
  }
}

export function assertSqliteBackupMode(): void {
  const diagnostics = getDatabaseDiagnostics();
  if (diagnostics.engine === 'postgres') {
    throw new BackupServiceError(
      'La sauvegarde et la restauration par fichier SQLite ne sont pas prises en charge en mode PostgreSQL.',
      501
    );
  }
}

export type BackupKind = 'MANUAL' | 'PRE_RESTORE' | 'UPLOADED';
export type BackupStatus = 'VALID' | 'INVALID';

export interface BackupMetadata {
  filename: string;
  createdAt: string;
  sizeBytes: number;
  status: BackupStatus;
  integrityResult: string;
  kind: BackupKind;
  createdBy: string;
  notes: string | null;
}

const SAFE_BACKUP_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{3,140}\.sqlite$/;
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const REQUIRED_CORE_TABLES = [
  'schema_migrations',
  'admins',
  'companies',
  'settings',
  'audit_logs',
  'documents',
  'tax_deadlines',
  'quotations',
] as const;

let backupOperationInProgress = false;

export function getPersistentBackupsDir(): string {
  const config = getAppConfig();
  if (config.isDbFallbackActive || config.dbPath === ':memory:') {
    throw new BackupServiceError(
      'Les sauvegardes sont indisponibles lorsque la base utilise un stockage temporaire.',
      503
    );
  }

  const backupsDir = path.resolve(config.backupsDir);
  const explicitBackupDir = (process.env.BACKUP_DIR || '').trim().length > 0;
  if (
    isPathInTempDir(backupsDir) &&
    (explicitBackupDir || config.nodeEnv !== 'test')
  ) {
    throw new BackupServiceError(
      'Le répertoire de sauvegarde ne peut jamais être situé dans /tmp ou un dossier temporaire.',
      500
    );
  }

  fs.mkdirSync(backupsDir, { recursive: true, mode: 0o750 });
  return backupsDir;
}

export function resolveSafeBackupPath(filename: string): {
  backupsDir: string;
  filePath: string;
  safeFilename: string;
} {
  const trimmed = (filename || '').trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    !SAFE_BACKUP_FILENAME_RE.test(trimmed)
  ) {
    throw new BackupServiceError(
      'Nom de fichier de sauvegarde invalide.',
      400
    );
  }

  const backupsDir = getPersistentBackupsDir();
  const resolved = path.resolve(backupsDir, trimmed);
  if (!resolved.startsWith(backupsDir + path.sep)) {
    throw new BackupServiceError(
      'Accès refusé en dehors du répertoire de sauvegardes.',
      400
    );
  }

  return {
    backupsDir,
    filePath: resolved,
    safeFilename: trimmed,
  };
}

function getManifestPath(backupsDir: string): string {
  return path.join(backupsDir, 'backups-manifest.json');
}

function readManifest(backupsDir: string): BackupMetadata[] {
  const manifestPath = getManifestPath(backupsDir);
  if (!fs.existsSync(manifestPath)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BackupMetadata =>
        Boolean(item) &&
        typeof item.filename === 'string' &&
        SAFE_BACKUP_FILENAME_RE.test(item.filename)
    );
  } catch {
    return [];
  }
}

function writeManifest(backupsDir: string, entries: BackupMetadata[]): void {
  const manifestPath = getManifestPath(backupsDir);
  const tmpPath = path.join(
    backupsDir,
    `.backups-manifest-${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(entries, null, 2), {
    encoding: 'utf8',
    mode: 0o640,
  });
  fs.renameSync(tmpPath, manifestPath);
}

function upsertManifestEntry(
  backupsDir: string,
  entry: BackupMetadata
): void {
  const current = readManifest(backupsDir).filter(
    (item) => item.filename !== entry.filename
  );
  current.unshift(entry);
  writeManifest(backupsDir, current);
}

function generateBackupFilename(prefix = 'smart_compta_backup'): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .formatToParts(now)
    .reduce<Record<string, string>>((acc, p) => {
      if (p.type !== 'literal') acc[p.type] = p.value;
      return acc;
    }, {});

  const stamp = `${parts.year}${parts.month}${parts.day}_${parts.hour}${parts.minute}${parts.second}`;
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix}_${stamp}_${rand}.sqlite`;
}

export function validateSqliteBackupFile(filePath: string): {
  integrityResult: string;
  schemaVersion: number;
  sizeBytes: number;
} {
  if (!fs.existsSync(filePath)) {
    throw new BackupServiceError(
      'Le fichier de sauvegarde spécifié est introuvable.',
      404
    );
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 100) {
    throw new BackupServiceError(
      'Le fichier de sauvegarde est vide ou corrompu.',
      400
    );
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 16 || !header.equals(SQLITE_MAGIC)) {
      throw new BackupServiceError(
        'Fichier invalide : en-tête SQLite 3 absent ou corrompu.',
        400
      );
    }
  } finally {
    fs.closeSync(fd);
  }

  let checkDb: Database.Database | null = null;
  try {
    checkDb = new Database(filePath, { readonly: true, fileMustExist: true });

    const integrityRows = checkDb.pragma('integrity_check') as Array<{
      integrity_check: string;
    }>;
    const integrityResult =
      integrityRows.length === 1
        ? String(integrityRows[0]?.integrity_check || '')
        : integrityRows.map((r) => r.integrity_check).join('; ');

    if (integrityResult.toLowerCase() !== 'ok') {
      throw new BackupServiceError(
        `Contrôle d'intégrité SQLite échoué (${integrityResult || 'inconnu'}).`,
        400
      );
    }

    const tablesRows = checkDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableSet = new Set(tablesRows.map((t) => t.name));

    const missingTables = REQUIRED_CORE_TABLES.filter(
      (tbl) => !tableSet.has(tbl)
    );
    if (missingTables.length > 0) {
      throw new BackupServiceError(
        `Base incompatible avec SMART COMPTA (tables manquantes : ${missingTables.join(', ')}).`,
        400
      );
    }

    const versionRow = checkDb
      .prepare('SELECT MAX(version) AS max_version, COUNT(*) AS cnt FROM schema_migrations')
      .get() as { max_version: number | null; cnt: number };

    if (!versionRow || versionRow.cnt === 0 || !versionRow.max_version) {
      throw new BackupServiceError(
        'Base incompatible : historique des migrations absent.',
        400
      );
    }

    return {
      integrityResult: 'ok',
      schemaVersion: Number(versionRow.max_version),
      sizeBytes: stat.size,
    };
  } catch (err) {
    if (err instanceof BackupServiceError) throw err;
    throw new BackupServiceError(
      'Fichier SQLite illisible ou incompatible avec SMART COMPTA.',
      400
    );
  } finally {
    if (checkDb) {
      try {
        checkDb.close();
      } catch {
        // Ignore close error on validation DB
      }
    }
  }
}

export async function createDatabaseBackup(params: {
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
  kind?: BackupKind;
  notes?: string | null;
  skipAuditLog?: boolean;
}): Promise<BackupMetadata> {
  assertSqliteBackupMode();
  await getAsyncDb();
  if (backupOperationInProgress) {
    throw new BackupServiceError(
      'Une opération de sauvegarde ou de restauration est déjà en cours.',
      409
    );
  }

  backupOperationInProgress = true;
  try {
    return await createDatabaseBackupInternal(params);
  } finally {
    backupOperationInProgress = false;
  }
}

async function createDatabaseBackupInternal(params: {
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
  kind?: BackupKind;
  notes?: string | null;
  skipAuditLog?: boolean;
}): Promise<BackupMetadata> {
  const backupsDir = getPersistentBackupsDir();
  const kind: BackupKind = params.kind || 'MANUAL';
  const prefix =
    kind === 'PRE_RESTORE'
      ? 'smart_compta_prerestore'
      : 'smart_compta_backup';
  const filename = generateBackupFilename(prefix);
  const { filePath } = resolveSafeBackupPath(filename);

  const db = getDb();
  await db.backup(filePath);

  let status: BackupStatus = 'VALID';
  let integrityResult = 'ok';
  let sizeBytes = 0;

  try {
    const check = validateSqliteBackupFile(filePath);
    integrityResult = check.integrityResult;
    sizeBytes = check.sizeBytes;
  } catch (err) {
    status = 'INVALID';
    integrityResult =
      err instanceof Error ? err.message : 'Échec du contrôle d’intégrité';
    if (fs.existsSync(filePath)) {
      sizeBytes = fs.statSync(filePath).size;
    }
  }

  const metadata: BackupMetadata = {
    filename,
    createdAt: new Date().toISOString(),
    sizeBytes,
    status,
    integrityResult,
    kind,
    createdBy: params.actorLabel,
    notes: params.notes ?? null,
  };

  upsertManifestEntry(backupsDir, metadata);

  if (!params.skipAuditLog) {
    await recordAuditLogAsync({
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'DATABASE_BACKUP_CREATE',
      targetType: 'database_backup',
      details: {
        filename,
        sizeBytes,
        status,
        kind,
      },
      ipAddress: params.ipAddress,
    });
  }

  if (status !== 'VALID') {
    throw new BackupServiceError(
      `La sauvegarde créée n'a pas passé la validation d'intégrité : ${integrityResult}`,
      500
    );
  }

  return metadata;
}

export function listDatabaseBackups(): {
  backups: BackupMetadata[];
  backupsDirectoryLabel: string;
  journalMode: string | null;
} {
  assertSqliteBackupMode();
  const backupsDir = getPersistentBackupsDir();
  const manifest = readManifest(backupsDir);
  const manifestByName = new Map(manifest.map((m) => [m.filename, m]));

  const filesOnDisk = fs
    .readdirSync(backupsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && SAFE_BACKUP_FILENAME_RE.test(entry.name)
    );

  const results: BackupMetadata[] = [];

  for (const fileEntry of filesOnDisk) {
    const fullPath = path.join(backupsDir, fileEntry.name);
    const stat = fs.statSync(fullPath);
    const recorded = manifestByName.get(fileEntry.name);

    if (recorded) {
      results.push({
        ...recorded,
        sizeBytes: stat.size,
      });
    } else {
      let status: BackupStatus = 'VALID';
      let integrityResult = 'ok';
      try {
        validateSqliteBackupFile(fullPath);
      } catch (err) {
        status = 'INVALID';
        integrityResult =
          err instanceof Error ? err.message : 'Sauvegarde invalide';
      }
      results.push({
        filename: fileEntry.name,
        createdAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
        status,
        integrityResult,
        kind: fileEntry.name.includes('prerestore') ? 'PRE_RESTORE' : 'MANUAL',
        createdBy: 'Système',
        notes: null,
      });
    }
  }

  results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const diagnostics = getDatabaseDiagnostics();

  return {
    backups: results,
    backupsDirectoryLabel: path.basename(backupsDir),
    journalMode: diagnostics.journalMode,
  };
}

export async function listDatabaseBackupsAsync(): Promise<{
  backups: BackupMetadata[];
  backupsDirectoryLabel: string;
  journalMode: string | null;
}> {
  assertSqliteBackupMode();
  await getAsyncDb();
  return listDatabaseBackups();
}

function resolveBackupDownloadFile(filename: string): {
  filePath: string;
  safeFilename: string;
  sizeBytes: number;
} {
  assertSqliteBackupMode();
  const { filePath, safeFilename } = resolveSafeBackupPath(filename);

  if (!fs.existsSync(filePath)) {
    throw new BackupServiceError('Fichier de sauvegarde introuvable.', 404);
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new BackupServiceError('Fichier de sauvegarde invalide.', 400);
  }

  return {
    filePath,
    safeFilename,
    sizeBytes: stat.size,
  };
}

export function getBackupForDownload(params: {
  filename: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { filePath: string; filename: string; sizeBytes: number } {
  const { filePath, safeFilename, sizeBytes } = resolveBackupDownloadFile(
    params.filename
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DATABASE_BACKUP_DOWNLOAD',
    targetType: 'database_backup',
    details: { filename: safeFilename, sizeBytes },
    ipAddress: params.ipAddress,
  });

  return {
    filePath,
    filename: safeFilename,
    sizeBytes,
  };
}

export async function getBackupForDownloadAsync(params: {
  filename: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ filePath: string; filename: string; sizeBytes: number }> {
  assertSqliteBackupMode();
  await getAsyncDb();
  const { filePath, safeFilename, sizeBytes } = resolveBackupDownloadFile(
    params.filename
  );

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DATABASE_BACKUP_DOWNLOAD',
    targetType: 'database_backup',
    details: { filename: safeFilename, sizeBytes },
    ipAddress: params.ipAddress,
  });

  return {
    filePath,
    filename: safeFilename,
    sizeBytes,
  };
}

export async function restoreDatabaseBackup(params: {
  filename?: string;
  uploadedBuffer?: Buffer;
  uploadedFilename?: string;
  confirmation: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{
  ok: true;
  restoredFrom: string;
  safetyBackup: BackupMetadata;
  journalMode: string | null;
}> {
  assertSqliteBackupMode();
  await getAsyncDb();
  if ((params.confirmation || '').trim().toUpperCase() !== 'RESTAURER') {
    throw new BackupServiceError(
      'Confirmation explicite requise : veuillez saisir exactement « RESTAURER ».',
      400
    );
  }

  if (backupOperationInProgress) {
    throw new BackupServiceError(
      'Une opération de sauvegarde ou de restauration est déjà en cours.',
      409
    );
  }

  backupOperationInProgress = true;
  let uploadedStagingPath: string | null = null;

  try {
    const config = getAppConfig();
    const backupsDir = getPersistentBackupsDir();

    let candidatePath: string;
    let restoredLabel: string;
    let isUploaded = false;

    if (params.uploadedBuffer) {
      if (params.uploadedBuffer.length === 0) {
        throw new BackupServiceError('Le fichier téléversé est vide.', 400);
      }
      const uploadName = generateBackupFilename('smart_compta_uploaded');
      uploadedStagingPath = resolveSafeBackupPath(uploadName).filePath;
      fs.writeFileSync(uploadedStagingPath, params.uploadedBuffer, {
        flag: 'wx',
        mode: 0o640,
      });
      candidatePath = uploadedStagingPath;
      restoredLabel = params.uploadedFilename || uploadName;
      isUploaded = true;
    } else if (params.filename) {
      const resolved = resolveSafeBackupPath(params.filename);
      candidatePath = resolved.filePath;
      restoredLabel = resolved.safeFilename;
    } else {
      throw new BackupServiceError(
        'Veuillez sélectionner une sauvegarde existante ou importer un fichier .sqlite.',
        400
      );
    }

    // Step 1: Strictly validate the candidate backup BEFORE modifying anything
    try {
      validateSqliteBackupFile(candidatePath);
    } catch (err) {
      if (uploadedStagingPath && fs.existsSync(uploadedStagingPath)) {
        fs.unlinkSync(uploadedStagingPath);
      }
      throw err;
    }

    if (isUploaded && uploadedStagingPath) {
      const uploadStat = fs.statSync(uploadedStagingPath);
      upsertManifestEntry(backupsDir, {
        filename: path.basename(uploadedStagingPath),
        createdAt: new Date().toISOString(),
        sizeBytes: uploadStat.size,
        status: 'VALID',
        integrityResult: 'ok',
        kind: 'UPLOADED',
        createdBy: params.actorLabel,
        notes: params.uploadedFilename
          ? `Importé (${path.basename(params.uploadedFilename)})`
          : 'Importé manuellement',
      });
    }

    // Step 2: Automatically create a WAL-safe safety backup BEFORE restoring
    const safetyBackup = await createDatabaseBackupInternal({
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      ipAddress: params.ipAddress,
      kind: 'PRE_RESTORE',
      notes: `Sauvegarde de sécurité avant restauration de ${restoredLabel}`,
      skipAuditLog: true,
    });

    const safetyBackupPath = resolveSafeBackupPath(safetyBackup.filename).filePath;

    // Step 3: Safely close current SQLite connection, swap DB atomically, reopen & migrate
    const targetDbPath = config.dbPath;
    const targetDir = path.dirname(targetDbPath);
    const stagingDbPath = path.join(
      targetDir,
      `.restore-staging-${crypto.randomBytes(6).toString('hex')}.sqlite`
    );

    closeDb();

    try {
      for (const sidecar of [`${targetDbPath}-wal`, `${targetDbPath}-shm`]) {
        if (fs.existsSync(sidecar)) {
          fs.unlinkSync(sidecar);
        }
      }

      fs.copyFileSync(candidatePath, stagingDbPath);
      fs.renameSync(stagingDbPath, targetDbPath);

      const reopened = initDatabase(targetDbPath);
      runMigrations(reopened);
    } catch (restoreErr) {
      // Roll back safely to pre-restore safety backup if anything fails during swap/reopen
      try {
        closeDb();
        if (fs.existsSync(stagingDbPath)) {
          fs.unlinkSync(stagingDbPath);
        }
        for (const sidecar of [`${targetDbPath}-wal`, `${targetDbPath}-shm`]) {
          if (fs.existsSync(sidecar)) {
            fs.unlinkSync(sidecar);
          }
        }
        fs.copyFileSync(safetyBackupPath, targetDbPath);
        const recovered = initDatabase(targetDbPath);
        runMigrations(recovered);
      } catch {
        // Best-effort rollback
      }
      throw new BackupServiceError(
        `Échec de la restauration ; la base précédente a été préservée (${
          restoreErr instanceof Error ? restoreErr.message : 'erreur interne'
        }).`,
        500
      );
    }

    await recordAuditLogAsync({
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'DATABASE_RESTORE',
      targetType: 'database',
      details: {
        restoredFrom: restoredLabel,
        safetyBackupFilename: safetyBackup.filename,
      },
      ipAddress: params.ipAddress,
    });

    const diagnostics = getDatabaseDiagnostics();

    return {
      ok: true,
      restoredFrom: restoredLabel,
      safetyBackup,
      journalMode: diagnostics.journalMode,
    };
  } finally {
    backupOperationInProgress = false;
  }
}
