import type Database from 'better-sqlite3';
import {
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

class SqliteSyncQueryable implements DbQueryable {
  readonly engine = 'sqlite' as const;
  private readonly db: Database.Database;
  readonly owner: SqliteDbAdapter;
  private readonly isTxScoped: boolean;

  constructor(
    db: Database.Database,
    owner: SqliteDbAdapter,
    isTxScoped: boolean
  ) {
    this.db = db;
    this.owner = owner;
    this.isTxScoped = isTxScoped;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    return this.owner.runTrackedOperation(this.isTxScoped, () => {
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
    });
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    return this.owner.runTrackedOperation(this.isTxScoped, () => {
      const stmt = this.db.prepare(sql);
      if (stmt.reader) {
        const row = stmt.get(...params) as T | undefined;
        return row ?? null;
      }
      stmt.run(...params);
      return null;
    });
  }

  async queryAll<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const res = await this.query<T>(sql, params);
    return res.rows;
  }

  async execute(sql: string, params: unknown[] = []): Promise<ExecuteResult> {
    return this.owner.runTrackedOperation(this.isTxScoped, () => {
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
    });
  }

  async execScript(sql: string): Promise<void> {
    this.owner.runTrackedOperation(this.isTxScoped, () => {
      this.db.exec(sql);
    });
  }
}

export class SqliteDbAdapter implements DbAdapter {
  readonly engine = 'sqlite' as const;
  private readonly db: Database.Database;
  private readonly dbLabel: string;
  private readonly onClose?: () => void;
  private savepointCounter = 0;
  private activeOperations = 0;
  private activeTransactions = 0;
  private closing = false;
  private closed = false;
  private finalizePromise: Promise<void> | null = null;
  private deferredClosePromise: Promise<void> | null = null;
  private idleWaiters: Array<() => void> = [];
  private txLockChain: Promise<void> = Promise.resolve();

  constructor(
    db: Database.Database,
    dbLabel: string,
    onClose?: () => void
  ) {
    this.db = db;
    this.dbLabel = dbLabel;
    this.onClose = onClose;
  }

  hasActiveWork(): boolean {
    return this.activeOperations > 0 || this.activeTransactions > 0;
  }

  isClosing(): boolean {
    return this.closing;
  }

  isClosed(): boolean {
    return this.closed || !this.db.open;
  }

  getActiveCounts(): { activeOperations: number; activeTransactions: number } {
    return {
      activeOperations: this.activeOperations,
      activeTransactions: this.activeTransactions,
    };
  }

  markDetachedClosed(): void {
    this.closing = true;
    this.closed = true;
    this.notifyIdleIfDone();
  }

  private isActiveTxInCurrentContext(): boolean {
    const active = getActiveTransactionQueryable();
    return active instanceof SqliteSyncQueryable && active.owner === this;
  }

  private assertCanAccept(forActiveTx: boolean): void {
    if (this.closed || !this.db.open) {
      throw new Error('Adaptateur SQLite fermé.');
    }
    if (this.closing && !forActiveTx) {
      throw new Error('Base de données SQLite en cours de fermeture.');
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

  runTrackedOperation<T>(isTxScoped: boolean, fn: () => T): T {
    const allowedDuringClosing = isTxScoped || this.isActiveTxInCurrentContext();
    this.assertCanAccept(allowedDuringClosing);
    this.activeOperations += 1;
    try {
      return fn();
    } finally {
      this.activeOperations -= 1;
      this.notifyIdleIfDone();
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

  private finalizeCloseOnce(): Promise<void> {
    if (this.finalizePromise) {
      return this.finalizePromise;
    }

    this.finalizePromise = (async () => {
      if (this.closed) {
        return;
      }
      this.closed = true;
      if (this.onClose) {
        this.onClose();
      }
    })();

    return this.finalizePromise;
  }

  private getQueryable(): DbQueryable {
    const active = getActiveTransactionQueryable();
    if (active instanceof SqliteSyncQueryable && active.owner === this) {
      return active;
    }
    return new SqliteSyncQueryable(this.db, this, false);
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
    if (
      existingTx instanceof SqliteSyncQueryable &&
      existingTx.owner === this
    ) {
      this.assertCanAccept(true);
      this.savepointCounter += 1;
      const spName = `sp_sqlite_${this.savepointCounter}`;
      this.runTrackedOperation(true, () => {
        this.db.exec(`SAVEPOINT ${spName}`);
      });
      try {
        const result = await fn(existingTx);
        this.runTrackedOperation(true, () => {
          this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        });
        return result;
      } catch (err) {
        this.runTrackedOperation(true, () => {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        });
        throw err;
      }
    }

    this.assertCanAccept(false);

    const previousLock = this.txLockChain;
    let releaseLock!: () => void;
    this.txLockChain = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    await previousLock;
    try {
      this.assertCanAccept(false);
      this.activeTransactions += 1;
      const txQueryable = new SqliteSyncQueryable(this.db, this, true);

      try {
        this.db.exec('BEGIN IMMEDIATE');
      } catch (beginErr) {
        this.activeTransactions -= 1;
        this.notifyIdleIfDone();
        throw beginErr;
      }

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
      } finally {
        this.activeTransactions -= 1;
        this.notifyIdleIfDone();
      }
    } finally {
      releaseLock();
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

  async close(options?: DbCloseOptions): Promise<void> {
    this.closing = true;

    if (this.closed) {
      return this.finalizeCloseOnce();
    }

    if (!this.hasActiveWork()) {
      return this.finalizeCloseOnce();
    }

    const becameIdle = await this.waitForIdle(options?.timeoutMs);
    if (becameIdle && !this.hasActiveWork()) {
      return this.finalizeCloseOnce();
    }

    if (!this.deferredClosePromise) {
      this.deferredClosePromise = this.waitForIdle(undefined).then(() =>
        this.finalizeCloseOnce()
      );
    }

    throw new DatabaseShutdownTimeoutError({
      activeOperations: this.activeOperations,
      activeTransactions: this.activeTransactions,
      waitUntilClosed: this.deferredClosePromise,
    });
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
