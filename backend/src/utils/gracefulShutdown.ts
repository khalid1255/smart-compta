import {
  DatabaseShutdownTimeoutError,
  type DbCloseOptions,
} from '../database/types.ts';

export interface ShutdownHttpServer {
  close: (callback?: (err?: Error) => void) => unknown;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
  listening?: boolean;
}

export interface GracefulShutdownOptions {
  httpServer?: ShutdownHttpServer | null;
  timers?: Array<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>>;
  closeDatabase: (options?: DbCloseOptions) => Promise<void>;
  isDbBusy: () => boolean;
  isDbPhysicallyClosed: () => boolean;
  httpTimeoutMs?: number;
  dbTimeoutMs?: number;
  failsafeTimeoutMs?: number;
  onExit: (code: number) => void;
  logger?: Pick<Console, 'error' | 'warn'>;
}

export function registerShutdownSignalHandlers(
  onSignal: (signal: NodeJS.Signals) => Promise<number> | void,
  target: Pick<NodeJS.Process, 'on' | 'off'> = process,
  logger: Pick<Console, 'error'> = console
): () => void {
  const invokeSignal = (signal: NodeJS.Signals) => {
    try {
      const result = onSignal(signal);
      Promise.resolve(result).catch((err) => {
        logger.error(
          `SMART COMPTA arrêt (${signal}): erreur non interceptée durant la procédure d’arrêt; processus maintenu sans sortie prématurée:`,
          err
        );
      });
    } catch (err) {
      logger.error(
        `SMART COMPTA arrêt (${signal}): exception synchrone durant la procédure d’arrêt; processus maintenu sans sortie prématurée:`,
        err
      );
    }
  };

  const handleSigint = () => {
    invokeSignal('SIGINT');
  };
  const handleSigterm = () => {
    invokeSignal('SIGTERM');
  };

  target.on('SIGINT', handleSigint);
  target.on('SIGTERM', handleSigterm);

  return () => {
    target.off('SIGINT', handleSigint);
    target.off('SIGTERM', handleSigterm);
  };
}

function closeHttpServerBounded(
  httpServer: ShutdownHttpServer,
  timeoutMs: number,
  logger: Pick<Console, 'error' | 'warn'>
): Promise<boolean> {
  if (httpServer.listening === false) {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      logger.error(
        'SMART COMPTA arrêt: délai d’attente dépassé lors de la fermeture du serveur HTTP.'
      );
      if (typeof httpServer.closeAllConnections === 'function') {
        try {
          httpServer.closeAllConnections();
        } catch {
          // Ignore connection termination errors
        }
      }
      resolve(false);
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    try {
      httpServer.close((err?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) {
          logger.error(
            'SMART COMPTA arrêt: erreur lors de la fermeture du serveur HTTP:',
            err
          );
          resolve(false);
          return;
        }
        resolve(true);
      });

      if (typeof httpServer.closeIdleConnections === 'function') {
        httpServer.closeIdleConnections();
      }
    } catch (err) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        logger.error(
          'SMART COMPTA arrêt: exception lors de la fermeture du serveur HTTP:',
          err
        );
        resolve(false);
      }
    }
  });
}

export async function executeGracefulShutdown(
  opts: GracefulShutdownOptions
): Promise<number> {
  const logger = opts.logger ?? console;
  const httpTimeoutMs = opts.httpTimeoutMs ?? 2500;
  const dbTimeoutMs = opts.dbTimeoutMs ?? 2500;
  const failsafeTimeoutMs = opts.failsafeTimeoutMs ?? 6000;

  let exitCode = 0;
  let settled = false;
  let waitingForDeferredDb = false;
  let dbCloseSettled = false;
  let failsafeTimer: ReturnType<typeof setTimeout> | null = null;
  // Explicit referenced handle keeping Node.js event loop alive until physical DB closure is confirmed
  let keepAliveHandle: ReturnType<typeof setInterval> | null = setInterval(
    () => {},
    60_000
  );

  const releaseKeepAlive = () => {
    if (keepAliveHandle) {
      clearInterval(keepAliveHandle);
      keepAliveHandle = null;
    }
  };

  const finish = (code: number): number => {
    if (!opts.isDbPhysicallyClosed()) {
      logger.error(
        'SMART COMPTA arrêt: tentative de sortie bloquée car la fermeture physique de la base de données n’est pas confirmée.'
      );
      throw new Error(
        'Fermeture physique de la base de données non confirmée avant sortie du processus.'
      );
    }
    if (failsafeTimer) {
      clearTimeout(failsafeTimer);
      failsafeTimer = null;
    }
    releaseKeepAlive();
    if (!settled) {
      settled = true;
      opts.onExit(code);
    }
    return code;
  };

  failsafeTimer = setTimeout(() => {
    if (settled) {
      return;
    }

    if (waitingForDeferredDb || opts.isDbBusy()) {
      exitCode = 1;
      logger.warn(
        'SMART COMPTA arrêt: opération ou transaction DB encore active au-delà du délai de sécurité; processus maintenu actif jusqu’à fermeture physique confirmée.'
      );
      return;
    }

    if (!opts.isDbPhysicallyClosed() || !dbCloseSettled) {
      exitCode = 1;
      logger.error(
        'SMART COMPTA arrêt: fermeture physique de la DB toujours en attente au délai de sécurité (même sans opération active); processus maintenu actif sans arrêt prématuré.'
      );
      return;
    }

    exitCode = 1;
    logger.error(
      'SMART COMPTA arrêt: délai maximal global atteint après confirmation de fermeture physique DB; arrêt avec code 1.'
    );
    finish(1);
  }, failsafeTimeoutMs);

  for (const timer of opts.timers ?? []) {
    clearInterval(timer as ReturnType<typeof setInterval>);
    clearTimeout(timer as ReturnType<typeof setTimeout>);
  }

  if (opts.httpServer) {
    const httpClean = await closeHttpServerBounded(
      opts.httpServer,
      httpTimeoutMs,
      logger
    );
    if (!httpClean) {
      exitCode = 1;
    }
  }

  try {
    await opts.closeDatabase({ timeoutMs: dbTimeoutMs });
    dbCloseSettled = true;
  } catch (err) {
    exitCode = 1;
    if (err instanceof DatabaseShutdownTimeoutError) {
      waitingForDeferredDb = true;
      logger.error(
        `SMART COMPTA arrêt: attente de finalisation DB différée (${err.activeOperations} opération(s), ${err.activeTransactions} transaction(s) active(s)).`
      );
      try {
        await err.waitUntilClosed;
      } catch (deferredErr) {
        logger.error(
          'SMART COMPTA arrêt: erreur lors de la fermeture différée de la DB:',
          deferredErr
        );
      } finally {
        waitingForDeferredDb = false;
        dbCloseSettled = true;
      }
    } else {
      dbCloseSettled = true;
      logger.error(
        'SMART COMPTA arrêt: erreur lors de la fermeture de la DB:',
        err
      );
    }
  }

  if (!opts.isDbPhysicallyClosed()) {
    exitCode = 1;
    logger.error(
      'SMART COMPTA arrêt: fermeture physique de la base de données non confirmée après closeDatabase; onExit non appelé.'
    );
    throw new Error(
      'Fermeture physique de la base de données non confirmée.'
    );
  }

  return finish(exitCode);
}
