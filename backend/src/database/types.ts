import { AsyncLocalStorage } from 'node:async_hooks';

export type DatabaseEngine = 'postgres' | 'sqlite';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface ExecuteResult {
  rowCount: number;
  lastInsertId?: number | null;
}

export interface DbCloseOptions {
  timeoutMs?: number;
}

export class DatabaseBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseBusyError';
  }
}

export class DatabaseShutdownTimeoutError extends Error {
  activeOperations: number;
  activeTransactions: number;
  waitUntilClosed: Promise<void>;

  constructor(params: {
    activeOperations: number;
    activeTransactions: number;
    waitUntilClosed: Promise<void>;
    message?: string;
  }) {
    super(
      params.message ||
        `Délai d’attente dépassé lors de la fermeture DB (${params.activeOperations} opération(s), ${params.activeTransactions} transaction(s) active(s)).`
    );
    this.name = 'DatabaseShutdownTimeoutError';
    this.activeOperations = params.activeOperations;
    this.activeTransactions = params.activeTransactions;
    this.waitUntilClosed = params.waitUntilClosed;
  }
}

export interface DatabaseAdapterDiagnostics {
  engine: DatabaseEngine;
  connected: boolean;
  targetDescription: string;
  poolMax?: number;
  sslEnabled?: boolean;
  journalMode?: string | null;
}

export interface DbQueryable {
  readonly engine: DatabaseEngine;
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
  queryOne<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T | null>;
  queryAll<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<ExecuteResult>;
  execScript(sql: string): Promise<void>;
}

export interface DbAdapter extends DbQueryable {
  transaction<T>(fn: (tx: DbQueryable) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(options?: DbCloseOptions): Promise<void>;
  getDiagnostics(): DatabaseAdapterDiagnostics;
}

const txStorage = new AsyncLocalStorage<DbQueryable>();

export function runWithTransactionContext<T>(
  tx: DbQueryable,
  fn: () => Promise<T>
): Promise<T> {
  return txStorage.run(tx, fn);
}

export function getActiveTransactionQueryable(): DbQueryable | undefined {
  return txStorage.getStore();
}
