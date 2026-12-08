import { Router, type Request } from 'express';
import { z } from 'zod';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin } from '../middleware/auth.ts';
import {
  archiveServiceAsync,
  CatalogServiceError,
  createCategoryAsync,
  createServiceAsync,
  deleteCategoryAsync,
  deleteServiceAsync,
  listCategoriesAsync,
  listServicesAsync,
  PRICING_MODE_LABELS,
  updateCategoryAsync,
  updateServiceAsync,
  type PricingMode,
} from '../services/catalog.service.ts';
import {
  getBusinessSettingsAsync,
  SettingsServiceError,
  updateBusinessSettingsAsync,
} from '../services/settings.service.ts';

const PRICING_MODE_ENUM = z.enum(['FIXED', 'VARIABLE', 'MANUAL', 'ON_REQUEST']);

const categorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Le nom de la catégorie doit contenir au moins 2 caractères.')
    .max(100),
  description: z.string().trim().max(500).optional().nullable(),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
});

const serviceSchema = z.object({
  categoryId: z.coerce
    .number()
    .int()
    .positive('Veuillez sélectionner une catégorie.'),
  name: z
    .string()
    .trim()
    .min(2, 'Le nom de la prestation doit contenir au moins 2 caractères.')
    .max(180),
  description: z.string().trim().max(1000).optional().nullable(),
  pricingMode: PRICING_MODE_ENUM,
  defaultPrice: z
    .union([
      z.number().finite().min(0, 'Le prix ne peut pas être négatif.').max(100_000_000),
      z.null(),
    ])
    .optional(),
  unitLabel: z.string().trim().max(40).optional().nullable(),
  isActive: z.boolean().optional(),
});

