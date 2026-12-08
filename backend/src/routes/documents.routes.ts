import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getAppConfig } from '../config/env.ts';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import {
  createDocumentCategoryAsync,
  deleteClientDraftOrRejectedDocumentAsync,
  deleteDocumentAsync,
  DOCUMENT_LIFECYCLE_STATUSES,
  DocumentServiceError,
  getAdminDocumentByIdAsync,
  getClientDocumentByIdAsync,
  getDocumentForDownloadAsync,
  listAdminDocumentsAsync,
  listClientDocumentsAsync,
  listDocumentActivityHistoryAsync,
  listDocumentCategoriesAsync,
  moveDocumentAsync,
  renameDocumentAsync,
  setDocumentArchivedAsync,
  updateDocumentMetadataAsync,
  uploadDocumentAsync,
} from '../services/documents.service.ts';
import {
  createDocumentFolderAsync,
  createGedCategoryAsync,
  deleteDocumentFolderAsync,
  deleteGedCategoryAsync,
  ensureCompanyDigitalFolderTreeAsync,
  listCompanyFolderTreeAsync,
  listGedCategoriesAsync,
  renameDocumentFolderAsync,
  updateGedCategoryAsync,
} from '../services/documentFolders.service.ts';
import {
  addDocumentCommentAsync,
  cancelDocumentRequestAsync,
  createDocumentRequestAsync,
  getDocumentTrackingDashboardAsync,
  listAdminDocumentRequestsAsync,
  listAdminSubmissionsAsync,
  listClientDocumentRequestsAsync,
  listClientSubmissionsAsync,
  reviewSubmissionAsync,
  submitClientDocumentsAsync,
  updateDocumentRequestAsync,
} from '../services/documentWorkflow.service.ts';

const optionalNullableInt = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : val;
}, z.number().int().positive().nullable().optional());

const optionalNullableYear = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : val;
}, z.number().int().min(1990).max(2100).nullable().optional());

const optionalNullableMonth = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : val;
}, z.number().int().min(1).max(12).nullable().optional());

const optionalNullableString = z.preprocess((val) => {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}, z.string().max(2000).nullable().optional());

const createCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Le nom de la catégorie doit contenir au moins 2 caractères.')
    .max(80),
});

const gedCategoryBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Le nom de la catégorie doit contenir au moins 2 caractères.')
    .max(90),
  parentId: optionalNullableInt,
  description: optionalNullableString,
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
  isActive: z.boolean().optional(),
});

const uploadBodySchema = z.object({
  companyId: z.coerce
    .number()
    .int()
    .positive("L'identifiant de l'entreprise est requis."),
  title: z
    .string()
    .trim()
    .min(2, 'Le titre du document doit contenir au moins 2 caractères.')
    .max(180),
  category: z
    .string()
    .trim()
    .min(2, 'La catégorie est requise.')
    .max(90),
  description: optionalNullableString,
  folderId: optionalNullableInt,
  year: optionalNullableYear,
  month: optionalNullableMonth,
  accountingPeriod: z.string().trim().max(80).optional().nullable(),
  taxDeadlineId: optionalNullableInt,
  invoiceId: optionalNullableInt,
  tags: z.union([z.array(z.string()), z.string()]).optional().nullable(),
  clientComment: optionalNullableString,
  internalNotes: optionalNullableString,
});

const updateMetadataSchema = uploadBodySchema;

const clientSubmitBodySchema = z.object({
  title: z.string().trim().max(180).optional().nullable(),
  category: z
    .string()
    .trim()
    .min(2, 'La catégorie du document est requise.')
    .max(90),
  description: optionalNullableString,
  periodLabel: z.string().trim().max(80).optional().nullable(),
  year: optionalNullableYear,
  month: optionalNullableMonth,
  folderId: optionalNullableInt,
  requestId: optionalNullableInt,
  tags: z.union([z.array(z.string()), z.string()]).optional().nullable(),
});

const reviewSubmissionSchema = z.object({
  status: z.enum([
    'Reçu',
    'En cours de traitement',
    'Validé',
    'Refusé',
    'Document à corriger',
  ]),
  adminComment: optionalNullableString,
  internalNotes: optionalNullableString,
  category: z.string().trim().min(2).max(90).optional(),
  folderId: optionalNullableInt,
});

const createRequestSchema = z.object({
  companyId: z.coerce.number().int().positive(),
  title: z.string().trim().min(2).max(180),
  description: optionalNullableString,
  category: z.string().trim().min(2).max(90),
  periodLabel: z.string().trim().max(80).optional().nullable(),
  dueDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date d'échéance invalide (YYYY-MM-DD).")
    .optional()
    .nullable(),
  adminComment: optionalNullableString,
  internalNotes: optionalNullableString,
});

const updateRequestSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  description: optionalNullableString,
  category: z.string().trim().min(2).max(90).optional(),
  periodLabel: z.string().trim().max(80).optional().nullable(),
  dueDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  adminComment: optionalNullableString,
  internalNotes: optionalNullableString,
  status: z
    .enum([
      'En attente',
      'Document transmis',
      'En vérification',
      'Accepté',
      'Refusé',
      'En retard',
      'Annulé',
    ])
    .optional(),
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

function parsePositiveQueryInt(val: unknown): number | undefined {
  if (typeof val !== 'string' || !val.trim()) return undefined;
  const num = Number(val);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function handleUploadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const config = getAppConfig();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.maxUploadSizeBytes,
      files: 1,
    },
  }).single('file');

  upload(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      const maxMb = Math.round(config.maxUploadSizeBytes / (1024 * 1024));
      res.status(400).json({
        error: `Fichier trop volumineux. Taille maximale autorisée : ${maxMb} Mo.`,
      });
      return;
    }
    res.status(400).json({
      error: 'Erreur lors de la réception du fichier.',
    });
  });
}

function handleMultiUploadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const config = getAppConfig();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.maxUploadSizeBytes,
      files: 10,
    },
  }).fields([
    { name: 'files', maxCount: 10 },
    { name: 'file', maxCount: 1 },
  ]);

  upload(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      const maxMb = Math.round(config.maxUploadSizeBytes / (1024 * 1024));
      res.status(400).json({
        error: `Un des fichiers dépasse la taille maximale autorisée (${maxMb} Mo).`,
      });
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_COUNT') {
      res.status(400).json({
        error: 'Vous pouvez envoyer au maximum 10 fichiers par transmission.',
      });
      return;
    }
    res.status(400).json({
      error: 'Erreur lors de la réception des fichiers.',
    });
  });
}

const SAFE_GED_INLINE_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

