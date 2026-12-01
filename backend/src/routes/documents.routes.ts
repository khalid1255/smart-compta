import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getAppConfig } from '../config/env.ts';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import {
  createDocumentCategory,
  deleteDocument,
  DocumentServiceError,
  getDocumentForDownload,
  listAdminDocuments,
  listClientDocuments,
  listDocumentCategories,
  updateDocumentMetadata,
  uploadClientDocument,
  uploadDocument,
} from '../services/documents.service.ts';

const createCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Le nom de la catégorie doit contenir au moins 2 caractères.')
    .max(80),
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
    .max(80),
  description: z.string().trim().max(1000).optional().nullable(),
});

const updateMetadataSchema = uploadBodySchema;

const clientUploadBodySchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, 'Le titre du document doit contenir au moins 2 caractères.')
    .max(180),
  category: z
    .string()
    .trim()
    .min(2, 'La catégorie est requise.')
    .max(80),
  description: z.string().trim().max(1000).optional().nullable(),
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
  const disposition = inline ? 'inline' : 'attachment';
  res.setHeader('Content-Type', fileInfo.mimeType);
  res.setHeader('Content-Length', String(fileInfo.fileSize));
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${fileInfo.originalFilename.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(fileInfo.filePath);
}

export function createDocumentsRouter(): Router {
  const router = Router();

  // ================= ADMIN ROUTES =================
  router.get('/admin/documents/categories', requireAdmin, (_req, res) => {
    res.json({ categories: listDocumentCategories() });
  });

  router.post('/admin/documents/categories', requireAdmin, (req, res) => {
    const parsed = createCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Catégorie invalide.',
      });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const category = createDocumentCategory({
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
      res.status(500).json({ error: 'Erreur lors de la création de catégorie.' });
    }
  });

  router.get('/admin/documents', requireAdmin, (req, res) => {
    const companyIdParam = Number(req.query.companyId || 0);
    const result = listAdminDocuments({
      companyId: Number.isFinite(companyIdParam) && companyIdParam > 0 ? companyIdParam : undefined,
      category:
        typeof req.query.category === 'string' ? req.query.category : undefined,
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
  });

  router.post(
    '/admin/documents',
    requireAdmin,
    handleUploadMiddleware,
    (req, res) => {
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
        const document = uploadDocument({
          companyId: parsed.data.companyId,
          title: parsed.data.title,
          category: parsed.data.category,
          description: parsed.data.description,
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
        res.status(500).json({
          error: 'Erreur serveur lors du téléversement du document.',
        });
      }
    }
  );

  router.put('/admin/documents/:id', requireAdmin, (req, res) => {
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
      const document = updateDocumentMetadata({
        documentId: id,
        companyId: parsed.data.companyId,
        title: parsed.data.title,
        category: parsed.data.category,
        description: parsed.data.description,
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
      res.status(500).json({
        error: 'Erreur serveur lors de la mise à jour du document.',
      });
    }
  });

  router.get('/admin/documents/:id/download', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant document invalide.' });
      return;
    }

    try {
      const fileInfo = getDocumentForDownload({ documentId: id });
      const inline = req.query.inline === '1' || req.query.inline === 'true';
      streamFileResponse(res, fileInfo, inline);
    } catch (err) {
      if (err instanceof DocumentServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors du téléchargement.' });
    }
  });

  router.delete('/admin/documents/:id', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant document invalide.' });
      return;
    }

    const actor = getAdminActor(req);
    try {
      deleteDocument({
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
      res.status(500).json({ error: 'Erreur lors de la suppression.' });
    }
  });

  // ================= CLIENT ROUTES (ISOLATED BY COMPANY) =================
  router.get('/client/documents/categories', requireClient, (_req, res) => {
    res.json({ categories: listDocumentCategories() });
  });

  router.post(
    '/client/documents',
    requireClient,
    handleUploadMiddleware,
    (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'Aucun fichier n’a été fourni.' });
        return;
      }

      const parsed = clientUploadBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Métadonnées du document invalides.',
        });
        return;
      }

      try {
        const document = uploadClientDocument({
          companyId: req.auth.companyId,
          title: parsed.data.title,
          category: parsed.data.category,
          description: parsed.data.description,
          file: {
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            buffer: req.file.buffer,
          },
          actorLabel: `${req.auth.client.companyName} (${req.auth.client.ifNumber})`,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ document });
      } catch (err) {
        if (err instanceof DocumentServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors du téléversement du document.',
        });
      }
    }
  );

  router.get('/client/documents', requireClient, (req, res) => {
    if (req.auth?.role !== 'CLIENT') {
      res.status(403).json({ error: 'Accès refusé.' });
      return;
    }

    const result = listClientDocuments(req.auth.companyId, {
      category:
        typeof req.query.category === 'string' ? req.query.category : undefined,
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
  });

  router.get('/client/documents/:id/download', requireClient, (req, res) => {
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
      const fileInfo = getDocumentForDownload({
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
      res.status(500).json({ error: 'Erreur lors du téléchargement.' });
    }
  });

  return router;
}
