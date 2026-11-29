import { Router } from 'express';
import { getDb } from '../database/connection.ts';

export function createHealthRouter(): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    try {
      const db = getDb();
      const row = db.prepare('SELECT 1 as ok').get() as { ok: number };
      res.json({
        status: row.ok === 1 ? 'ok' : 'degraded',
        service: 'SMART COMPTA',
        timezone: 'Africa/Casablanca',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'error',
        service: 'SMART COMPTA',
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
