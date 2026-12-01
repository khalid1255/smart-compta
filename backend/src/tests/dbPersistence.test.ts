import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getAppConfig,
  hasExistingBusinessData,
  resetCachedDbResolution,
} from '../config/env.ts';
import {
  closeDb,
  getDatabaseDiagnostics,
  initDatabase,
} from '../database/connection.ts';
import { runMigrations } from '../database/migrations/index.ts';

describe('SMART COMPTA — Persistance SQLite, sélection du chemin & sécurité WAL', () => {
  let rootTempDir: string;
  let originalCwd: string;
  let originalDataDir: string | undefined;
  let originalDbPath: string | undefined;
  let originalNodeEnv: string | undefined;

  before(() => {
    originalCwd = process.cwd();
    originalDataDir = process.env.DATA_DIR;
    originalDbPath = process.env.DB_PATH;
    originalNodeEnv = process.env.NODE_ENV;
    rootTempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'smart-compta-db-persist-')
    );
  });

  after(() => {
    closeDb();
    process.chdir(originalCwd);
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
    if (originalDbPath === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = originalDbPath;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    resetCachedDbResolution();
    fs.rmSync(rootTempDir, { recursive: true, force: true });
  });

  it('1. Sélectionne explicitement DB_PATH et DATA_DIR sans activer le fallback', () => {
    closeDb();
    resetCachedDbResolution();

    const explicitDir = path.join(rootTempDir, 'explicit-dir');
    const explicitDb = path.join(explicitDir, 'custom.sqlite');
    process.env.DATA_DIR = explicitDir;
    process.env.DB_PATH = explicitDb;

    const cfg = getAppConfig();
    assert.equal(cfg.dbPath, explicitDb);
    assert.equal(cfg.dbSelectionSource, 'explicit-db-path');
    assert.equal(cfg.isDbFallbackActive, false);

    const db = initDatabase(cfg.dbPath);
    runMigrations(db);
    const diag = getDatabaseDiagnostics();
    assert.equal(diag.dbPath, explicitDb);
    assert.equal(diag.selectionSource, 'explicit-db-path');
    assert.equal(diag.isFallbackActive, false);
    assert.equal(diag.journalMode?.toLowerCase(), 'wal');
    closeDb();

    delete process.env.DB_PATH;
    process.env.DATA_DIR = path.join(rootTempDir, 'data-only');
    resetCachedDbResolution();
    const cfgDataDir = getAppConfig();
    assert.equal(
      cfgDataDir.dbPath,
      path.join(rootTempDir, 'data-only', 'smart_compta.sqlite')
    );
    assert.equal(cfgDataDir.dbSelectionSource, 'explicit-data-dir');
    assert.equal(cfgDataDir.isDbFallbackActive, false);
  });

  it('2. Préserve les données WAL entre fermeture propre et réouverture', () => {
    closeDb();
    resetCachedDbResolution();

    const walDir = path.join(rootTempDir, 'wal-safety');
    const walDbPath = path.join(walDir, 'smart_compta.sqlite');
    process.env.DATA_DIR = walDir;
    process.env.DB_PATH = walDbPath;

    const db1 = initDatabase(walDbPath);
    runMigrations(db1);
    db1
      .prepare(
        `INSERT INTO companies (company_name, legal_form, if_number, access_code_hash, status)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run('Cabinet Test SARL', 'SARL', 'IF998877', 'hash-placeholder', 'ACTIVE');

    assert.equal(
      String(db1.pragma('journal_mode', { simple: true })).toLowerCase(),
      'wal'
    );
    closeDb();

    const db2 = initDatabase(walDbPath);
    const row = db2
      .prepare('SELECT company_name FROM companies WHERE if_number = ?')
      .get('IF998877') as { company_name: string } | undefined;
    assert.equal(row?.company_name, 'Cabinet Test SARL');
    closeDb();
  });

  it('3. Détecte correctement les données métier en lecture seule et bloque la bascule si la base existante est protégée', () => {
    closeDb();
    resetCachedDbResolution();

    const workDir = path.join(rootTempDir, 'protected-workspace');
    const dataDir = path.join(workDir, 'data');
    const dbFile = path.join(dataDir, 'smart_compta.sqlite');
    fs.mkdirSync(dataDir, { recursive: true });

    process.env.DATA_DIR = dataDir;
    process.env.DB_PATH = dbFile;
    const db = initDatabase(dbFile);
    runMigrations(db);
    assert.equal(hasExistingBusinessData(dbFile), false);

    db.prepare(
      `INSERT INTO admins (email, full_name, password_hash, is_active)
       VALUES (?, ?, ?, 1)`
    ).run('persist@smartcompta.ma', 'Admin Persist', 'hash-placeholder');
    closeDb();

    assert.equal(hasExistingBusinessData(dbFile), true);

    // Simulate missing env overrides and unwritable DB files when business data exists
    delete process.env.DATA_DIR;
    delete process.env.DB_PATH;
    process.chdir(workDir);
    resetCachedDbResolution();

    const isRoot =
      typeof process.getuid === 'function' && process.getuid() === 0;
    if (!isRoot) {
      fs.chmodSync(dbFile, 0o444);
      fs.chmodSync(dataDir, 0o555);
      try {
        assert.throws(
          () => getAppConfig(),
          /Bascule temporaire bloquée pour préserver les données métier/
        );
      } finally {
        fs.chmodSync(dataDir, 0o755);
        fs.chmodSync(dbFile, 0o644);
      }
    }
  });

  it('4. Refuse le fallback silencieux si un fichier SQLite non vide est illisible en lecture seule', () => {
    const workDir = path.join(rootTempDir, 'unreadable-wal-db');
    const dataDir = path.join(workDir, 'data');
    const dbFile = path.join(dataDir, 'smart_compta.sqlite');
    fs.mkdirSync(dataDir, { recursive: true });

    // Non-empty file that fails read-only SQLite inspection without a -wal sidecar
    fs.writeFileSync(dbFile, Buffer.from('SQLite format 3\0corrupt-or-locked'));
    assert.equal(hasExistingBusinessData(dbFile), true);
  });

  it('5. Gère DB_PATH pointant vers un dossier existant sans échouer à l’ouverture SQLite', () => {
    closeDb();
    resetCachedDbResolution();

    const dirAsDb = path.join(rootTempDir, 'dir-as-db');
    const validDataDir = path.join(rootTempDir, 'valid-data-dir');
    fs.mkdirSync(dirAsDb, { recursive: true });
    fs.mkdirSync(validDataDir, { recursive: true });

    process.env.DATA_DIR = validDataDir;
    process.env.DB_PATH = dirAsDb;
    const cfgWithDataDir = getAppConfig();
    assert.equal(
      cfgWithDataDir.dbPath,
      path.join(validDataDir, 'smart_compta.sqlite')
    );
    assert.equal(cfgWithDataDir.dbSelectionSource, 'explicit-data-dir');

    delete process.env.DATA_DIR;
    const cfgWithoutDataDir = getAppConfig();
    assert.equal(
      cfgWithoutDataDir.dbPath,
      path.join(dirAsDb, 'smart_compta.sqlite')
    );
    const db = initDatabase(cfgWithoutDataDir.dbPath);
    runMigrations(db);
    closeDb();
  });
});
