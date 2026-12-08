import { Router } from 'express';
import { getAsyncDb } from '../database/connection.ts';

export function createHealthRouter(): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    try {
      const db = await getAsyncDb();
      const healthy = await db.ping();
      if (!healthy) {
        res.status(503).json({
          status: 'degraded',
          service: 'SMART COMPTA',
          timezone: 'Africa/Casablanca',
          timestamp: new Date().toISOString(),
        });
        return;
      }
      res.json({
        status: 'ok',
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
