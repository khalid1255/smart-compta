import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runPgMigrations } from '../database/migrations-pg/index.ts';
import { PostgresDbAdapter } from '../database/pgPool.ts';
import { isValidPgIdentifier } from '../database/sqlHelpers.ts';

export interface VerifyPostgresStepAResult {
  passed: boolean;
  migrationsValidated: number;
  tablesVerified: number;
  leftoverSchemas: number;
}

const EXPECTED_TABLES_COUNT = 46;
const EXPECTED_MIGRATIONS_COUNT = 12;

export async function runPostgresStepAVerificationOnce(): Promise<VerifyPostgresStepAResult> {
  const testUrl = (process.env.TEST_POSTGRES_URL || '').trim();
  let passed = false;
  let migrationsValidated = 0;
  let tablesVerified = 0;
  let leftoverSchemas = 0;

  if (!testUrl) {
    console.log('POSTGRES_STEP_A_TEST=FAIL');
    console.log('POSTGRES_STEP_A_MIGRATIONS=0');
    console.log('POSTGRES_STEP_A_TABLES=0');
    console.log('POSTGRES_STEP_A_LEFTOVER_SCHEMAS=0');
    return {
      passed: false,
      migrationsValidated: 0,
      tablesVerified: 0,
      leftoverSchemas: 0,
    };
  }

  const schemaName = `test_step_a_${crypto.randomBytes(6).toString('hex')}`;
  if (
    !isValidPgIdentifier(schemaName) ||
    !schemaName.startsWith('test_step_a_') ||
    schemaName === 'public'
  ) {
    console.log('POSTGRES_STEP_A_TEST=FAIL');
    console.log('POSTGRES_STEP_A_MIGRATIONS=0');
    console.log('POSTGRES_STEP_A_TABLES=0');
    console.log('POSTGRES_STEP_A_LEFTOVER_SCHEMAS=0');
    return {
      passed: false,
      migrationsValidated: 0,
      tablesVerified: 0,
      leftoverSchemas: 0,
    };
  }

  let adminAdapter: PostgresDbAdapter | null = null;
  let isolatedAdapter: PostgresDbAdapter | null = null;
  let schemaCreated = false;

  try {
    adminAdapter = new PostgresDbAdapter({
      connectionString: testUrl,
      poolMax: 2,
    });

    const pingOk = await adminAdapter.ping();
    if (!pingOk) {
      throw new Error('PG_PING_FAILED');
    }

    const publicBefore = await adminAdapter.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );

    await adminAdapter.execScript(`CREATE SCHEMA "${schemaName}"`);
    schemaCreated = true;

    isolatedAdapter = new PostgresDbAdapter({
      connectionString: testUrl,
      poolMax: 4,
      schemaName,
    });

    const schemaRow = await isolatedAdapter.queryOne<{
      current_schema: string;
      search_path: string;
    }>(
      `SELECT current_schema() AS current_schema, current_setting('search_path') AS search_path`
    );
    if (
      schemaRow?.current_schema !== schemaName ||
      schemaRow.search_path.split(',').some((s) => s.trim() === 'public')
    ) {
      throw new Error('PG_SCHEMA_ISOLATION_FAILED');
    }

    // 1. Apply all 12 PostgreSQL migrations inside the isolated schema
    const firstRun = await runPgMigrations(isolatedAdapter);
    if (
      firstRun.totalMigrations !== EXPECTED_MIGRATIONS_COUNT ||
      firstRun.appliedVersions.length !== EXPECTED_MIGRATIONS_COUNT
    ) {
      throw new Error('PG_MIGRATIONS_COUNT_MISMATCH');
    }

    // 2. Verify idempotency on second run
    const secondRun = await runPgMigrations(isolatedAdapter);
    if (secondRun.appliedVersions.length !== 0) {
      throw new Error('PG_MIGRATIONS_NOT_IDEMPOTENT');
    }

    const migRows = await isolatedAdapter.queryAll<{ version: number }>(
      `SELECT version FROM schema_migrations ORDER BY version ASC`
    );
    const expectedVersions = Array.from(
      { length: EXPECTED_MIGRATIONS_COUNT },
      (_, i) => i + 1
    );
    if (
      migRows.length !== EXPECTED_MIGRATIONS_COUNT ||
      migRows.some((r, idx) => Number(r.version) !== expectedVersions[idx])
    ) {
      throw new Error('PG_SCHEMA_MIGRATIONS_MISMATCH');
    }
    migrationsValidated = migRows.length;

    // 3. Verify all 46 tables strictly inside the temporary schema
    const tablesRow = await isolatedAdapter.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.tables
       WHERE table_schema = ? AND table_type = 'BASE TABLE'`,
      [schemaName]
    );
    tablesVerified = Number(tablesRow?.cnt ?? 0);
    if (tablesVerified !== EXPECTED_TABLES_COUNT) {
      throw new Error('PG_TABLES_COUNT_MISMATCH');
    }

    // 4. Verify initial seed records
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

    if (
      settingsRow?.cnt !== 1 ||
      finSettingsRow?.cnt !== 1 ||
      taxRulesRow?.cnt !== 5 ||
      docCatsRow?.cnt !== 11 ||
      svcCatsRow?.cnt !== 8 ||
      expCatsRow?.cnt !== 12 ||
      gedCatsRow?.cnt !== 14
    ) {
      throw new Error('PG_SEED_COUNTS_MISMATCH');
    }

    // 5. Verify transaction commit + rollback + BIGINT number parsing
    await isolatedAdapter.transaction(async (tx) => {
      const inserted = await tx.queryOne<{ id: number }>(
        `INSERT INTO companies (company_name, legal_form, if_number, status)
         VALUES (?, 'SARL', 'VERIFY-PG-001', 'ACTIVE')
         RETURNING id`,
        ['Vérification PG SARL']
      );
      if (typeof inserted?.id !== 'number') {
        throw new Error('PG_INSERT_RETURNING_INVALID');
      }

      const cntRow = await tx.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM companies`
      );
      if (cntRow?.cnt !== 1 || typeof cntRow.cnt !== 'number') {
        throw new Error('PG_BIGINT_COUNT_INVALID');
      }
    });

    let rollbackCaught = false;
    try {
      await isolatedAdapter.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO companies (company_name, legal_form, if_number, status)
           VALUES (?, 'SARL', 'VERIFY-PG-ROLLBACK', 'ACTIVE')`,
          ['Rollback PG SARL']
        );
        throw new Error('FORCE_ROLLBACK');
      });
    } catch {
      rollbackCaught = true;
    }

    if (!rollbackCaught) {
      throw new Error('PG_ROLLBACK_NOT_TRIGGERED');
    }

    const afterRollback = await isolatedAdapter.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM companies`
    );
    if (afterRollback?.cnt !== 1) {
      throw new Error('PG_ROLLBACK_FAILED');
    }

    // 6. Confirm public schema table count was never modified
    const publicAfter = await adminAdapter.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );
    if (Number(publicAfter?.cnt ?? -1) !== Number(publicBefore?.cnt ?? -2)) {
      throw new Error('PG_PUBLIC_SCHEMA_CHANGED');
    }

    passed = true;
  } catch {
    passed = false;
  } finally {
    if (isolatedAdapter) {
      try {
        await isolatedAdapter.close();
      } catch {
        // Ignore close errors during cleanup
      }
    }

    if (adminAdapter) {
      try {
        if (schemaCreated) {
          await adminAdapter.execScript(
            `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`
          );
        }
        const leftoverRow = await adminAdapter.queryOne<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt
           FROM information_schema.schemata
           WHERE schema_name LIKE 'test_step_a_%'`
        );
        leftoverSchemas = Number(leftoverRow?.cnt ?? 0);
      } catch {
        leftoverSchemas = schemaCreated ? -1 : 0;
        passed = false;
      } finally {
        try {
          await adminAdapter.close();
        } catch {
          // Ignore close errors during cleanup
        }
      }
    }
  }

  console.log(`POSTGRES_STEP_A_TEST=${passed ? 'PASS' : 'FAIL'}`);
  console.log(`POSTGRES_STEP_A_MIGRATIONS=${migrationsValidated}`);
  console.log(`POSTGRES_STEP_A_TABLES=${tablesVerified}`);
  console.log(`POSTGRES_STEP_A_LEFTOVER_SCHEMAS=${leftoverSchemas}`);

  return {
    passed,
    migrationsValidated,
    tablesVerified,
    leftoverSchemas,
  };
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runPostgresStepAVerificationOnce()
    .then((result) => {
      process.exitCode = result.passed ? 0 : 1;
    })
    .catch(() => {
      console.log('POSTGRES_STEP_A_TEST=FAIL');
      console.log('POSTGRES_STEP_A_MIGRATIONS=0');
      console.log('POSTGRES_STEP_A_TABLES=0');
      console.log('POSTGRES_STEP_A_LEFTOVER_SCHEMAS=0');
      process.exitCode = 1;
    });
}
