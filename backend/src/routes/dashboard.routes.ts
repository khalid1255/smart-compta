import { Router } from 'express';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import { getRecentAuditLogs } from '../services/audit.service.ts';
import {
  getAdminDashboardStats,
  getClientOverview,
} from '../services/dashboard.service.ts';

export function createDashboardRouter(): Router {
  const router = Router();

  router.get('/admin/dashboard', requireAdmin, (_req, res) => {
    const stats = getAdminDashboardStats();
    res.json(stats);
  });

  router.get('/admin/audit-logs', requireAdmin, (req, res) => {
    const limitParam = Number(req.query.limit || 50);
    const limit = Number.isFinite(limitParam) ? limitParam : 50;
    const logs = getRecentAuditLogs(limit);
    res.json({ logs });
  });

  router.get('/client/overview', requireClient, (req, res) => {
    if (!req.auth || req.auth.role !== 'CLIENT') {
      res.status(403).json({ error: 'Accès refusé.' });
      return;
    }

    // Strict isolation: companyId comes exclusively from verified server-side session
    const overview = getClientOverview(req.auth.companyId);
    if (!overview) {
      res.status(404).json({ error: 'Entreprise introuvable.' });
      return;
    }

    res.json(overview);
  });

  return router;
}
