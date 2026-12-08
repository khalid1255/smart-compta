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
  DatabaseBusyError,
  DatabaseShutdownTimeoutError,
  getActiveTransactionQueryable,
  runWithTransactionContext,
  type DatabaseAdapterDiagnostics,
  type DbAdapter,
  type DbCloseOptions,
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
  readonly owner: PostgresDbAdapter;
  private readonly isTxScoped: boolean;

  constructor(
    executor: Pick<PoolClient, 'query'>,
    owner: PostgresDbAdapter,
    isTxScoped: boolean
  ) {
    this.executor = executor;
    this.owner = owner;
    this.isTxScoped = isTxScoped;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    return this.owner.runTrackedOperation(this.isTxScoped, async () => {
      const pgSql = convertQuestionPlaceholdersToPg(sql);
      const res = this.isTxScoped
        ? await this.executor.query<QueryResultRow>(pgSql, params)
        : await this.owner.executeWithPoolOrSchemaClient(pgSql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    });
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
    return this.owner.runTrackedOperation(this.isTxScoped, async () => {
      const pgSql = convertQuestionPlaceholdersToPg(sql);
      const res = this.isTxScoped
        ? await this.executor.query<QueryResultRow>(pgSql, params)
        : await this.owner.executeWithPoolOrSchemaClient(pgSql, params);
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
    });
  }

  async execScript(sql: string): Promise<void> {
    await this.owner.runTrackedOperation(this.isTxScoped, async () => {
      if (this.isTxScoped) {
        await this.executor.query(sql);
      } else {
        await this.owner.executeWithPoolOrSchemaClient(sql);
      }
    });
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
  private activeOperations = 0;
  private activeTransactions = 0;
  private closing = false;
  private closed = false;
  private endPromise: Promise<void> | null = null;
  private deferredClosePromise: Promise<void> | null = null;
  private idleWaiters: Array<() => void> = [];
  private readonly schemaInitByClient = new WeakMap<PoolClient, Promise<void>>();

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

    this.pool.on('error', (err) => {
      console.error(
        'SMART COMPTA PG pool error:',
        sanitizeDbErrorMessage(err?.message || 'Erreur pool PostgreSQL')
      );
    });
  }

  private ensureClientSchema(client: PoolClient): Promise<void> {
    if (!this.schemaName) {
      return Promise.resolve();
    }
    const targetSchema = this.schemaName;
    if (!isValidPgIdentifier(targetSchema)) {
      return Promise.reject(new Error('Nom de schéma PostgreSQL invalide.'));
    }

    const existing = this.schemaInitByClient.get(client);
    if (existing) {
      return existing;
    }

    const initPromise = client
      .query(`SET search_path TO "${targetSchema}"`)
      .then(() => undefined)
      .catch((err) => {
        this.schemaInitByClient.delete(client);
        throw err;
      });

    this.schemaInitByClient.set(client, initPromise);
    return initPromise;
  }

  async executeWithPoolOrSchemaClient(
    sql: string,
    params?: unknown[]
  ) {
    if (!this.schemaName) {
      return params !== undefined
        ? this.pool.query<QueryResultRow>(sql, params)
        : this.pool.query<QueryResultRow>(sql);
    }

    const client = await this.pool.connect();
    try {
      await this.ensureClientSchema(client);
      return params !== undefined
        ? await client.query<QueryResultRow>(sql, params)
        : await client.query<QueryResultRow>(sql);
    } finally {
      client.release();
    }
  }

  hasActiveWork(): boolean {
    return this.activeOperations > 0 || this.activeTransactions > 0;
  }

  isClosing(): boolean {
    return this.closing;
  }

  isClosed(): boolean {
    return this.closed;
  }

  getActiveCounts(): { activeOperations: number; activeTransactions: number } {
    return {
      activeOperations: this.activeOperations,
      activeTransactions: this.activeTransactions,
    };
  }

  private isActiveTxInCurrentContext(): boolean {
    const active = getActiveTransactionQueryable();
    return active instanceof PgClientQueryable && active.owner === this;
  }

  private assertCanAccept(forActiveTx: boolean): void {
    if (this.closed) {
      throw new Error('Adaptateur PostgreSQL fermé.');
    }
    if (this.closing && !forActiveTx) {
      throw new DatabaseBusyError(
        'Base de données PostgreSQL en cours de fermeture.'
      );
    }
  }

  private notifyIdleIfDone(): void {
    if (!this.hasActiveWork() && this.idleWaiters.length > 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private waitForIdle(timeoutMs?: number): Promise<boolean> {
    if (!this.hasActiveWork()) {
      return Promise.resolve(true);
    }

    if (timeoutMs !== undefined && timeoutMs <= 0) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const onIdle = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(true);
      };

      this.idleWaiters.push(onIdle);

      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          const idx = this.idleWaiters.indexOf(onIdle);
          if (idx >= 0) {
            this.idleWaiters.splice(idx, 1);
          }
          resolve(!this.hasActiveWork());
        }, timeoutMs);
      }
    });
  }

  async runTrackedOperation<T>(
    isTxScoped: boolean,
    fn: () => Promise<T>
  ): Promise<T> {
    const allowedDuringClosing = isTxScoped || this.isActiveTxInCurrentContext();
    this.assertCanAccept(allowedDuringClosing);
    this.activeOperations += 1;
    try {
      return await fn();
    } finally {
      this.activeOperations -= 1;
      this.notifyIdleIfDone();
    }
  }

  private resolveQueryable(): DbQueryable {
    const activeTx = getActiveTransactionQueryable();
    if (activeTx instanceof PgClientQueryable && activeTx.owner === this) {
      return activeTx;
    }
    return new PgClientQueryable(this.pool, this, false);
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
    if (existingTx instanceof PgClientQueryable && existingTx.owner === this) {
      this.assertCanAccept(true);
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

    this.assertCanAccept(false);
    this.activeTransactions += 1;
    try {
      const client = await this.pool.connect();
      try {
        await this.ensureClientSchema(client);
        await client.query('BEGIN');
        const txQueryable = new PgClientQueryable(client, this, true);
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
    } finally {
      this.activeTransactions -= 1;
      this.notifyIdleIfDone();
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

  async verifyConnection(): Promise<void> {
    try {
      const row = await this.queryOne<{ ok: number }>('SELECT 1 AS ok');
      if (row?.ok !== 1) {
        throw new Error(
          'La requête de vérification SELECT 1 AS ok a retourné un résultat invalide.'
        );
      }
    } catch (err) {
      const safeMsg = sanitizeDbErrorMessage(
        err instanceof Error ? err.message : String(err)
      );
      throw new Error(`Connexion PostgreSQL impossible : ${safeMsg}`);
    }
  }

  private finalizePoolEndOnce(): Promise<void> {
    if (this.endPromise) {
      return this.endPromise;
    }
    this.endPromise = this.pool.end().then(() => {
      this.closed = true;
    });
    return this.endPromise;
  }

  async close(options?: DbCloseOptions): Promise<void> {
    this.closing = true;

    if (this.closed) {
      return this.endPromise ?? Promise.resolve();
    }

    if (this.hasActiveWork()) {
      const becameIdle = await this.waitForIdle(options?.timeoutMs);
      if (!becameIdle || this.hasActiveWork()) {
        if (!this.deferredClosePromise) {
          this.deferredClosePromise = this.waitForIdle(undefined).then(() =>
            this.finalizePoolEndOnce()
          );
        }
        throw new DatabaseShutdownTimeoutError({
          activeOperations: this.activeOperations,
          activeTransactions: this.activeTransactions,
          waitUntilClosed: this.deferredClosePromise,
          message:
            'Délai d’attente dépassé lors de la fermeture PostgreSQL : opérations actives en cours.',
        });
      }
    }

    const endP = this.finalizePoolEndOnce();
    if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = await Promise.race([
        endP.then(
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
      if (timedOut && !this.closed) {
        if (!this.deferredClosePromise) {
          this.deferredClosePromise = endP;
        }
        throw new DatabaseShutdownTimeoutError({
          activeOperations: this.activeOperations,
          activeTransactions: this.activeTransactions,
          waitUntilClosed: this.deferredClosePromise,
          message:
            'Délai d’attente dépassé lors de la fermeture physique du pool PostgreSQL.',
        });
      }
    }

    await endP;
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
