import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAppConfig, resetCachedDbResolution } from '../config/env.ts';
import {
  closeAsyncDb,
  getAsyncDb,
  getDatabaseDiagnostics,
  initAsyncDatabase,
  resolveDatabaseEngine,
} from '../database/connection.ts';
import { PG_MIGRATIONS, runPgMigrations } from '../database/migrations-pg/index.ts';
import { PostgresDbAdapter, resolvePgSslOption } from '../database/pgPool.ts';
import {
  convertQuestionPlaceholdersToPg,
  parsePgInt8,
  redactDatabaseUrl,
  sanitizeDbErrorMessage,
} from '../database/sqlHelpers.ts';
import { getActiveTransactionQueryable } from '../database/types.ts';

describe('SMART COMPTA — Étape A : Abstraction DB asynchrone, PostgreSQL & stockage séparé', () => {
  let tempDir: string;
  let originalEnv: Record<string, string | undefined>;

  before(() => {
    originalEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DB_ENGINE: process.env.DB_ENGINE,
      DB_PATH: process.env.DB_PATH,
      DATA_DIR: process.env.DATA_DIR,
      DOCUMENTS_DIR: process.env.DOCUMENTS_DIR,
      FILE_STORAGE_DRIVER: process.env.FILE_STORAGE_DRIVER,
      PERSISTENT_STORAGE_CONFIRMED: process.env.PERSISTENT_STORAGE_CONFIRMED,
      PG_SSL_MODE: process.env.PG_SSL_MODE,
      NODE_ENV: process.env.NODE_ENV,
    };
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-compta-step-a-'));
  });

  after(async () => {
    await closeAsyncDb();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetCachedDbResolution();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Sélectionne PostgreSQL quand DATABASE_URL est défini, conserve SQLite en secours et masque les identifiants', () => {
    delete process.env.DATABASE_URL;
    delete process.env.DB_ENGINE;
    delete process.env.DOCUMENTS_DIR;
    delete process.env.FILE_STORAGE_DRIVER;
    delete process.env.PERSISTENT_STORAGE_CONFIRMED;
    resetCachedDbResolution();

    assert.equal(resolveDatabaseEngine(), 'sqlite');
    const cfgDefault = getAppConfig();
    assert.equal(cfgDefault.isFileStoragePersistentConfirmed, false);
    assert.equal(cfgDefault.fileStorageDriver, 'local');

    process.env.DATABASE_URL =
      'postgresql://test_user:secret_pass_123@db-postgres-db-6b1320b0:5432/smartcompta';
    assert.equal(resolveDatabaseEngine(), 'postgres');

    process.env.DB_ENGINE = 'sqlite';
    assert.equal(resolveDatabaseEngine(), 'sqlite');

    process.env.DB_ENGINE = 'postgres';
    assert.equal(resolveDatabaseEngine(), 'postgres');

    // Separate file storage verification
    const customDocsDir = path.join(tempDir, 'isolated-ged-files');
    process.env.DOCUMENTS_DIR = customDocsDir;
    const cfgDocs = getAppConfig();
    assert.equal(cfgDocs.documentsDir, customDocsDir);
    assert.equal(cfgDocs.isFileStoragePersistentConfirmed, false);

    // Credentials must always be redacted
    const redacted = redactDatabaseUrl(process.env.DATABASE_URL);
    assert.equal(
      redacted,
      'postgresql://***:***@db-postgres-db-6b1320b0:5432/smartcompta'
    );
    assert.equal(redacted.includes('secret_pass_123'), false);
    assert.equal(redacted.includes('test_user'), false);

    const sanitizedErr = sanitizeDbErrorMessage(
      'Connection failed to postgresql://admin:supersecret@db-postgres-db-6b1320b0:5432/prod'
    );
    assert.equal(sanitizedErr.includes('supersecret'), false);
    assert.equal(
      sanitizedErr.includes('postgresql://***:***@db-postgres-db-6b1320b0:5432/prod'),
      true
    );

    const diag = getDatabaseDiagnostics();
    assert.equal(diag.postgresConfigured, true);
    assert.equal(diag.isFileStoragePersistentConfirmed, false);
  });

  it('2. Résout correctement les options SSL PostgreSQL et convertit ? -> $n sans altérer les littéraux', () => {
    assert.equal(
      resolvePgSslOption(
        'postgresql://u:p@db-postgres-db-6b1320b0:5432/app',
        'auto'
      ),
      false
    );
    assert.deepEqual(
      resolvePgSslOption(
        'postgresql://u:p@db.example.com:5432/app',
        'auto'
      ),
      { rejectUnauthorized: true }
    );
    assert.equal(
      resolvePgSslOption(
        'postgresql://u:p@db.example.com:5432/app?sslmode=disable',
        'auto'
      ),
      false
    );
    assert.deepEqual(
      resolvePgSslOption(
        'postgresql://u:p@db-postgres-db-6b1320b0:5432/app',
        'require'
      ),
      { rejectUnauthorized: false }
    );

    const sql = `
      -- ignorer ? dans un commentaire
      SELECT id, 'Pourquoi ?' AS question /* autre ? */
      FROM companies
      WHERE status = ? AND city = ?
    `;
    const converted = convertQuestionPlaceholdersToPg(sql);
    assert.ok(converted.includes("'Pourquoi ?'"));
    assert.ok(converted.includes('-- ignorer ? dans un commentaire'));
    assert.ok(converted.includes('/* autre ? */'));
    assert.ok(converted.includes('WHERE status = $1 AND city = $2'));

    assert.equal(parsePgInt8('0'), 0);
    assert.equal(parsePgInt8('425000'), 425000);
    assert.equal(typeof parsePgInt8('425000'), 'number');
    assert.equal(parsePgInt8('99999999999999999999'), '99999999999999999999');
  });

  it('3. Exécute les requêtes, transactions, SAVEPOINT et propagation AsyncLocalStorage via SqliteDbAdapter', async () => {
    delete process.env.DATABASE_URL;
    process.env.DB_ENGINE = 'sqlite';
    const sqliteFile = path.join(tempDir, 'adapter-test.sqlite');
    process.env.DATA_DIR = tempDir;
    process.env.DB_PATH = sqliteFile;
    resetCachedDbResolution();

    const adapter = await initAsyncDatabase({
      engine: 'sqlite',
      customDbPath: sqliteFile,
    });
    assert.equal(adapter.engine, 'sqlite');
    assert.equal(await adapter.ping(), true);
    assert.equal((await getAsyncDb()).engine, 'sqlite');

    await adapter.execScript(`
      CREATE TABLE step_a_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT NOT NULL
      );
    `);

    await adapter.transaction(async (tx) => {
      assert.ok(getActiveTransactionQueryable());
      await tx.execute('INSERT INTO step_a_items (label) VALUES (?)', ['Parent']);

      // Nested savepoint rollback must not abort outer transaction
      await assert.rejects(
        adapter.transaction(async (innerTx) => {
          await innerTx.execute('INSERT INTO step_a_items (label) VALUES (?)', [
            'ChildRollback',
          ]);
          throw new Error('force savepoint rollback');
        }),
        /force savepoint rollback/
      );

      // Context propagation: calling adapter.execute directly inside tx uses the active tx
      await adapter.execute('INSERT INTO step_a_items (label) VALUES (?)', [
        'AfterSavepoint',
      ]);
    });

    assert.equal(getActiveTransactionQueryable(), undefined);
    const rows = await adapter.queryAll<{ label: string }>(
      'SELECT label FROM step_a_items ORDER BY id ASC'
    );
    assert.deepEqual(
      rows.map((r) => r.label),
      ['Parent', 'AfterSavepoint']
    );

    // Outer rollback removes all changes
    await assert.rejects(
      adapter.transaction(async () => {
        await adapter.execute('INSERT INTO step_a_items (label) VALUES (?)', [
          'WillRollback',
        ]);
        throw new Error('force outer rollback');
      }),
      /force outer rollback/
    );

    const countRow = await adapter.queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM step_a_items'
    );
    assert.equal(countRow?.total, 2);

    await closeAsyncDb();
  });

  it('4. Valide les 12 migrations PostgreSQL (ordre séquentiel, zéro syntaxe SQLite, zéro référence IA/Gemini)', () => {
    assert.equal(PG_MIGRATIONS.length, 12);
    PG_MIGRATIONS.forEach((m, idx) => {
      assert.equal(m.version, idx + 1);
    });

    const migDir = path.join(process.cwd(), 'backend/src/database/migrations-pg');
    const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.ts'));
    assert.equal(files.length, 13); // index.ts + 12 migrations

    for (const file of files) {
      const content = fs.readFileSync(path.join(migDir, file), 'utf8');
      assert.equal(
        /\bAUTOINCREMENT\b|\bPRAGMA\b|\bINSERT\s+OR\s+IGNORE\b|datetime\s*\(\s*'now'\s*\)|\bCOLLATE\s+NOCASE\b|\bsqlite_master\b/i.test(
          content
        ),
        false,
        `Motif SQLite résiduel détecté dans ${file}`
      );
      assert.equal(
        /gemini|@google\/genai|aiAssistant|ai-assistant|Assistant Comptable/i.test(
          content
        ),
        false,
        `Référence IA/Gemini interdite détectée dans ${file}`
      );
    }
  });

  it('5. Vérifie la compatibilité native Node.js 22 (sans tsx) sur tous les modules Étape A', () => {
    const checkScript = `
      import './backend/src/config/env.ts';
      import './backend/src/database/types.ts';
      import './backend/src/database/sqlHelpers.ts';
      import './backend/src/database/pgPool.ts';
      import './backend/src/database/sqliteAdapter.ts';
      import './backend/src/database/connection.ts';
      import './backend/src/database/migrations-pg/index.ts';
      console.log('NODE22_OK');
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', checkScript],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.ok(output.includes('NODE22_OK'));
  });

  const livePgUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  it(
    '6. Teste PostgresDbAdapter et les migrations sur un schéma PostgreSQL isolé éphémère (si TEST_POSTGRES_URL est fourni)',
    { skip: !livePgUrl },
    async () => {
      const schemaName = `test_step_a_${crypto.randomBytes(6).toString('hex')}`;
      const adminAdapter = new PostgresDbAdapter({
        connectionString: livePgUrl,
        poolMax: 2,
      });

      await adminAdapter.execScript(`CREATE SCHEMA "${schemaName}"`);
      const isolatedAdapter = new PostgresDbAdapter({
        connectionString: livePgUrl,
        poolMax: 4,
        schemaName,
      });

      try {
        assert.equal(await isolatedAdapter.ping(), true);
        const schemaCheck = await isolatedAdapter.queryOne<{
          current_schema: string;
        }>(`SELECT current_schema() AS current_schema`);
        assert.equal(schemaCheck?.current_schema, schemaName);

        const firstRun = await runPgMigrations(isolatedAdapter);
        assert.equal(firstRun.totalMigrations, 12);
        assert.deepEqual(
          firstRun.appliedVersions,
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
        );

        const secondRun = await runPgMigrations(isolatedAdapter);
        assert.equal(secondRun.appliedVersions.length, 0);

        const migRows = await isolatedAdapter.queryAll<{ version: number }>(
          `SELECT version FROM schema_migrations ORDER BY version ASC`
        );
        assert.deepEqual(
          migRows.map((r) => r.version),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
        );

        const tablesCount = await isolatedAdapter.queryOne<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt
           FROM information_schema.tables
           WHERE table_schema = ? AND table_type = 'BASE TABLE'`,
          [schemaName]
        );
        // 45 active tables + schema_migrations (AI tables are intentionally absent)
        assert.equal(tablesCount?.cnt, 46);

        const [
          settingsRow,
          finSettingsRow,
          taxRulesRow,
          docCatsRow,
          svcCatsRow,
          expCatsRow,
          gedCatsRow,
        ] = await Promise.all([
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM settings`
          ),
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM financial_settings`
          ),
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM tax_reminder_settings`
          ),
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM document_categories`
          ),
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM service_categories`
          ),
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM expense_categories`
          ),
          isolatedAdapter.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM ged_categories`
          ),
        ]);
        assert.equal(settingsRow?.cnt, 1);
        assert.equal(finSettingsRow?.cnt, 1);
        assert.equal(taxRulesRow?.cnt, 5);
        assert.equal(docCatsRow?.cnt, 11);
        assert.equal(svcCatsRow?.cnt, 8);
        assert.equal(expCatsRow?.cnt, 12);
        assert.equal(gedCatsRow?.cnt, 14);

        // Verify BIGINT COUNT/SUM return JS numbers and transaction commit/rollback works cleanly
        await isolatedAdapter.transaction(async (tx) => {
          const ins = await tx.queryOne<{ id: number }>(
            `INSERT INTO companies (company_name, legal_form, if_number, status)
             VALUES (?, 'SARL', 'TEST-PG-001', 'ACTIVE')
             RETURNING id`,
            ['Société Test PG SARL']
          );
          assert.equal(typeof ins?.id, 'number');

          const countRes = await tx.queryOne<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM companies`
          );
          assert.equal(countRes?.cnt, 1);
          assert.equal(typeof countRes?.cnt, 'number');
        });

        await assert.rejects(
          isolatedAdapter.transaction(async (tx) => {
            await tx.execute(
              `INSERT INTO companies (company_name, legal_form, if_number, status)
               VALUES (?, 'SARL', 'TEST-PG-ROLLBACK', 'ACTIVE')`,
              ['Société Rollback SARL']
            );
            throw new Error('force pg rollback');
          }),
          /force pg rollback/
        );

        const afterRollback = await isolatedAdapter.queryOne<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM companies`
        );
        assert.equal(afterRollback?.cnt, 1);
      } finally {
        await isolatedAdapter.close();
        await adminAdapter.execScript(
          `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`
        );
        await adminAdapter.close();
      }
    }
  );
});
