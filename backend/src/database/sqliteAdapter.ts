import type Database from 'better-sqlite3';
import {
  getActiveTransactionQueryable,
  runWithTransactionContext,
  type DatabaseAdapterDiagnostics,
  type DbAdapter,
  type DbQueryable,
  type ExecuteResult,
  type QueryResult,
} from './types.ts';

class SqliteSyncQueryable implements DbQueryable {
  readonly engine = 'sqlite' as const;
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    const stmt = this.db.prepare(sql);
    if (stmt.reader) {
      const rows = stmt.all(...params) as T[];
      return {
        rows,
        rowCount: rows.length,
      };
    }
    const info = stmt.run(...params);
    return {
      rows: [],
      rowCount: info.changes,
    };
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    if (stmt.reader) {
      const row = stmt.get(...params) as T | undefined;
      return row ?? null;
    }
    stmt.run(...params);
    return null;
  }

  async queryAll<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const res = await this.query<T>(sql, params);
    return res.rows;
  }

  async execute(sql: string, params: unknown[] = []): Promise<ExecuteResult> {
    const stmt = this.db.prepare(sql);
    if (stmt.reader) {
      const rows = stmt.all(...params) as Array<Record<string, unknown>>;
      const rawId = rows[0]?.id;
      return {
        rowCount: rows.length,
        lastInsertId: typeof rawId === 'number' ? rawId : null,
      };
    }
    const info = stmt.run(...params);
    return {
      rowCount: info.changes,
      lastInsertId:
        typeof info.lastInsertRowid === 'bigint'
          ? Number(info.lastInsertRowid)
          : info.lastInsertRowid,
    };
  }

  async execScript(sql: string): Promise<void> {
    this.db.exec(sql);
  }
}

export class SqliteDbAdapter implements DbAdapter {
  readonly engine = 'sqlite' as const;
  private readonly db: Database.Database;
  private readonly dbLabel: string;
  private readonly onClose?: () => void;
  private savepointCounter = 0;
  private closed = false;

  constructor(
    db: Database.Database,
    dbLabel: string,
    onClose?: () => void
  ) {
    this.db = db;
    this.dbLabel = dbLabel;
    this.onClose = onClose;
  }

  private getQueryable(): DbQueryable {
    const active = getActiveTransactionQueryable();
    if (active && active.engine === 'sqlite') {
      return active;
    }
    return new SqliteSyncQueryable(this.db);
  }

  query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    return this.getQueryable().query<T>(sql, params);
  }

  queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    return this.getQueryable().queryOne<T>(sql, params);
  }

  queryAll<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    return this.getQueryable().queryAll<T>(sql, params);
  }

  execute(sql: string, params: unknown[] = []): Promise<ExecuteResult> {
    return this.getQueryable().execute(sql, params);
  }

  execScript(sql: string): Promise<void> {
    return this.getQueryable().execScript(sql);
  }

  async transaction<T>(fn: (tx: DbQueryable) => Promise<T>): Promise<T> {
    const existingTx = getActiveTransactionQueryable();
    if (existingTx && existingTx.engine === 'sqlite') {
      this.savepointCounter += 1;
      const spName = `sp_sqlite_${this.savepointCounter}`;
      this.db.exec(`SAVEPOINT ${spName}`);
      try {
        const result = await fn(existingTx);
        this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        throw err;
      }
    }

    const txQueryable = new SqliteSyncQueryable(this.db);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = await runWithTransactionContext(txQueryable, () =>
        fn(txQueryable)
      );
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if already rolled back
      }
      throw err;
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
    if (this.onClose) {
      this.onClose();
    }
  }

  getDiagnostics(): DatabaseAdapterDiagnostics {
    let journalMode: string | null = null;
    if (!this.closed && this.db.open) {
      try {
        journalMode = String(this.db.pragma('journal_mode', { simple: true }));
      } catch {
        journalMode = null;
      }
    }
    return {
      engine: 'sqlite',
      connected: !this.closed && this.db.open,
      targetDescription: this.dbLabel,
      journalMode,
    };
  }
}
