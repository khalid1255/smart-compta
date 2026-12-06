import pg from 'pg';
import type {
  Pool as PgPool,
  PoolClient,
  PoolConfig,
  QueryResultRow,
} from 'pg';
import type { PgSslMode } from '../config/env.ts';
import {
  convertQuestionPlaceholdersToPg,
  isValidPgIdentifier,
  parsePgInt8,
  redactDatabaseUrl,
  sanitizeDbErrorMessage,
} from './sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  runWithTransactionContext,
  type DatabaseAdapterDiagnostics,
  type DbAdapter,
  type DbQueryable,
  type ExecuteResult,
  type QueryResult,
} from './types.ts';

const { Pool, types } = pg;

let typeParsersConfigured = false;

export function ensurePgTypeParsers(): void {
  if (typeParsersConfigured) return;
  // INT8 (OID 20): COUNT(*), SUM(INTEGER), etc. -> safe JS number
  types.setTypeParser(20, (val: string) => parsePgInt8(val));
  // DATE (OID 1082): preserve canonical YYYY-MM-DD without local timezone shift
  types.setTypeParser(1082, (val: string) => val);
  // TIMESTAMPTZ (OID 1184): normalize to UTC ISO-8601 string
  types.setTypeParser(1184, (val: string) => new Date(val).toISOString());
  typeParsersConfigured = true;
}

function isPrivateOrInternalHost(hostname: string): boolean {
  const host = (hostname || '').toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    !host.includes('.')
  ) {
    return true;
  }
  if (/^10\./.test(host) || /^192\.168\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const secondOctet = Number(m172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }
  return false;
}

export function resolvePgSslOption(
  connectionString: string,
  sslMode: PgSslMode = 'auto'
): PoolConfig['ssl'] {
  let effectiveMode = sslMode;
  let hostname = '';

  try {
    const parsed = new URL(connectionString);
    hostname = parsed.hostname;
    const urlSslMode = (parsed.searchParams.get('sslmode') || '')
      .trim()
      .toLowerCase();
    if (effectiveMode === 'auto' && urlSslMode) {
      if (urlSslMode === 'disable') effectiveMode = 'disable';
      else if (urlSslMode === 'verify-full') effectiveMode = 'verify-full';
      else if (
        urlSslMode === 'require' ||
        urlSslMode === 'verify-ca' ||
        urlSslMode === 'prefer'
      ) {
        effectiveMode = 'require';
      }
    }
  } catch {
    // Fallback to provided sslMode if URL parsing fails
  }

  if (effectiveMode === 'disable') return false;
  if (effectiveMode === 'verify-full') return { rejectUnauthorized: true };
  if (effectiveMode === 'require') return { rejectUnauthorized: false };

  // Auto mode: internal/private DockHosting network (e.g. db-postgres-db-6b1320b0:5432) uses non-TLS by default
  if (isPrivateOrInternalHost(hostname)) {
    return false;
  }
  return { rejectUnauthorized: true };
}

class PgClientQueryable implements DbQueryable {
  readonly engine = 'postgres' as const;
  private readonly executor: Pick<PoolClient, 'query'>;

  constructor(executor: Pick<PoolClient, 'query'>) {
    this.executor = executor;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    const pgSql = convertQuestionPlaceholdersToPg(sql);
    const res = await this.executor.query<QueryResultRow>(pgSql, params);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length,
    };
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    const res = await this.query<T>(sql, params);
    return res.rows[0] ?? null;
  }

  async queryAll<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const res = await this.query<T>(sql, params);
    return res.rows;
  }

  async execute(sql: string, params: unknown[] = []): Promise<ExecuteResult> {
    const pgSql = convertQuestionPlaceholdersToPg(sql);
    const res = await this.executor.query<QueryResultRow>(pgSql, params);
    const firstRow = res.rows[0] as Record<string, unknown> | undefined;
    const rawId = firstRow?.id;
    return {
      rowCount: res.rowCount ?? 0,
      lastInsertId:
        typeof rawId === 'number'
          ? rawId
          : typeof rawId === 'string' && /^\d+$/.test(rawId)
            ? Number(rawId)
            : null,
    };
  }

  async execScript(sql: string): Promise<void> {
    await this.executor.query(sql);
  }
}

