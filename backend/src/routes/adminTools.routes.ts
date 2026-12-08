import fs from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin } from '../middleware/auth.ts';
import { getAuthStatus } from '../services/auth.service.ts';
import {
  assertSqliteBackupMode,
  BackupServiceError,
  createDatabaseBackup,
  getBackupForDownloadAsync,
  listDatabaseBackupsAsync,
  restoreDatabaseBackup,
} from '../services/backup.service.ts';
import {
  exportAuditLogsCsvAsync,
  exportCashMovementsCsvAsync,
  exportClientsCsvAsync,
  exportExpensesCsvAsync,
  exportInvoicesCsvAsync,
  exportPaymentsCsvAsync,
  exportQuotationsCsvAsync,
} from '../services/csvExport.service.ts';
import { getCasablancaToday } from '../services/deadlines.service.ts';
import {
  getFinancialSettingsAsync,
  listExpenseCategoriesAsync,
} from '../services/financialSettings.service.ts';
import {
  getBusinessSettingsAsync,
  SettingsServiceError,
  updateSecuritySettingsAsync,
} from '../services/settings.service.ts';
import { listReminderSettingsAsync } from '../services/taxReminders.service.ts';

const securitySettingsSchema = z.object({
  sessionTtlHours: z.coerce
    .number()
    .int()
    .min(1, 'La durée de session doit être d’au moins 1 heure.')
    .max(168, 'La durée de session ne peut pas dépasser 168 heures (7 jours).'),
});

const restoreBodySchema = z.object({
  confirmation: z
    .string()
    .trim()
    .min(1, 'Veuillez saisir RESTAURER pour confirmer.'),
});

function getClientIp(req: Request): string | null {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.ip || null;
}

function getAdminActor(req: Request): { id: number | null; label: string } {
  if (req.auth?.role === 'ADMIN') {
    return { id: req.auth.admin.id, label: req.auth.admin.email };
  }
  return { id: null, label: 'admin' };
}

function parsePositiveQueryId(raw: unknown): number | undefined {
  const n = Number(raw || 0);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function parseOptionalIsoDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : undefined;
}

