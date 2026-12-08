import { Router, type Request } from 'express';
import { z } from 'zod';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import {
  createDeadlineAsync,
  DeadlineServiceError,
  deleteDeadlineAsync,
  duplicateDeadlineAsync,
  getAdminDeadlineByIdAsync,
  getCompanyDeadlinesTrackingAsync,
  listAdminDeadlinesAsync,
  listClientDeadlinesAsync,
  PRIMARY_TAX_CATEGORIES,
  setDeadlineStatusAsync,
  TAX_DEADLINE_CATEGORIES,
  updateDeadlineAsync,
  type TaxDeadlineStatus,
} from '../services/deadlines.service.ts';
import {
  createTaxTemplateAsync,
  deleteTaxTemplateAsync,
  generateDeadlinesFromTemplateAsync,
  listTaxTemplatesAsync,
  updateTaxTemplateAsync,
} from '../services/taxTemplates.service.ts';
import {
  listReminderLogsAsync,
  listReminderSettingsAsync,
  markReminderLogTreatedAsync,
  runReminderAutomationAsync,
  updateReminderSettingAsync,
} from '../services/taxReminders.service.ts';
import {
  getUnreadNotificationCountAsync,
  listNotificationsAsync,
  markAllNotificationsReadAsync,
  markNotificationReadAsync,
} from '../services/notifications.service.ts';
import { syncOverdueDocumentRequestsAsync } from '../services/documentWorkflow.service.ts';

const STATUS_ENUM = z.enum([
  'À venir',
  'À traiter',
  'En cours',
  'Déclarée',
  'Payée',
  'En retard',
  'Annulée',
]);

const optionalDateStr = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Format de date invalide (AAAA-MM-JJ).')
  .optional()
  .nullable()
  .or(z.literal(''));

const upsertDeadlineSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, "Le titre de l'échéance doit contenir au moins 2 caractères.")
    .max(180),
  taxCategory: z
    .string()
    .trim()
    .min(2, 'La catégorie fiscale est requise.')
    .max(80),
  description: z.string().trim().max(1000).optional().nullable(),
  dueDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date limite invalide (format AAAA-MM-JJ).'),
  status: STATUS_ENUM.optional(),
  isGlobal: z.boolean(),
  companyId: z.coerce.number().int().positive().optional().nullable(),
  targetCompanyIds: z
    .array(z.coerce.number().int().positive())
    .optional()
    .nullable(),
  periodLabel: z.string().trim().max(100).optional().nullable(),
  responsiblePerson: z.string().trim().max(120).optional().nullable(),
  internalNotes: z.string().trim().max(2000).optional().nullable(),
  declaredAt: optionalDateStr,
  paidAt: optionalDateStr,
  declarationReference: z.string().trim().max(120).optional().nullable(),
  paymentReference: z.string().trim().max(120).optional().nullable(),
});

const statusUpdateSchema = z.object({
  status: STATUS_ENUM,
  declaredAt: optionalDateStr,
  paidAt: optionalDateStr,
  declarationReference: z.string().trim().max(120).optional().nullable(),
  paymentReference: z.string().trim().max(120).optional().nullable(),
});

const duplicateSchema = z.object({
  dueDate: optionalDateStr,
  periodLabel: z.string().trim().max(100).optional().nullable(),
});

const upsertTemplateSchema = z.object({
  title: z.string().trim().min(2).max(180),
  taxCategory: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1000).optional().nullable(),
  frequency: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM']),
  customIntervalDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(366)
    .optional()
    .nullable(),
  dueDay: z.coerce.number().int().min(1).max(31).default(20),
  startDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date de début invalide (AAAA-MM-JJ).'),
  endDate: optionalDateStr,
  scopeType: z.enum(['GLOBAL', 'MULTI_COMPANY', 'SINGLE_COMPANY']),
  companyId: z.coerce.number().int().positive().optional().nullable(),
  targetCompanyIds: z
    .array(z.coerce.number().int().positive())
    .optional()
    .nullable(),
  responsiblePerson: z.string().trim().max(120).optional().nullable(),
  defaultStatus: z.enum(['À venir', 'À traiter']).optional(),
  isActive: z.boolean().optional(),
});

