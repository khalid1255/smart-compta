import { Router, type Request } from 'express';
import { z } from 'zod';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin } from '../middleware/auth.ts';
import {
  archiveCompanyAsync,
  ClientServiceError,
  createCompanyAsync,
  deleteCompanySafelyAsync,
  getCompanyDetailsAsync,
  listCompaniesAsync,
  resetCompanyAccessCodeAsync,
  setCompanyStatusAsync,
  updateCompanyAsync,
} from '../services/clients.service.ts';

const upsertCompanySchema = z.object({
  companyName: z
    .string()
    .trim()
    .min(2, 'La raison sociale doit contenir au moins 2 caractères.')
    .max(160),
  legalForm: z
    .string()
    .trim()
    .min(2, 'La forme juridique est requise.')
    .max(60),
  ifNumber: z
    .string()
    .trim()
    .min(4, "L'Identifiant Fiscal (IF) doit contenir au moins 4 caractères.")
    .max(30),
  iceNumber: z
    .string()
    .trim()
    .max(30)
    .optional()
    .nullable()
    .refine(
      (val) => !val || val.length >= 5,
      "L'ICE doit contenir au moins 5 caractères (15 chiffres au Maroc)."
    ),
  rcNumber: z.string().trim().max(40).optional().nullable(),
  cnssNumber: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(255).optional().nullable(),
  city: z.string().trim().max(100).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z
    .string()
    .trim()
    .max(160)
    .optional()
    .nullable()
    .refine(
      (val) => !val || z.string().email().safeParse(val).success,
      'Adresse email invalide.'
    ),
  mainActivity: z.string().trim().max(160).optional().nullable(),
  taxRegime: z.string().trim().max(120).optional().nullable(),
  accountingNotes: z.string().trim().max(4000).optional().nullable(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  customAccessCode: z
    .string()
    .trim()
    .optional()
    .nullable()
    .refine(
      (val) => !val || val.length >= 8,
      "Le code d'accès personnalisé doit contenir au moins 8 caractères."
    ),
});

const statusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED']),
});

const resetCodeSchema = z.object({
  customAccessCode: z
    .string()
    .trim()
    .optional()
    .nullable()
    .refine(
      (val) => !val || val.length >= 8,
      "Le code d'accès doit contenir au moins 8 caractères."
    ),
});

const deleteSchema = z.object({
  confirmIfNumber: z
    .string()
    .trim()
    .min(1, "La confirmation par l'Identifiant Fiscal (IF) est requise."),
});

function getClientIp(req: Request): string | null {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || null;
}

function getActor(req: Request): { id: number | null; label: string } {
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

export function createClientsRouter(): Router {
  const router = Router();

  router.use('/admin/clients', requireAdmin);

  router.get(
    '/admin/clients',
    asyncHandler(async (req, res) => {
      const statusParam = String(req.query.status || 'ALL').toUpperCase();
      const validStatus =
        statusParam === 'ACTIVE' ||
        statusParam === 'SUSPENDED' ||
        statusParam === 'ARCHIVED'
          ? statusParam
          : 'ALL';

      const result = await listCompaniesAsync({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: validStatus,
        legalForm:
          typeof req.query.legalForm === 'string' ? req.query.legalForm : undefined,
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 10),
      });

      res.json(result);
    })
  );

  router.post(
    '/admin/clients',
    asyncHandler(async (req, res, next) => {
      const parsed = upsertCompanySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Données entreprise invalides.',
        });
        return;
      }

      const actor = getActor(req);
      try {
        const result = await createCompanyAsync({
          input: parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof ClientServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la création de l'entreprise.",
        });
      }
    })
  );

  router.get(
    '/admin/clients/:id',
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }

      const details = await getCompanyDetailsAsync(id);
      if (!details) {
        res.status(404).json({ error: 'Entreprise introuvable.' });
        return;
      }

      res.json(details);
    })
  );

  router.put(
    '/admin/clients/:id',
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }

      const parsed = upsertCompanySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Données entreprise invalides.',
        });
        return;
      }

      const actor = getActor(req);
      try {
        const company = await updateCompanyAsync({
          companyId: id,
          input: parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ company });
      } catch (err) {
        if (err instanceof ClientServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la mise à jour de l'entreprise.",
        });
      }
    })
  );

  router.patch(
    '/admin/clients/:id/status',
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }

      const parsed = statusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Statut invalide.' });
        return;
      }

      const actor = getActor(req);
      try {
        const company = await setCompanyStatusAsync({
          companyId: id,
          status: parsed.data.status,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ company });
      } catch (err) {
        if (err instanceof ClientServiceError) {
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

  router.post(
    '/admin/clients/:id/reset-access-code',
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }

      const parsed = resetCodeSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || "Code d'accès invalide.",
        });
        return;
      }

      const actor = getActor(req);
      try {
        const result = await resetCompanyAccessCodeAsync({
          companyId: id,
          customAccessCode: parsed.data.customAccessCode,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof ClientServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la réinitialisation du code d'accès.",
        });
      }
    })
  );

  router.post(
    '/admin/clients/:id/archive',
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }

      const actor = getActor(req);
      try {
        const company = await archiveCompanyAsync({
          companyId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ company });
      } catch (err) {
        if (err instanceof ClientServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de l'archivage.",
        });
      }
    })
  );

  router.delete(
    '/admin/clients/:id',
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }

      const parsed = deleteSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Confirmation requise.',
        });
        return;
      }

      const actor = getActor(req);
      try {
        await deleteCompanySafelyAsync({
          companyId: id,
          confirmIfNumber: parsed.data.confirmIfNumber,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof ClientServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur serveur lors de la suppression de l'entreprise.",
        });
      }
    })
  );

  return router;
}
