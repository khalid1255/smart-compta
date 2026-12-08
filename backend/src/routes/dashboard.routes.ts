import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import { getRecentAuditLogsAsync } from '../services/audit.service.ts';
import {
  getAdminDashboardStatsAsync,
  getClientOverviewAsync,
} from '../services/dashboard.service.ts';

export function createDashboardRouter(): Router {
  const router = Router();

  router.get(
    '/admin/dashboard',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      const stats = await getAdminDashboardStatsAsync();
      res.json(stats);
    })
  );

  router.get(
    '/admin/audit-logs',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const limitParam = Number(req.query.limit || 50);
      const limit = Number.isFinite(limitParam) ? limitParam : 50;
      const logs = await getRecentAuditLogsAsync(limit);
      res.json({ logs });
    })
  );

  router.get(
    '/client/overview',
    requireClient,
    asyncHandler(async (req, res) => {
      if (!req.auth || req.auth.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      // Strict isolation: companyId comes exclusively from verified server-side session
      const overview = await getClientOverviewAsync(req.auth.companyId);
      if (!overview) {
        res.status(404).json({ error: 'Entreprise introuvable.' });
        return;
      }

      res.json(overview);
    })
  );

  return router;
}