const generateTemplateSchema = z.object({
  horizonEndDate: optionalDateStr,
  referenceDate: optionalDateStr,
});

const updateReminderSettingSchema = z.object({
  label: z.string().trim().min(2).max(140).optional(),
  enabled: z.boolean(),
  offsetDays: z.coerce.number().int().min(-90).max(90).optional(),
  categories: z.array(z.string().trim().max(80)).optional(),
  companyIds: z.array(z.coerce.number().int().positive()).optional(),
  channelInternal: z.boolean().optional(),
  channelEmailPrepared: z.boolean().optional(),
  channelWhatsappPrepared: z.boolean().optional(),
});

const runRemindersSchema = z.object({
  referenceDate: optionalDateStr,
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

function parseId(raw: string | string[]): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!/^\d+$/.test(val)) return null;
  const num = Number(val);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function createDeadlinesRouter(): Router {
  const router = Router();

  // ================= ADMIN: TEMPLATES =================
  router.get(
    '/admin/deadlines/templates',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      const items = await listTaxTemplatesAsync();
      res.json({ items });
    })
  );

  router.post(
    '/admin/deadlines/templates',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = upsertTemplateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de modèle invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const template = await createTaxTemplateAsync({
          title: parsed.data.title,
          taxCategory: parsed.data.taxCategory,
          description: parsed.data.description,
          frequency: parsed.data.frequency,
          customIntervalDays: parsed.data.customIntervalDays ?? null,
          dueDay: parsed.data.dueDay,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate || null,
          scopeType: parsed.data.scopeType,
          companyId: parsed.data.companyId ?? null,
          targetCompanyIds: parsed.data.targetCompanyIds ?? null,
          responsiblePerson: parsed.data.responsiblePerson,
          defaultStatus: parsed.data.defaultStatus,
          isActive: parsed.data.isActive,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ template });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors de la création du modèle.',
        });
      }
    })
  );

  router.put(
    '/admin/deadlines/templates/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant modèle invalide.' });
        return;
      }

      const parsed = upsertTemplateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de modèle invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const template = await updateTaxTemplateAsync({
          templateId: id,
          title: parsed.data.title,
          taxCategory: parsed.data.taxCategory,
          description: parsed.data.description,
          frequency: parsed.data.frequency,
          customIntervalDays: parsed.data.customIntervalDays ?? null,
          dueDay: parsed.data.dueDay,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate || null,
          scopeType: parsed.data.scopeType,
          companyId: parsed.data.companyId ?? null,
          targetCompanyIds: parsed.data.targetCompanyIds ?? null,
          responsiblePerson: parsed.data.responsiblePerson,
          defaultStatus: parsed.data.defaultStatus,
          isActive: parsed.data.isActive,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ template });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors de la mise à jour du modèle.',
        });
      }
    })
  );

  router.delete(
    '/admin/deadlines/templates/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant modèle invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        await deleteTaxTemplateAsync({
          templateId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors de la suppression du modèle.',
        });
      }
    })
  );

  router.post(
    '/admin/deadlines/templates/:id/generate',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant modèle invalide.' });
        return;
      }

      const parsed = generateTemplateSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Paramètres de génération invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const result = await generateDeadlinesFromTemplateAsync({
          templateId: id,
          horizonEndDate: parsed.data.horizonEndDate || undefined,
          referenceDate: parsed.data.referenceDate || undefined,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors de la génération des échéances.',
        });
      }
    })
  );

  // ================= ADMIN: COMPANY TRACKING =================
  router.get(
    '/admin/deadlines/companies-tracking',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const companyIdParam = Number(req.query.companyId || 0);
      const pendingOnly = req.query.pendingOnly === 'true';
      const items = await getCompanyDeadlinesTrackingAsync({
        companyId:
          Number.isFinite(companyIdParam) && companyIdParam > 0
            ? companyIdParam
            : undefined,
        pendingOnly,
        category:
          typeof req.query.category === 'string'
            ? req.query.category
            : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  // ================= ADMIN: REMINDERS & AUTOMATION =================
  router.get(
    '/admin/deadlines/reminder-settings',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      const items = await listReminderSettingsAsync();
      res.json({ items });
    })
  );

  router.put(
    '/admin/deadlines/reminder-settings/:ruleKey',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const ruleKey = String(req.params.ruleKey || '').trim();
      if (!ruleKey || ruleKey.length > 50) {
        res.status(400).json({ error: 'Clé de règle invalide.' });
        return;
      }

      const parsed = updateReminderSettingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Configuration de rappel invalide.',
        });
        return;
      }

      const actor = getAdminActor(req);
      const updated = await updateReminderSettingAsync({
        ruleKey,
        label: parsed.data.label,
        enabled: parsed.data.enabled,
        offsetDays: parsed.data.offsetDays,
        categories: parsed.data.categories,
        companyIds: parsed.data.companyIds,
        channelInternal: parsed.data.channelInternal,
        channelEmailPrepared: parsed.data.channelEmailPrepared,
        channelWhatsappPrepared: parsed.data.channelWhatsappPrepared,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });

      if (!updated) {
        res.status(404).json({ error: 'Règle de rappel introuvable.' });
        return;
      }

      res.json({ setting: updated });
    })
  );

  router.get(
    '/admin/deadlines/reminder-logs',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const isTreatedRaw = String(req.query.isTreated || 'ALL').toUpperCase();
      const isTreated =
        isTreatedRaw === 'TREATED' || isTreatedRaw === 'UNTREATED'
          ? isTreatedRaw
          : 'ALL';

      const items = await listReminderLogsAsync({
        ruleKey:
          typeof req.query.ruleKey === 'string' ? req.query.ruleKey : undefined,
        isTreated,
        limit: Number(req.query.limit || 100) || 100,
      });
      res.json({ items });
    })
  );

  router.patch(
    '/admin/deadlines/reminder-logs/:id/treat',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant rappel invalide.' });
        return;
      }

      const isTreated = req.body?.isTreated !== false;
      const actor = getAdminActor(req);
      const log = await markReminderLogTreatedAsync({
        logId: id,
        isTreated,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });

      if (!log) {
        res.status(404).json({ error: 'Historique de rappel introuvable.' });
        return;
      }
      res.json({ log });
    })
  );

  router.post(
    '/admin/deadlines/reminders/run',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const parsed = runRemindersSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            "Date de référence invalide pour l'exécution.",
        });
        return;
      }

      const actor = getAdminActor(req);
      const summary = await runReminderAutomationAsync({
        referenceDate: parsed.data.referenceDate || undefined,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
        recordExecutionAudit: true,
      });
      res.json({ summary });
    })
  );

  // ================= ADMIN: NOTIFICATIONS CENTER =================
  router.get(
    '/admin/notifications',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const unreadOnly = req.query.unreadOnly === 'true';
      const items = await listNotificationsAsync({
        recipientRole: 'ADMIN',
        unreadOnly,
        category:
          typeof req.query.category === 'string' ? req.query.category : undefined,
        severity:
          typeof req.query.severity === 'string' ? req.query.severity : undefined,
        limit: Number(req.query.limit || 80) || 80,
      });
      const unreadCount = await getUnreadNotificationCountAsync('ADMIN');
      res.json({ items, unreadCount });
    })
  );

  router.patch(
    '/admin/notifications/:id/read',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant notification invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      const notification = await markNotificationReadAsync({
        notificationId: id,
        recipientRole: 'ADMIN',
        isRead: req.body?.isRead !== false,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      if (!notification) {
        res.status(404).json({ error: 'Notification introuvable.' });
        return;
      }
      const unreadCount = await getUnreadNotificationCountAsync('ADMIN');
      res.json({ notification, unreadCount });
    })
  );

  router.post(
    '/admin/notifications/read-all',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const actor = getAdminActor(req);
      const markedCount = await markAllNotificationsReadAsync({
        recipientRole: 'ADMIN',
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.json({ markedCount, unreadCount: 0 });
    })
  );

  // ================= ADMIN: DEADLINES CRUD =================
  router.get(
    '/admin/deadlines',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const companyIdParam = Number(req.query.companyId || 0);
      const scopeParam = String(req.query.scope || 'ALL').toUpperCase();
      const scope =
        scopeParam === 'GLOBAL' || scopeParam === 'COMPANY' ? scopeParam : 'ALL';

      const items = await listAdminDeadlinesAsync({
        companyId:
          Number.isFinite(companyIdParam) && companyIdParam > 0
            ? companyIdParam
            : undefined,
        scope,
        category:
          typeof req.query.category === 'string' ? req.query.category : undefined,
        status:
          typeof req.query.status === 'string' ? req.query.status : undefined,
        month: typeof req.query.month === 'string' ? req.query.month : undefined,
        year: typeof req.query.year === 'string' ? req.query.year : undefined,
        dateFrom:
          typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo:
          typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });

      res.json({
        items,
        categories: TAX_DEADLINE_CATEGORIES,
        primaryCategories: PRIMARY_TAX_CATEGORIES,
      });
    })
  );

  router.get(
    '/admin/deadlines/:id',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant échéance invalide.' });
        return;
      }
      const deadline = await getAdminDeadlineByIdAsync(id);
      if (!deadline) {
        res.status(404).json({ error: 'Échéance fiscale introuvable.' });
        return;
      }
      res.json({ deadline });
    })
  );

  router.post(
    '/admin/deadlines',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = upsertDeadlineSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            "Données d'échéance fiscale invalides.",
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const deadline = await createDeadlineAsync({
          title: parsed.data.title,
          taxCategory: parsed.data.taxCategory,
          description: parsed.data.description,
          dueDate: parsed.data.dueDate,
          status: (parsed.data.status || 'À venir') as TaxDeadlineStatus,
          isGlobal: parsed.data.isGlobal,
          companyId: parsed.data.companyId ?? null,
          targetCompanyIds: parsed.data.targetCompanyIds ?? null,
          periodLabel: parsed.data.periodLabel,
          responsiblePerson: parsed.data.responsiblePerson,
          internalNotes: parsed.data.internalNotes,
          declaredAt: parsed.data.declaredAt || null,
          paidAt: parsed.data.paidAt || null,
          declarationReference: parsed.data.declarationReference,
          paymentReference: parsed.data.paymentReference,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ deadline });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la création de l'échéance.",
        });
      }
    })
  );

  router.post(
    '/admin/deadlines/:id/duplicate',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant échéance invalide.' });
        return;
      }

      const parsed = duplicateSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Paramètres de duplication invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const deadline = await duplicateDeadlineAsync({
          deadlineId: id,
          dueDate: parsed.data.dueDate || undefined,
          periodLabel: parsed.data.periodLabel,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ deadline });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la duplication de l'échéance.",
        });
      }
    })
  );

  router.put(
    '/admin/deadlines/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant échéance invalide.' });
        return;
      }

      const parsed = upsertDeadlineSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            "Données d'échéance fiscale invalides.",
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const deadline = await updateDeadlineAsync({
          deadlineId: id,
          title: parsed.data.title,
          taxCategory: parsed.data.taxCategory,
          description: parsed.data.description,
          dueDate: parsed.data.dueDate,
          status: (parsed.data.status || 'À venir') as TaxDeadlineStatus,
          isGlobal: parsed.data.isGlobal,
          companyId: parsed.data.companyId ?? null,
          targetCompanyIds: parsed.data.targetCompanyIds ?? null,
          periodLabel: parsed.data.periodLabel,
          responsiblePerson: parsed.data.responsiblePerson,
          internalNotes: parsed.data.internalNotes,
          declaredAt:
            parsed.data.declaredAt !== undefined
              ? parsed.data.declaredAt || null
              : undefined,
          paidAt:
            parsed.data.paidAt !== undefined
              ? parsed.data.paidAt || null
              : undefined,
          declarationReference: parsed.data.declarationReference,
          paymentReference: parsed.data.paymentReference,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ deadline });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la mise à jour de l'échéance.",
        });
      }
    })
  );

  router.patch(
    '/admin/deadlines/:id/status',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant échéance invalide.' });
        return;
      }

      const parsed = statusUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Statut d'échéance invalide." });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const deadline = await setDeadlineStatusAsync({
          deadlineId: id,
          status: parsed.data.status as TaxDeadlineStatus,
          declaredAt:
            parsed.data.declaredAt !== undefined
              ? parsed.data.declaredAt || null
              : undefined,
          paidAt:
            parsed.data.paidAt !== undefined
              ? parsed.data.paidAt || null
              : undefined,
          declarationReference: parsed.data.declarationReference,
          paymentReference: parsed.data.paymentReference,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ deadline });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors du changement de statut.',
        });
      }
    })
  );

  router.delete(
    '/admin/deadlines/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant échéance invalide.' });
        return;
      }

      const actor = getAdminActor(req);
      try {
        await deleteDeadlineAsync({
          deadlineId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof DeadlineServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la suppression de l'échéance.",
        });
      }
    })
  );

  // ================= CLIENT ROUTES (READ-ONLY & ISOLATED) =================
  router.get(
    '/client/deadlines',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const items = await listClientDeadlinesAsync(req.auth.companyId, {
        category:
          typeof req.query.category === 'string' ? req.query.category : undefined,
        status:
          typeof req.query.status === 'string' ? req.query.status : undefined,
        month: typeof req.query.month === 'string' ? req.query.month : undefined,
        year: typeof req.query.year === 'string' ? req.query.year : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });

      res.json({
        items,
        categories: TAX_DEADLINE_CATEGORIES,
        primaryCategories: PRIMARY_TAX_CATEGORIES,
      });
    })
  );

  // ================= CLIENT NOTIFICATIONS (STRICTLY SCOPED) =================
  router.get(
    '/client/notifications',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      await syncOverdueDocumentRequestsAsync();

      const unreadOnly = req.query.unreadOnly === 'true';
      const notificationTypeFilter =
        typeof req.query.notificationType === 'string'
          ? req.query.notificationType
          : typeof req.query.eventType === 'string'
            ? req.query.eventType
            : undefined;
      const items = await listNotificationsAsync({
        recipientRole: 'CLIENT',
        companyId: req.auth.companyId,
        unreadOnly,
        notificationType: notificationTypeFilter,
        severity:
          typeof req.query.severity === 'string' ? req.query.severity : undefined,
        limit: Number(req.query.limit || 80) || 80,
      });
      const unreadCount = await getUnreadNotificationCountAsync(
        'CLIENT',
        req.auth.companyId
      );
      res.json({ items, unreadCount });
    })
  );

  router.patch(
    '/client/notifications/:id/read',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant notification invalide.' });
        return;
      }

      const notification = await markNotificationReadAsync({
        notificationId: id,
        recipientRole: 'CLIENT',
        companyId: req.auth.companyId,
        isRead: req.body?.isRead !== false,
        actorId: req.auth.companyId,
        actorLabel: `${req.auth.client.companyName} (${req.auth.client.ifNumber})`,
        ipAddress: getClientIp(req),
      });

      if (!notification) {
        res.status(404).json({ error: 'Notification introuvable.' });
        return;
      }

      const unreadCount = await getUnreadNotificationCountAsync(
        'CLIENT',
        req.auth.companyId
      );
      res.json({ notification, unreadCount });
    })
  );

  router.post(
    '/client/notifications/read-all',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const markedCount = await markAllNotificationsReadAsync({
        recipientRole: 'CLIENT',
        companyId: req.auth.companyId,
        actorId: req.auth.companyId,
        actorLabel: `${req.auth.client.companyName} (${req.auth.client.ifNumber})`,
        ipAddress: getClientIp(req),
      });
      const unreadCount = await getUnreadNotificationCountAsync(
        'CLIENT',
        req.auth.companyId
      );
      res.json({ markedCount, updatedCount: markedCount, unreadCount });
    })
  );

  return router;
}