function sendCsvResponse(res: Response, resource: string, csv: string): void {
  const today = getCasablancaToday();
  const safeResource = resource.replace(/[^a-z0-9_-]/gi, '_');
  const buffer = Buffer.from(csv, 'utf8');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="smart_compta_${safeResource}_${today}.csv"`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}

function handleBackupUploadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 100 * 1024 * 1024, // 100 Mo max for SQLite backup upload
      files: 1,
    },
  }).single('file');

  upload(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(400).json({
        error: 'Fichier de sauvegarde trop volumineux (maximum 100 Mo).',
      });
      return;
    }
    res.status(400).json({
      error: 'Erreur lors de la réception du fichier de sauvegarde.',
    });
  });
}

function requireSqliteBackupModeMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  try {
    assertSqliteBackupMode();
    next();
  } catch (err) {
    if (err instanceof BackupServiceError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  }
}

export function createAdminToolsRouter(): Router {
  const router = Router();

  // ================= UNIFIED SETTINGS OVERVIEW & SECURITY =================
  router.get(
    '/admin/settings/overview',
    requireAdmin,
    asyncHandler(async (req, res) => {
      if (!req.auth || req.auth.role !== 'ADMIN') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const [business, authStatus, finance, expenseCategories, reminders] =
        await Promise.all([
          getBusinessSettingsAsync(),
          getAuthStatus(),
          getFinancialSettingsAsync(),
          listExpenseCategoriesAsync(),
          listReminderSettingsAsync(),
        ]);

      res.json({
        business,
        finance,
        expenseCategories,
        reminders,
        security: {
          sessionTtlHours: business.sessionTtlHours,
          envControlled: authStatus.envControlled,
          adminConfigured: authStatus.adminConfigured,
          csrfProtectionEnabled: true,
          cookieMode: 'HttpOnly',
        },
      });
    })
  );

  router.put(
    '/admin/settings/security',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = securitySettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Paramètres de sécurité invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const security = await updateSecuritySettingsAsync({
          sessionTtlHours: parsed.data.sessionTtlHours,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ security });
      } catch (err) {
        if (err instanceof SettingsServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la mise à jour des paramètres de sécurité.',
        });
      }
    })
  );

  // ================= ADMIN CSV EXPORTS =================
  router.get(
    '/admin/exports/clients.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const statusRaw = String(req.query.status || 'ALL').toUpperCase();
      const status =
        statusRaw === 'ACTIVE' ||
        statusRaw === 'SUSPENDED' ||
        statusRaw === 'ARCHIVED'
          ? statusRaw
          : 'ALL';

      const { csv } = await exportClientsCsvAsync({
        status,
        legalForm:
          typeof req.query.legalForm === 'string'
            ? req.query.legalForm
            : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'clients', csv);
    })
  );

  router.get(
    '/admin/exports/quotations.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const { csv } = await exportQuotationsCsvAsync({
        companyId: parsePositiveQueryId(req.query.companyId),
        status:
          typeof req.query.status === 'string' ? req.query.status : undefined,
        dateFrom: parseOptionalIsoDate(req.query.dateFrom),
        dateTo: parseOptionalIsoDate(req.query.dateTo),
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'devis', csv);
    })
  );

  router.get(
    '/admin/exports/invoices.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const { csv } = await exportInvoicesCsvAsync({
        companyId: parsePositiveQueryId(req.query.companyId),
        status:
          typeof req.query.status === 'string' ? req.query.status : undefined,
        dateFrom: parseOptionalIsoDate(req.query.dateFrom),
        dateTo: parseOptionalIsoDate(req.query.dateTo),
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'factures', csv);
    })
  );

  router.get(
    '/admin/exports/payments.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const { csv } = await exportPaymentsCsvAsync({
        companyId: parsePositiveQueryId(req.query.companyId),
        invoiceId: parsePositiveQueryId(req.query.invoiceId),
        paymentMethod:
          typeof req.query.paymentMethod === 'string'
            ? req.query.paymentMethod
            : undefined,
        dateFrom: parseOptionalIsoDate(req.query.dateFrom),
        dateTo: parseOptionalIsoDate(req.query.dateTo),
        includeVoided: req.query.includeVoided === 'true',
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'paiements', csv);
    })
  );

  router.get(
    '/admin/exports/expenses.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const { csv } = await exportExpensesCsvAsync({
        categoryId: parsePositiveQueryId(req.query.categoryId),
        paymentStatus:
          typeof req.query.paymentStatus === 'string'
            ? req.query.paymentStatus
            : undefined,
        dateFrom: parseOptionalIsoDate(req.query.dateFrom),
        dateTo: parseOptionalIsoDate(req.query.dateTo),
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'depenses', csv);
    })
  );

  router.get(
    '/admin/exports/cash-movements.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const { csv } = await exportCashMovementsCsvAsync({
        dateFrom: parseOptionalIsoDate(req.query.dateFrom),
        dateTo: parseOptionalIsoDate(req.query.dateTo),
        direction:
          typeof req.query.direction === 'string'
            ? req.query.direction
            : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'tresorerie', csv);
    })
  );

  router.get(
    '/admin/exports/audit-logs.csv',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const { csv } = await exportAuditLogsCsvAsync({
        role: typeof req.query.role === 'string' ? req.query.role : undefined,
        dateFrom: parseOptionalIsoDate(req.query.dateFrom),
        dateTo: parseOptionalIsoDate(req.query.dateTo),
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: parsePositiveQueryId(req.query.limit),
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      sendCsvResponse(res, 'journal_audit', csv);
    })
  );

  // ================= ADMIN DATABASE BACKUPS & RESTORE =================
  router.get(
    '/admin/backups',
    requireAdmin,
    requireSqliteBackupModeMiddleware,
    asyncHandler(async (_req, res, next) => {
      try {
        const data = await listDatabaseBackupsAsync();
        res.json(data);
      } catch (err) {
        if (err instanceof BackupServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la récupération des sauvegardes.',
        });
      }
    })
  );

  router.post(
    '/admin/backups',
    requireAdmin,
    requireSqliteBackupModeMiddleware,
    asyncHandler(async (req, res, next) => {
      const actor = getAdminActor(req);
      const notes =
        typeof req.body?.notes === 'string' && req.body.notes.trim()
          ? req.body.notes.trim().slice(0, 240)
          : null;
      try {
        const backup = await createDatabaseBackup({
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
          kind: 'MANUAL',
          notes,
        });
        res.status(201).json({ backup });
      } catch (err) {
        if (err instanceof BackupServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la création de la sauvegarde.',
        });
      }
    })
  );

  router.get(
    '/admin/backups/:filename/download',
    requireAdmin,
    requireSqliteBackupModeMiddleware,
    asyncHandler(async (req, res, next) => {
      const actor = getAdminActor(req);
      const filename = String(req.params.filename || '');
      try {
        const file = await getBackupForDownloadAsync({
          filename,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(file.sizeBytes));
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${file.filename}"`
        );
        res.setHeader('Cache-Control', 'private, no-store');
        fs.createReadStream(file.filePath).pipe(res);
      } catch (err) {
        if (err instanceof BackupServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors du téléchargement de la sauvegarde.',
        });
      }
    })
  );

  router.post(
    '/admin/backups/:filename/restore',
    requireAdmin,
    requireSqliteBackupModeMiddleware,
    asyncHandler(async (req, res, next) => {
      const parsed = restoreBodySchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Confirmation explicite requise.',
        });
        return;
      }

      const actor = getAdminActor(req);
      const filename = String(req.params.filename || '');
      try {
        const result = await restoreDatabaseBackup({
          filename,
          confirmation: parsed.data.confirmation,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof BackupServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la restauration de la sauvegarde.',
        });
      }
    })
  );

  router.post(
    '/admin/backups/restore-upload',
    requireAdmin,
    requireSqliteBackupModeMiddleware,
    handleBackupUploadMiddleware,
    asyncHandler(async (req, res, next) => {
      if (!req.file) {
        res.status(400).json({
          error: 'Veuillez sélectionner un fichier .sqlite à restaurer.',
        });
        return;
      }

      const confirmation =
        typeof req.body?.confirmation === 'string'
          ? req.body.confirmation
          : '';
      const actor = getAdminActor(req);

      try {
        const result = await restoreDatabaseBackup({
          uploadedBuffer: req.file.buffer,
          uploadedFilename: req.file.originalname,
          confirmation,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof BackupServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la restauration depuis le fichier importé.',
        });
      }
    })
  );

  return router;
}
