import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Express } from 'express';
import { createApiApp } from './backend/src/app.ts';
import { getAppConfig } from './backend/src/config/env.ts';
import {
  closeAsyncDb,
  hasActiveDatabaseWork,
  initializeServerDatabase,
  isAsyncAdapterClosing,
  isDatabasePhysicallyClosed,
} from './backend/src/database/connection.ts';
import type { DatabaseEngine } from './backend/src/database/types.ts';
import { purgeExpiredSessions } from './backend/src/services/auth.service.ts';
import { runReminderAutomationAsync } from './backend/src/services/taxReminders.service.ts';
import {
  executeGracefulShutdown,
  registerShutdownSignalHandlers,
} from './backend/src/utils/gracefulShutdown.ts';

export interface StartServerOptions {
  port?: number;
  host?: string;
  customDbPath?: string;
  schemaName?: string;
  disableVite?: boolean;
  registerSignals?: boolean;
  onExit?: (code: number) => void;
  sessionPurgeIntervalMs?: number;
  reminderIntervalMs?: number;
  httpTimeoutMs?: number;
  dbTimeoutMs?: number;
  failsafeTimeoutMs?: number;
}

export interface StartedServerHandle {
  engine: DatabaseEngine;
  port: number;
  app: Express;
  httpServer: http.Server;
  shutdown: () => Promise<number>;
}

export async function startServer(
  options: StartServerOptions = {}
): Promise<StartedServerHandle> {
  const config = getAppConfig();
  const initResult = await initializeServerDatabase({
    customDbPath: options.customDbPath,
    schemaName: options.schemaName,
  });
  const { engine, diagnostics, pgMigrations } = initResult;

  if (engine === 'postgres') {
    console.log(
      `SMART COMPTA DB: engine=${diagnostics.engine} pgConfigured=${diagnostics.postgresConfigured} target=${diagnostics.targetDescription || ''} poolMax=${diagnostics.poolMax ?? config.pgPoolMax} ssl=${Boolean(diagnostics.sslEnabled)} migrationsApplied=${pgMigrations?.appliedVersions.length ?? 0}/${pgMigrations?.totalMigrations ?? 0} fileStorage=${diagnostics.fileStorageDriver} storageConfirmed=${diagnostics.isFileStoragePersistentConfirmed}`
    );
  } else {
    console.log(
      `SMART COMPTA DB: engine=${diagnostics.engine} pgConfigured=${diagnostics.postgresConfigured} path=${diagnostics.dbPath} source=${diagnostics.selectionSource} fallback=${diagnostics.isFallbackActive} journal=${diagnostics.journalMode} fileStorage=${diagnostics.fileStorageDriver} storageConfirmed=${diagnostics.isFileStoragePersistentConfirmed}`
    );
  }

  if (
    engine === 'sqlite' &&
    config.nodeEnv === 'production' &&
    diagnostics.selectionSource !== 'explicit-db-path' &&
    diagnostics.selectionSource !== 'explicit-data-dir'
  ) {
    console.warn(
      'SMART COMPTA AVERTISSEMENT: DATA_DIR ou DB_PATH non défini explicitement en production.'
    );
  }
  if (
    config.nodeEnv === 'production' &&
    !config.isFileStoragePersistentConfirmed
  ) {
    console.warn(
      'SMART COMPTA AVERTISSEMENT: Stockage persistant des fichiers (GED / pièces jointes) non confirmé. Ne pas considérer /data comme persistant sans volume persistant dédié ou stockage externe.'
    );
  }

  await purgeExpiredSessions();
  try {
    await runReminderAutomationAsync();
  } catch {
    // Do not block server boot on transient reminder sweep issue
  }

  const app = createApiApp();
  const httpServer = http.createServer(app);

  if (config.nodeEnv !== 'production' && !options.disableVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr:
          process.env.DISABLE_HMR === 'true'
            ? false
            : { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (config.nodeEnv === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexHtmlPath)) {
      throw new Error(
        `Build frontend introuvable (${indexHtmlPath}). Exécutez le build avant de démarrer en production.`
      );
    }
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(indexHtmlPath);
    });
  }

  let shuttingDown = false;

  // Periodic cleanup of expired sessions every hour (non-overlapping, shutdown-safe)
  let sessionPurgeInFlight = false;
  const sessionPurgeTimer = setInterval(() => {
    if (shuttingDown || sessionPurgeInFlight || isAsyncAdapterClosing()) return;
    sessionPurgeInFlight = true;
    void purgeExpiredSessions()
      .catch(() => {
        // Ignore transient errors during background sweep or shutdown
      })
      .finally(() => {
        sessionPurgeInFlight = false;
      });
  }, options.sessionPurgeIntervalMs ?? 60 * 60 * 1000);
  sessionPurgeTimer.unref();

  // Periodic Phase 6 reminder & overdue automation sweep every 15 minutes (async, non-overlapping)
  let reminderSweepInFlight = false;
  const reminderTimer = setInterval(() => {
    if (shuttingDown || reminderSweepInFlight || isAsyncAdapterClosing()) return;
    reminderSweepInFlight = true;
    void runReminderAutomationAsync()
      .catch(() => {
        // Ignore transient errors during background sweep or shutdown
      })
      .finally(() => {
        reminderSweepInFlight = false;
      });
  }, options.reminderIntervalMs ?? 15 * 60 * 1000);
  reminderTimer.unref();

  let shutdownPromise: Promise<number> | null = null;
  let detachSignalHandlers: (() => void) | null = null;

  const shutdown = () => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;
    shutdownPromise = executeGracefulShutdown({
      httpServer,
      timers: [sessionPurgeTimer, reminderTimer],
      closeDatabase: (opts) => closeAsyncDb(opts),
      isDbBusy: () => hasActiveDatabaseWork(),
      isDbPhysicallyClosed: () => isDatabasePhysicallyClosed(),
      httpTimeoutMs: options.httpTimeoutMs ?? 2500,
      dbTimeoutMs: options.dbTimeoutMs ?? 2500,
      failsafeTimeoutMs: options.failsafeTimeoutMs ?? 6000,
      onExit:
        options.onExit ??
        ((code) => {
          process.exit(code);
        }),
    }).finally(() => {
      if (detachSignalHandlers) {
        detachSignalHandlers();
        detachSignalHandlers = null;
      }
    });
    return shutdownPromise;
  };

  if (options.registerSignals !== false) {
    detachSignalHandlers = registerShutdownSignalHandlers(() => shutdown());
  }

  const listenPort = options.port ?? config.port;
  const listenHost = options.host ?? '0.0.0.0';

  const actualPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('error', onError);
      clearInterval(sessionPurgeTimer);
      clearInterval(reminderTimer);
      if (detachSignalHandlers) {
        detachSignalHandlers();
        detachSignalHandlers = null;
      }
      reject(err);
    };
    httpServer.once('error', onError);
    httpServer.listen(listenPort, listenHost, () => {
      httpServer.off('error', onError);
      const addr = httpServer.address();
      const resolvedPort =
        addr && typeof addr === 'object' ? addr.port : listenPort;
      console.log(
        `SMART COMPTA serveur démarré sur http://${listenHost}:${resolvedPort} (${config.nodeEnv})`
      );
      resolve(resolvedPort);
    });
  });

  return {
    engine,
    port: actualPort,
    app,
    httpServer,
    shutdown,
  };
}

function isDirectEntrypoint(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return (
      fs.realpathSync(path.resolve(argv1)) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isDirectEntrypoint()) {
  startServer().catch((err) => {
    console.error('Échec du démarrage du serveur SMART COMPTA:', err);
    process.exit(1);
  });
}