export interface PostgresAdapterOptions {
  connectionString: string;
  poolMax?: number;
  sslMode?: PgSslMode;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  schemaName?: string;
}

export class PostgresDbAdapter implements DbAdapter {
  readonly engine = 'postgres' as const;
  private readonly pool: PgPool;
  private readonly redactedTarget: string;
  private readonly poolMax: number;
  private readonly sslEnabled: boolean;
  private readonly schemaName?: string;
  private savepointCounter = 0;
  private closed = false;

  constructor(options: PostgresAdapterOptions) {
    if (!options.connectionString || !options.connectionString.trim()) {
      throw new Error(
        'DATABASE_URL est requis pour initialiser la connexion PostgreSQL.'
      );
    }

    ensurePgTypeParsers();

    if (options.schemaName && !isValidPgIdentifier(options.schemaName)) {
      throw new Error('Nom de schéma PostgreSQL invalide.');
    }

    this.schemaName = options.schemaName;
    this.poolMax = options.poolMax ?? 10;
    const sslOption = resolvePgSslOption(
      options.connectionString,
      options.sslMode ?? 'auto'
    );
    this.sslEnabled = Boolean(sslOption);
    this.redactedTarget = redactDatabaseUrl(options.connectionString);

    this.pool = new Pool({
      connectionString: options.connectionString,
      max: this.poolMax,
      idleTimeoutMillis: options.idleTimeoutMs ?? 30_000,
      connectionTimeoutMillis: options.connectionTimeoutMs ?? 10_000,
      ssl: sslOption,
    });

    if (this.schemaName) {
      const targetSchema = this.schemaName;
      this.pool.on('connect', (client) => {
        void client.query(`SET search_path TO "${targetSchema}"`).catch((err) => {
          console.error(
            'SMART COMPTA PG schema init error:',
            sanitizeDbErrorMessage(err?.message || '')
          );
        });
      });
    }

    this.pool.on('error', (err) => {
      console.error(
        'SMART COMPTA PG pool error:',
        sanitizeDbErrorMessage(err?.message || 'Erreur pool PostgreSQL')
      );
    });
  }

  private resolveQueryable(): DbQueryable {
    const activeTx = getActiveTransactionQueryable();
    if (activeTx && activeTx.engine === 'postgres') {
      return activeTx;
    }
    return new PgClientQueryable(this.pool);
  }

  query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    return this.resolveQueryable().query<T>(sql, params);
  }

  queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    return this.resolveQueryable().queryOne<T>(sql, params);
  }

  queryAll<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    return this.resolveQueryable().queryAll<T>(sql, params);
  }

  execute(sql: string, params: unknown[] = []): Promise<ExecuteResult> {
    return this.resolveQueryable().execute(sql, params);
  }

  execScript(sql: string): Promise<void> {
    return this.resolveQueryable().execScript(sql);
  }

  async transaction<T>(fn: (tx: DbQueryable) => Promise<T>): Promise<T> {
    const existingTx = getActiveTransactionQueryable();
    if (existingTx && existingTx.engine === 'postgres') {
      this.savepointCounter += 1;
      const spName = `sp_sc_${this.savepointCounter}`;
      await existingTx.execScript(`SAVEPOINT ${spName}`);
      try {
        const result = await fn(existingTx);
        await existingTx.execScript(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        await existingTx.execScript(`ROLLBACK TO SAVEPOINT ${spName}`);
        throw err;
      }
    }

    const client = await this.pool.connect();
    try {
      if (this.schemaName) {
        await client.query(`SET search_path TO "${this.schemaName}"`);
      }
      await client.query('BEGIN');
      const txQueryable = new PgClientQueryable(client);
      const result = await runWithTransactionContext(txQueryable, () =>
        fn(txQueryable)
      );
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure on broken socket
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    try {
      const row = await this.queryOne<{ ok: number }>('SELECT 1 AS ok');
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }

  getDiagnostics(): DatabaseAdapterDiagnostics {
    return {
      engine: 'postgres',
      connected: !this.closed,
      targetDescription: this.schemaName
        ? `${this.redactedTarget} (schema=${this.schemaName})`
        : this.redactedTarget,
      poolMax: this.poolMax,
      sslEnabled: this.sslEnabled,
    };
  }
}