const businessSettingsSchema = z.object({
  cabinetName: z
    .string()
    .trim()
    .min(2, 'La raison sociale du cabinet est requise.')
    .max(150),
  legalNotice: z.string().trim().max(400).optional().nullable(),
  logoUrl: z.string().optional().nullable(),
  address: z.string().trim().max(250).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().max(120).optional().nullable(),
  ifNumber: z.string().trim().max(40).optional().nullable(),
  iceNumber: z.string().trim().max(40).optional().nullable(),
  rcNumber: z.string().trim().max(40).optional().nullable(),
  currency: z.string().trim().min(2).max(6).optional(),
  timezone: z.string().trim().min(2).max(80).optional(),
  defaultTvaRate: z.coerce.number().finite().min(0).max(100),
  quotationPrefix: z.string().trim().min(2).max(10),
  quotationValidityDays: z.coerce.number().int().min(1).max(365),
  defaultPaymentTerms: z.string().trim().max(800).optional().nullable(),
  defaultConditions: z.string().trim().max(1200).optional().nullable(),
  sessionTtlHours: z.coerce.number().int().min(1).max(168).optional(),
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

export function createCatalogRouter(): Router {
  const router = Router();

  // ================= CATEGORIES (ADMIN ONLY) =================
  router.get(
    '/admin/catalog/categories',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const includeInactive = req.query.includeInactive !== 'false';
      res.json({
        categories: await listCategoriesAsync({ includeInactive }),
        pricingModes: PRICING_MODE_LABELS,
      });
    })
  );

  router.post(
    '/admin/catalog/categories',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = categorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Catégorie invalide.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const category = await createCategoryAsync({
          name: parsed.data.name,
          description: parsed.data.description,
          sortOrder: parsed.data.sortOrder,
          isActive: parsed.data.isActive,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ category });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la création de catégorie.' });
      }
    })
  );

  router.put(
    '/admin/catalog/categories/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant de catégorie invalide.' });
        return;
      }

      const parsed = categorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Catégorie invalide.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const category = await updateCategoryAsync({
          id,
          name: parsed.data.name,
          description: parsed.data.description,
          sortOrder: parsed.data.sortOrder,
          isActive: parsed.data.isActive ?? true,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ category });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la mise à jour.' });
      }
    })
  );

  router.delete(
    '/admin/catalog/categories/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant de catégorie invalide.' });
        return;
      }

      const actor = getAdminActor(req);
      try {
        await deleteCategoryAsync({
          id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la suppression.' });
      }
    })
  );

  // ================= SERVICES (ADMIN ONLY) =================
  router.get(
    '/admin/catalog/services',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const categoryIdParam = Number(req.query.categoryId || 0);
      const statusRaw = String(req.query.status || 'ALL').toUpperCase();
      const status =
        statusRaw === 'ACTIVE' ||
        statusRaw === 'INACTIVE' ||
        statusRaw === 'ARCHIVED'
          ? statusRaw
          : 'ALL';

      const result = await listServicesAsync({
        categoryId:
          Number.isFinite(categoryIdParam) && categoryIdParam > 0
            ? categoryIdParam
            : undefined,
        pricingMode:
          typeof req.query.pricingMode === 'string'
            ? req.query.pricingMode
            : undefined,
        status,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 50),
      });

      res.json(result);
    })
  );

  router.post(
    '/admin/catalog/services',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = serviceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Prestation invalide.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const service = await createServiceAsync({
          categoryId: parsed.data.categoryId,
          name: parsed.data.name,
          description: parsed.data.description,
          pricingMode: parsed.data.pricingMode as PricingMode,
          defaultPrice: parsed.data.defaultPrice ?? null,
          unitLabel: parsed.data.unitLabel,
          isActive: parsed.data.isActive,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ service });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la création de prestation.' });
      }
    })
  );

  router.put(
    '/admin/catalog/services/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant prestation invalide.' });
        return;
      }

      const parsed = serviceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Prestation invalide.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const service = await updateServiceAsync({
          id,
          categoryId: parsed.data.categoryId,
          name: parsed.data.name,
          description: parsed.data.description,
          pricingMode: parsed.data.pricingMode as PricingMode,
          defaultPrice: parsed.data.defaultPrice ?? null,
          unitLabel: parsed.data.unitLabel,
          isActive: parsed.data.isActive ?? true,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ service });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la modification.' });
      }
    })
  );

  router.post(
    '/admin/catalog/services/:id/archive',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant prestation invalide.' });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const service = await archiveServiceAsync({
          id,
          archived: true,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ service });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: "Erreur lors de l'archivage." });
      }
    })
  );

  router.post(
    '/admin/catalog/services/:id/restore',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant prestation invalide.' });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const service = await archiveServiceAsync({
          id,
          archived: false,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ service });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la restauration.' });
      }
    })
  );

  router.delete(
    '/admin/catalog/services/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant prestation invalide.' });
        return;
      }

      const actor = getAdminActor(req);
      try {
        await deleteServiceAsync({
          id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof CatalogServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la suppression.' });
      }
    })
  );

  // ================= BUSINESS SETTINGS (ADMIN ONLY) =================
  router.get(
    '/admin/settings/business',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      res.json({ settings: await getBusinessSettingsAsync() });
    })
  );

  router.put(
    '/admin/settings/business',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = businessSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Paramètres invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const settings = await updateBusinessSettingsAsync({
          cabinetName: parsed.data.cabinetName,
          legalNotice: parsed.data.legalNotice,
          logoUrl: parsed.data.logoUrl,
          address: parsed.data.address,
          city: parsed.data.city,
          phone: parsed.data.phone,
          email: parsed.data.email,
          ifNumber: parsed.data.ifNumber,
          iceNumber: parsed.data.iceNumber,
          rcNumber: parsed.data.rcNumber,
          currency: parsed.data.currency,
          timezone: parsed.data.timezone,
          defaultTvaRate: parsed.data.defaultTvaRate,
          quotationPrefix: parsed.data.quotationPrefix,
          quotationValidityDays: parsed.data.quotationValidityDays,
          defaultPaymentTerms: parsed.data.defaultPaymentTerms,
          defaultConditions: parsed.data.defaultConditions,
          sessionTtlHours: parsed.data.sessionTtlHours,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ settings });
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
          error: 'Erreur lors de la sauvegarde des paramètres.',
        });
      }
    })
  );

  return router;
}