function streamFileResponse(
  res: Response,
  fileInfo: {
    filePath: string;
    mimeType: string;
    originalFilename: string;
    fileSize: number;
  },
  inline: boolean
): void {
  const encodedName = encodeURIComponent(fileInfo.originalFilename);
  const normalizedMime = (fileInfo.mimeType || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const safeInline = inline && SAFE_GED_INLINE_MIMES.has(normalizedMime);
  const disposition = safeInline ? 'inline' : 'attachment';
  const activeScriptMime =
    normalizedMime.includes('html') ||
    normalizedMime.includes('svg') ||
    normalizedMime.includes('javascript') ||
    normalizedMime.includes('xml');
  res.setHeader(
    'Content-Type',
    activeScriptMime ? 'application/octet-stream' : fileInfo.mimeType
  );
  res.setHeader('Content-Length', String(fileInfo.fileSize));
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${fileInfo.originalFilename.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(fileInfo.filePath);
}

export function createDocumentsRouter(): Router {
  const router = Router();

  // ================= ADMIN LEGACY + GED CATEGORIES =================
  router.get(
    '/admin/documents/categories',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      res.json({ categories: await listDocumentCategoriesAsync() });
    })
  );

  router.post(
    '/admin/documents/categories',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = createCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Catégorie invalide.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const category = await createDocumentCategoryAsync({
          name: parsed.data.name,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ category });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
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

  router.get(
    '/admin/ged/categories',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const includeInactive = req.query.includeInactive === 'true';
      res.json({
        categories: await listGedCategoriesAsync({ includeInactive }),
        statuses: DOCUMENT_LIFECYCLE_STATUSES,
      });
    })
  );

  router.post(
    '/admin/ged/categories',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = gedCategoryBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Catégorie GED invalide.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const category = await createGedCategoryAsync({
          name: parsed.data.name,
          parentId: parsed.data.parentId ?? null,
          description: parsed.data.description ?? null,
          sortOrder: parsed.data.sortOrder,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ category });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la création de catégorie GED.' });
      }
    })
  );

  router.put(
    '/admin/ged/categories/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant catégorie invalide.' });
        return;
      }
      const parsed = gedCategoryBodySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Paramètres catégorie invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const category = await updateGedCategoryAsync({
          categoryId: id,
          name: parsed.data.name,
          parentId: parsed.data.parentId,
          description: parsed.data.description,
          sortOrder: parsed.data.sortOrder,
          isActive: parsed.data.isActive,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ category });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la modification de catégorie.' });
      }
    })
  );

  router.delete(
    '/admin/ged/categories/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant catégorie invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        await deleteGedCategoryAsync({
          categoryId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la suppression de catégorie.' });
      }
    })
  );

  // ================= ADMIN DIGITAL FOLDERS =================
  router.get(
    '/admin/ged/folders',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = parsePositiveQueryInt(req.query.companyId);
      if (!companyId) {
        res.status(400).json({ error: "L'identifiant entreprise est requis." });
        return;
      }
      try {
        const folders = await listCompanyFolderTreeAsync(companyId, {
          includeArchivedDocs: req.query.includeArchivedDocs === 'true',
        });
        res.json({ folders });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du chargement des dossiers.' });
      }
    })
  );

  router.post(
    '/admin/ged/folders/init-company',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const schema = z.object({
        companyId: z.coerce.number().int().positive(),
        year: z.coerce.number().int().min(2000).max(2100).optional(),
        includeMonths: z.boolean().optional(),
        includeCategories: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Paramètres d’initialisation invalides.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const folders = await ensureCompanyDigitalFolderTreeAsync({
          ...parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ folders });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de l’initialisation du dossier numérique.',
        });
      }
    })
  );

  router.post(
    '/admin/ged/folders',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const schema = z.object({
        companyId: z.coerce.number().int().positive(),
        parentId: optionalNullableInt,
        name: z.string().trim().min(1).max(120),
        folderType: z
          .enum(['COMPANY_ROOT', 'YEAR', 'MONTH', 'CATEGORY', 'CUSTOM'])
          .optional(),
        year: optionalNullableYear,
        month: optionalNullableMonth,
        categoryName: optionalNullableString,
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Paramètres dossier invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const folder = await createDocumentFolderAsync({
          ...parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ folder });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la création du dossier.' });
      }
    })
  );

  router.put(
    '/admin/ged/folders/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant dossier invalide.' });
        return;
      }
      const schema = z.object({ name: z.string().trim().min(1).max(120) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Nom de dossier invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const folder = await renameDocumentFolderAsync({
          folderId: id,
          name: parsed.data.name,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ folder });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du renommage du dossier.' });
      }
    })
  );

  router.delete(
    '/admin/ged/folders/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant dossier invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        await deleteDocumentFolderAsync({
          folderId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la suppression du dossier.' });
      }
    })
  );

  // ================= ADMIN GED DASHBOARD =================
  router.get(
    '/admin/ged/dashboard',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      res.json(await getDocumentTrackingDashboardAsync());
    })
  );

  // ================= ADMIN DOCUMENTS CRUD + ACTIONS =================
  router.get(
    '/admin/documents',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const archivedRaw =
        typeof req.query.archived === 'string'
          ? req.query.archived.toUpperCase()
          : undefined;
      const archived =
        archivedRaw === 'ARCHIVED' || archivedRaw === 'ALL'
          ? archivedRaw
          : 'ACTIVE';

      const result = await listAdminDocumentsAsync({
        companyId: parsePositiveQueryInt(req.query.companyId),
        category:
          typeof req.query.category === 'string' ? req.query.category : undefined,
        folderId: parsePositiveQueryInt(req.query.folderId),
        year: parsePositiveQueryInt(req.query.year),
        month: parsePositiveQueryInt(req.query.month),
        accountingPeriod:
          typeof req.query.accountingPeriod === 'string'
            ? req.query.accountingPeriod
            : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
        sourceOrigin:
          typeof req.query.sourceOrigin === 'string'
            ? req.query.sourceOrigin
            : undefined,
        archived: req.query.archived ? archived : 'ALL',
        dateFrom:
          typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo:
          typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 15),
      });
      res.json(result);
    })
  );

  router.get(
    '/admin/documents/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      try {
        const document = await getAdminDocumentByIdAsync(id);
        const history = await listDocumentActivityHistoryAsync(id);
        res.json({ document, history });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du chargement du document.' });
      }
    })
  );

  router.post(
    '/admin/documents',
    requireAdmin,
    handleUploadMiddleware,
    asyncHandler(async (req, res, next) => {
      if (!req.file) {
        res.status(400).json({ error: 'Aucun fichier n’a été fourni.' });
        return;
      }

      const parsed = uploadBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Métadonnées du document invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const document = await uploadDocumentAsync({
          companyId: parsed.data.companyId,
          title: parsed.data.title,
          category: parsed.data.category,
          description: parsed.data.description,
          folderId: parsed.data.folderId,
          year: parsed.data.year,
          month: parsed.data.month,
          accountingPeriod: parsed.data.accountingPeriod,
          taxDeadlineId: parsed.data.taxDeadlineId,
          invoiceId: parsed.data.invoiceId,
          tags: parsed.data.tags,
          clientComment: parsed.data.clientComment,
          internalNotes: parsed.data.internalNotes,
          file: {
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            buffer: req.file.buffer,
          },
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors du téléversement du document.',
        });
      }
    })
  );

  router.put(
    '/admin/documents/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }

      const parsed = updateMetadataSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Métadonnées du document invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const document = await updateDocumentMetadataAsync({
          documentId: id,
          companyId: parsed.data.companyId,
          title: parsed.data.title,
          category: parsed.data.category,
          description: parsed.data.description,
          folderId: parsed.data.folderId,
          year: parsed.data.year,
          month: parsed.data.month,
          accountingPeriod: parsed.data.accountingPeriod,
          taxDeadlineId: parsed.data.taxDeadlineId,
          invoiceId: parsed.data.invoiceId,
          tags: parsed.data.tags,
          clientComment: parsed.data.clientComment,
          internalNotes: parsed.data.internalNotes,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors de la mise à jour du document.',
        });
      }
    })
  );

  router.patch(
    '/admin/documents/:id/rename',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      const schema = z.object({ title: z.string().trim().min(2).max(180) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Le nouveau titre est invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const document = await renameDocumentAsync({
          documentId: id,
          title: parsed.data.title,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du renommage.' });
      }
    })
  );

  router.patch(
    '/admin/documents/:id/move',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      const schema = z.object({
        folderId: optionalNullableInt,
        category: z.string().trim().min(2).max(90).optional(),
        year: optionalNullableYear,
        month: optionalNullableMonth,
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Destination de classement invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const document = await moveDocumentAsync({
          documentId: id,
          folderId: parsed.data.folderId,
          category: parsed.data.category,
          year: parsed.data.year,
          month: parsed.data.month,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du déplacement du document.' });
      }
    })
  );

  router.patch(
    '/admin/documents/:id/archive',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      const schema = z.object({ archived: z.boolean() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Paramètre d'archivage invalide." });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const document = await setDocumentArchivedAsync({
          documentId: id,
          archived: parsed.data.archived,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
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
    '/admin/documents/:id/comments',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      const schema = z.object({
        clientComment: optionalNullableString,
        internalNotes: optionalNullableString,
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Commentaire invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const document = await addDocumentCommentAsync({
          documentId: id,
          clientComment: parsed.data.clientComment,
          internalNotes: parsed.data.internalNotes,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la mise à jour des notes.' });
      }
    })
  );

  router.get(
    '/admin/documents/:id/history',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      try {
        const history = await listDocumentActivityHistoryAsync(id);
        res.json({ history });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: "Erreur lors du chargement de l'historique." });
      }
    })
  );

  router.get(
    '/admin/documents/:id/download',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }

      try {
        const fileInfo = await getDocumentForDownloadAsync({ documentId: id });
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        streamFileResponse(res, fileInfo, inline);
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du téléchargement.' });
      }
    })
  );

  router.delete(
    '/admin/documents/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }

      const actor = getAdminActor(req);
      try {
        await deleteDocumentAsync({
          documentId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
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

  // ================= ADMIN CLIENT SUBMISSIONS & DOCUMENT REQUESTS =================
  router.get(
    '/admin/document-submissions',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const items = await listAdminSubmissionsAsync({
        companyId: parsePositiveQueryInt(req.query.companyId),
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        category:
          typeof req.query.category === 'string' ? req.query.category : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.patch(
    '/admin/document-submissions/:id/review',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant transmission invalide.' });
        return;
      }
      const parsed = reviewSubmissionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Décision de révision invalide.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const result = await reviewSubmissionAsync({
          submissionId: id,
          status: parsed.data.status,
          adminComment: parsed.data.adminComment,
          internalNotes: parsed.data.internalNotes,
          category: parsed.data.category,
          folderId: parsed.data.folderId,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la validation du document transmis.',
        });
      }
    })
  );

  router.get(
    '/admin/document-requests',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const items = await listAdminDocumentRequestsAsync({
        companyId: parsePositiveQueryInt(req.query.companyId),
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.post(
    '/admin/document-requests',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = createRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Paramètres de demande de document invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const result = await createDocumentRequestAsync({
          companyId: parsed.data.companyId,
          title: parsed.data.title,
          description: parsed.data.description,
          category: parsed.data.category,
          periodLabel: parsed.data.periodLabel,
          dueDate: parsed.data.dueDate,
          adminComment: parsed.data.adminComment,
          internalNotes: parsed.data.internalNotes,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la création de la demande.' });
      }
    })
  );

  router.put(
    '/admin/document-requests/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant demande invalide.' });
        return;
      }
      const parsed = updateRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Mise à jour demande invalide.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const request = await updateDocumentRequestAsync({
          requestId: id,
          ...parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ request });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la modification de la demande.',
        });
      }
    })
  );

  router.post(
    '/admin/document-requests/:id/cancel',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant demande invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const request = await cancelDocumentRequestAsync({
          requestId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ request });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: "Erreur lors de l'annulation de la demande.",
        });
      }
    })
  );

  // ================= CLIENT ROUTES (STRICTLY COMPANY-ISOLATED) =================
  router.get(
    '/client/ged/categories',
    requireClient,
    asyncHandler(async (_req, res) => {
      res.json({ categories: await listGedCategoriesAsync() });
    })
  );

  router.get(
    '/client/ged/folders',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      try {
        const folders = await listCompanyFolderTreeAsync(req.auth.companyId, {
          includeArchivedDocs: false,
        });
        res.json({ folders });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du chargement des dossiers.' });
      }
    })
  );

  router.get(
    '/client/documents',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const result = await listClientDocumentsAsync(req.auth.companyId, {
        category:
          typeof req.query.category === 'string' ? req.query.category : undefined,
        folderId: parsePositiveQueryInt(req.query.folderId),
        year: parsePositiveQueryInt(req.query.year),
        month: parsePositiveQueryInt(req.query.month),
        accountingPeriod:
          typeof req.query.accountingPeriod === 'string'
            ? req.query.accountingPeriod
            : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
        sourceOrigin:
          typeof req.query.sourceOrigin === 'string'
            ? req.query.sourceOrigin
            : undefined,
        dateFrom:
          typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo:
          typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 20),
      });

      res.json(result);
    })
  );

  router.post(
    '/client/documents/submit',
    requireClient,
    handleMultiUploadMiddleware,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const filesObj = (req.files || {}) as Record<
        string,
        Express.Multer.File[]
      >;
      const collectedFiles = [
        ...(Array.isArray(filesObj.files) ? filesObj.files : []),
        ...(Array.isArray(filesObj.file) ? filesObj.file : []),
      ];

      const parsed = clientSubmitBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Informations de transmission invalides.',
        });
        return;
      }

      try {
        const result = await submitClientDocumentsAsync({
          companyId: req.auth.companyId,
          title: parsed.data.title,
          category: parsed.data.category,
          description: parsed.data.description,
          periodLabel: parsed.data.periodLabel,
          year: parsed.data.year,
          month: parsed.data.month,
          folderId: parsed.data.folderId,
          requestId: parsed.data.requestId,
          tags: parsed.data.tags,
          files: collectedFiles.map((f) => ({
            originalname: f.originalname,
            mimetype: f.mimetype,
            buffer: f.buffer,
          })),
          actorLabel: `${req.auth.client.companyName} (${req.auth.client.ifNumber})`,
          ipAddress: getClientIp(req),
        });
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la transmission de vos documents.',
        });
      }
    })
  );

  router.get(
    '/client/documents/:id',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      try {
        const document = await getClientDocumentByIdAsync(req.auth.companyId, id);
        const history = await listDocumentActivityHistoryAsync(id, {
          isClient: true,
          companyId: req.auth.companyId,
        });
        res.json({ document, history });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du chargement du document.' });
      }
    })
  );

  router.get(
    '/client/documents/:id/history',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      try {
        const history = await listDocumentActivityHistoryAsync(id, {
          isClient: true,
          companyId: req.auth.companyId,
        });
        res.json({ history });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: "Erreur lors du chargement de l'historique." });
      }
    })
  );

  router.get(
    '/client/documents/:id/download',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }

      try {
        const fileInfo = await getDocumentForDownloadAsync({
          documentId: id,
          requiredCompanyId: req.auth.companyId,
        });
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        streamFileResponse(res, fileInfo, inline);
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'Erreur lors du téléchargement.' });
      }
    })
  );

  router.delete(
    '/client/documents/:id',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      try {
        await deleteClientDraftOrRejectedDocumentAsync({
          companyId: req.auth.companyId,
          documentId: id,
          actorLabel: `${req.auth.client.companyName} (${req.auth.client.ifNumber})`,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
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

  router.get(
    '/client/submissions',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const items = await listClientSubmissionsAsync(req.auth.companyId, {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.get(
    '/client/document-requests',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const items = await listClientDocumentRequestsAsync(req.auth.companyId, {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
      });
      res.json({ items });
    })
  );

  return router;
}
