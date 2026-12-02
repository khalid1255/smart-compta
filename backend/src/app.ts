import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { csrfProtection } from './middleware/csrf.ts';
import { attachAuthSession } from './middleware/auth.ts';
import { createSecurityHeadersMiddleware } from './middleware/securityHeaders.ts';
import { createAiRouter } from './routes/ai.routes.ts';
import { createAdminToolsRouter } from './routes/adminTools.routes.ts';
import { createAuthRouter } from './routes/auth.routes.ts';
import { createCatalogRouter } from './routes/catalog.routes.ts';
import { createClientsRouter } from './routes/clients.routes.ts';
import { createDashboardRouter } from './routes/dashboard.routes.ts';
import { createDeadlinesRouter } from './routes/deadlines.routes.ts';
import { createDocumentsRouter } from './routes/documents.routes.ts';
import { createFinanceRouter } from './routes/finance.routes.ts';
import { createHealthRouter } from './routes/health.routes.ts';
import { createLegalDossierRouter } from './routes/legalDossier.routes.ts';
import { createQuotationsRouter } from './routes/quotations.routes.ts';

export interface CreateAppOptions {
  loginMaxAttempts?: number;
  loginWindowMs?: number;
  aiMaxRequests?: number;
  aiWindowMs?: number;
}

export function createApiApp(options?: CreateAppOptions): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(createSecurityHeadersMiddleware());
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Attach verified session identity if present
  app.use('/api', attachAuthSession);

  // Enforce CSRF protection on all state-changing API routes
  app.use('/api', csrfProtection);

  // Mount API routes
  app.use('/api', createHealthRouter());
  app.use(
    '/api/auth',
    createAuthRouter({
      loginMaxAttempts: options?.loginMaxAttempts,
      loginWindowMs: options?.loginWindowMs,
    })
  );
  app.use('/api', createDashboardRouter());
  app.use('/api', createClientsRouter());
  app.use('/api', createDocumentsRouter());
  app.use('/api', createLegalDossierRouter());
  app.use('/api', createDeadlinesRouter());
  app.use('/api', createCatalogRouter());
  app.use('/api', createQuotationsRouter());
  app.use('/api', createFinanceRouter());
  app.use(
    '/api',
    createAiRouter({
      aiMaxRequests: options?.aiMaxRequests,
      aiWindowMs: options?.aiWindowMs,
    })
  );
  app.use('/api', createAdminToolsRouter());

  // Catch unknown /api routes with JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Point de terminaison API introuvable.' });
  });

  return app;
}
