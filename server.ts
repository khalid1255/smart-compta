import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createApiApp } from './backend/src/app.ts';
import { getAppConfig } from './backend/src/config/env.ts';
import {
  closeAsyncDb,
  closeDb,
  getDatabaseDiagnostics,
  initDatabase,
} from './backend/src/database/connection.ts';
import { runMigrations } from './backend/src/database/migrations/index.ts';
import { purgeExpiredSessions } from './backend/src/services/auth.service.ts';
import { runReminderAutomation } from './backend/src/services/taxReminders.service.ts';

async function startServer() {
  if (process.env.RUN_PG_STEP_A_VERIFY === '1') {
    try {
      const { runPostgresStepAVerificationOnce } = await import(
        './backend/src/scripts/verifyPostgresStepA.ts'
      );
      await runPostgresStepAVerificationOnce();
    } catch {
      console.log('POSTGRES_STEP_A_TEST=FAIL');
      console.log('POSTGRES_STEP_A_MIGRATIONS=0');
      console.log('POSTGRES_STEP_A_TABLES=0');
      console.log('POSTGRES_STEP_A_LEFTOVER_SCHEMAS=-1');
    }
  }

  const config = getAppConfig();
  const db = initDatabase(config.dbPath);
  const diagnostics = getDatabaseDiagnostics();
  console.log(
    `SMART COMPTA DB: engine=${diagnostics.engine} pgConfigured=${diagnostics.postgresConfigured} path=${diagnostics.dbPath} source=${diagnostics.selectionSource} fallback=${diagnostics.isFallbackActive} journal=${diagnostics.journalMode} fileStorage=${diagnostics.fileStorageDriver} storageConfirmed=${diagnostics.isFileStoragePersistentConfirmed}`
  );
  if (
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

  runMigrations(db);
  purgeExpiredSessions();
  try {
    runReminderAutomation();
  } catch {
    // Do not block server boot on transient reminder sweep issue
  }

  const app = createApiApp();
  const httpServer = http.createServer(app);

  if (config.nodeEnv !== 'production') {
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
  } else {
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

  // Periodic cleanup of expired sessions every hour
  setInterval(() => {
    try {
      purgeExpiredSessions();
    } catch {
      // Ignore transient errors
    }
  }, 60 * 60 * 1000).unref();

  // Periodic Phase 6 reminder & overdue automation sweep every 15 minutes
  setInterval(() => {
    try {
      runReminderAutomation();
    } catch {
      // Ignore transient errors
    }
  }, 15 * 60 * 1000).unref();

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    httpServer.close(() => {
      closeDb();
      void closeAsyncDb().finally(() => process.exit(0));
    });
    if (typeof httpServer.closeIdleConnections === 'function') {
      httpServer.closeIdleConnections();
    }
    setTimeout(() => {
      closeDb();
      void closeAsyncDb().finally(() => process.exit(0));
    }, 3000).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(
      `SMART COMPTA serveur démarré sur http://0.0.0.0:${config.port} (${config.nodeEnv})`
    );
  });
}

startServer().catch((err) => {
  console.error('Échec du démarrage du serveur SMART COMPTA:', err);
  process.exit(1);
});
