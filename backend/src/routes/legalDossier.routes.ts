import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getAppConfig } from '../config/env.ts';
import { LEGAL_DOCUMENT_CATEGORIES } from '../database/migrations/010_legal_dossier_google_drive.ts';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import { DocumentServiceError } from '../services/documents.service.ts';
import {
  completeGoogleDriveOAuthCallback,
  disconnectGoogleDrive,
  getGoogleDriveStatusAsync,
  LegalDriveError,
  startGoogleDriveOAuthAsync,
} from '../services/googleDriveAuth.service.ts';
import {
  addCompanyLegalAliasAsync,
  deleteCompanyLegalAliasAsync,
  downloadLegalDocumentFromDrive,
  getClientLegalDossierAsync,
  getCompanyLegalDossierAsync,
  listUnmatchedAndAllLegalDocumentsAsync,
  saveGoogleDriveFolderConfig,
  syncLegalDossierFromDrive,
  updateLegalDocumentAssignmentAsync,
  uploadCompanyLegalDocumentToDrive,
} from '../services/legalDossier.service.ts';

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

function getRequestOrigin(req: Request): string {
  const proto =
    req.get('x-forwarded-proto')?.split(',')[0].trim() ||
    (req.secure ? 'https' : 'http');
  const host = (req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim();
  return host ? `${proto}://${host}` : '';
}

function parseId(raw: string | string[]): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!/^\d+$/.test(val)) return null;
  const num = Number(val);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

const SAFE_INLINE_PREVIEW_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

function sanitizeDownloadFilename(rawFilename: string): string {
  const withoutControls = (rawFilename || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\]/g, '_');
  const basename = withoutControls
    .replace(/^\.+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  if (!basename || basename === '.' || basename === '..') {
    return 'document';
  }
  return basename;
}

function buildSafeContentDisposition(
  rawFilename: string,
  dispositionType: 'inline' | 'attachment'
): string {
  const safeName = sanitizeDownloadFilename(rawFilename);
  const safeAscii =
    safeName
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\;/?:*<>|]/g, '_')
      .trim() || 'document';
  const encoded = encodeURIComponent(safeName).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${dispositionType}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

function resolveDownloadHeaders(
  mimeType: string,
  requestedInline: boolean
): { contentType: string; dispositionType: 'inline' | 'attachment' } {
  const normalized = (mimeType || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const safeToInline = SAFE_INLINE_PREVIEW_MIMES.has(normalized);
  if (requestedInline && safeToInline) {
    return { contentType: normalized, dispositionType: 'inline' };
  }
  const activeScriptMime =
    normalized.includes('html') ||
    normalized.includes('svg') ||
    normalized.includes('javascript') ||
    normalized.includes('ecmascript') ||
    normalized.includes('xml');
  return {
    contentType: activeScriptMime
      ? 'application/octet-stream'
      : normalized || 'application/octet-stream',
    dispositionType: 'attachment',
  };
}

function handleDriveUploadMiddleware(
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
        error: `Fichier trop volumineux. La taille maximale est de ${maxMb} Mo.`,
      });
      return;
    }
    res.status(400).json({ error: 'Erreur lors de la réception du fichier.' });
  });
}

function sendError(
  res: Response,
  next: NextFunction,
  err: unknown,
  fallback: string
): void {
  if (err instanceof DatabaseBusyError) {
    next(err);
    return;
  }
  if (err instanceof LegalDriveError || err instanceof DocumentServiceError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: fallback });
}

const configFolderSchema = z.object({
  rootFolderId: z
    .string()
    .trim()
    .min(4, "L'identifiant du dossier Google Drive est requis.")
    .max(128),
});

const patchDocSchema = z.object({
  companyId: z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (val === null || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : val;
  }, z.number().int().positive().nullable().optional()),
  legalCategory: z.enum(LEGAL_DOCUMENT_CATEGORIES).optional(),
  title: z.string().trim().min(2).max(180).optional(),
  adminNotes: z.string().trim().max(2000).nullable().optional(),
  isArchived: z.boolean().optional(),
});

const uploadBodySchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, 'Le titre du document doit contenir au moins 2 caractères.')
    .max(180),
  legalCategory: z.enum(LEGAL_DOCUMENT_CATEGORIES, {
    message: 'Catégorie juridique invalide.',
  }),
  adminNotes: z.string().trim().max(2000).optional().nullable(),
  useCompanySubfolder: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .optional(),
});

const aliasSchema = z.object({
  aliasText: z
    .string()
    .trim()
    .min(3, "L'alias doit contenir au moins 3 caractères.")
    .max(120),
});

export function createLegalDossierRouter(): Router {
  const router = Router();

  // ================= ADMIN: GOOGLE DRIVE OAUTH 2.0 (BACKEND ONLY) =================

  router.get(
    '/admin/google-drive/status',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const status = await getGoogleDriveStatusAsync(getRequestOrigin(req));
      res.json({
        ...status,
        categories: LEGAL_DOCUMENT_CATEGORIES,
      });
    })
  );

  router.post(
    '/admin/google-drive/oauth/start',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'ADMIN') {
        res.status(403).json({ error: 'Accès administrateur requis.' });
        return;
      }
      try {
        const result = await startGoogleDriveOAuthAsync({
          adminId: req.auth.admin.id,
          sessionId: req.auth.sessionId,
          requestOrigin: getRequestOrigin(req),
          actorLabel: req.auth.admin.email,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        sendError(
          res,
          next,
          err,
          "Impossible d'initier la connexion Google Drive."
        );
      }
    })
  );

  // Google OAuth 2.0 redirect callback (validated by single-use state bound to Admin session)
  router.get(
    '/admin/google-drive/oauth/callback',
    asyncHandler(async (req, res, next) => {
      const errParam =
        typeof req.query.error === 'string' ? req.query.error : '';
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';

      if (errParam) {
        const qs = new URLSearchParams({
          drive_oauth: 'error',
          reason:
            errParam === 'access_denied'
              ? 'Autorisation Google refusée par l’utilisateur.'
              : errParam,
        });
        res.redirect(302, `/?${qs.toString()}`);
        return;
      }

      if (!code || !state) {
        const qs = new URLSearchParams({
          drive_oauth: 'error',
          reason: 'Paramètres OAuth incomplets (code ou state manquant).',
        });
        res.redirect(302, `/?${qs.toString()}`);
        return;
      }

      if (!req.auth) {
        const qs = new URLSearchParams({
          drive_oauth: 'error',
          reason:
            'Session administrateur requise pour finaliser la connexion Google Drive.',
        });
        res.redirect(302, `/?${qs.toString()}`);
        return;
      }

      if (req.auth.role !== 'ADMIN') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      try {
        await completeGoogleDriveOAuthCallback({
          code,
          state,
          currentAdminId: req.auth.admin.id,
          currentSessionId: req.auth.sessionId,
          actorLabelFallback: req.auth.admin.email,
          ipAddress: getClientIp(req),
        });
        res.redirect(302, '/?drive_oauth=connected');
      } catch (err) {
        if (err instanceof DatabaseBusyError) {
          next(err);
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : 'Échec de connexion à Google Drive.';
        const qs = new URLSearchParams({
          drive_oauth: 'error',
          reason: message,
        });
        res.redirect(302, `/?${qs.toString()}`);
      }
    })
  );

  router.post(
    '/admin/google-drive/config',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = configFolderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Identifiant du dossier partagé invalide.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const result = await saveGoogleDriveFolderConfig({
          rootFolderId: parsed.data.rootFolderId,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        const status = await getGoogleDriveStatusAsync(getRequestOrigin(req));
        res.json({
          ...result,
          status,
        });
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors de la sauvegarde du dossier partagé Google Drive.'
        );
      }
    })
  );

  router.post(
    '/admin/google-drive/disconnect',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const actor = getAdminActor(req);
      try {
        await disconnectGoogleDrive({
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        const status = await getGoogleDriveStatusAsync(getRequestOrigin(req));
        res.json({
          ok: true,
          status,
        });
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors de la déconnexion de Google Drive.'
        );
      }
    })
  );

  // ================= ADMIN: LEGAL DOSSIER SYNC & MANAGEMENT =================

  router.post(
    '/admin/legal-dossier/sync',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const actor = getAdminActor(req);
      try {
        const result = await syncLegalDossierFromDrive({
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors de la synchronisation du Dossier juridique depuis Google Drive.'
        );
      }
    })
  );

  router.get(
    '/admin/legal-dossier/documents',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      let companyIdParam: number | undefined;
      if (req.query.companyId !== undefined && req.query.companyId !== '') {
        const parsedCompanyId = parseId(
          typeof req.query.companyId === 'string' ? req.query.companyId : ''
        );
        if (!parsedCompanyId) {
          res.status(400).json({ error: 'Identifiant entreprise invalide.' });
          return;
        }
        companyIdParam = parsedCompanyId;
      }
      try {
        const data = await listUnmatchedAndAllLegalDocumentsAsync({
          matchStatus:
            typeof req.query.matchStatus === 'string'
              ? req.query.matchStatus
              : undefined,
          category:
            typeof req.query.category === 'string'
              ? req.query.category
              : undefined,
          companyId: companyIdParam,
          search:
            typeof req.query.search === 'string' ? req.query.search : undefined,
        });
        res.json({
          ...data,
          categories: LEGAL_DOCUMENT_CATEGORIES,
        });
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors du chargement des documents juridiques.'
        );
      }
    })
  );

  router.patch(
    '/admin/legal-dossier/documents/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document juridique invalide.' });
        return;
      }
      const parsed = patchDocSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Données de classement juridique invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const document = await updateLegalDocumentAssignmentAsync({
          documentId: id,
          companyId: parsed.data.companyId,
          legalCategory: parsed.data.legalCategory,
          title: parsed.data.title,
          adminNotes: parsed.data.adminNotes,
          isArchived: parsed.data.isArchived,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ document });
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors de la mise à jour du document juridique.'
        );
      }
    })
  );

  router.get(
    '/admin/legal-dossier/documents/:id/download',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant document invalide.' });
        return;
      }
      let requiredCompanyId: number | undefined;
      if (req.query.companyId !== undefined && req.query.companyId !== '') {
        const parsedCompanyId = parseId(
          typeof req.query.companyId === 'string' ? req.query.companyId : ''
        );
        if (!parsedCompanyId) {
          res.status(400).json({ error: 'Identifiant entreprise invalide.' });
          return;
        }
        requiredCompanyId = parsedCompanyId;
      }
      const actor = getAdminActor(req);
      try {
        const fileData = await downloadLegalDocumentFromDrive({
          documentId: id,
          requiredCompanyId,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        const { contentType, dispositionType } = resolveDownloadHeaders(
          fileData.mimeType,
          inline
        );

        res.setHeader('Content-Type', contentType);
        res.setHeader(
          'Content-Disposition',
          buildSafeContentDisposition(fileData.filename, dispositionType)
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(fileData.buffer);
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors du téléchargement du document juridique.'
        );
      }
    })
  );

  // ================= ADMIN: PER-COMPANY LEGAL DOSSIER =================

  router.get(
    '/admin/companies/:companyId/legal-dossier',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = parseId(req.params.companyId);
      if (!companyId) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }
      try {
        const result = await getCompanyLegalDossierAsync({
          companyId,
          category:
            typeof req.query.category === 'string'
              ? req.query.category
              : undefined,
          search:
            typeof req.query.search === 'string' ? req.query.search : undefined,
          includeArchived: req.query.includeArchived === 'true',
        });
        res.json(result);
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors du chargement du dossier juridique.'
        );
      }
    })
  );

  router.post(
    '/admin/companies/:companyId/legal-dossier/upload',
    requireAdmin,
    handleDriveUploadMiddleware,
    asyncHandler(async (req, res, next) => {
      const companyId = parseId(req.params.companyId);
      if (!companyId) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Aucun fichier n’a été fourni.' });
        return;
      }
      const parsed = uploadBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Métadonnées du document juridique invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const useSub =
          parsed.data.useCompanySubfolder === false ||
          parsed.data.useCompanySubfolder === 'false'
            ? false
            : true;
        const document = await uploadCompanyLegalDocumentToDrive({
          companyId,
          title: parsed.data.title,
          legalCategory: parsed.data.legalCategory,
          adminNotes: parsed.data.adminNotes,
          useCompanySubfolder: useSub,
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
        sendError(
          res,
          next,
          err,
          'Erreur lors du téléversement du document juridique vers Google Drive.'
        );
      }
    })
  );

  router.post(
    '/admin/companies/:companyId/legal-dossier/aliases',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = parseId(req.params.companyId);
      if (!companyId) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }
      const parsed = aliasSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Alias invalide.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const alias = await addCompanyLegalAliasAsync({
          companyId,
          aliasText: parsed.data.aliasText,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ alias });
      } catch (err) {
        sendError(res, next, err, "Erreur lors de l'ajout de l'alias.");
      }
    })
  );

  router.delete(
    '/admin/companies/:companyId/legal-dossier/aliases/:aliasId',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = parseId(req.params.companyId);
      const aliasId = parseId(req.params.aliasId);
      if (!companyId || !aliasId) {
        res.status(400).json({ error: 'Identifiant invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        await deleteCompanyLegalAliasAsync({
          companyId,
          aliasId,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        sendError(res, next, err, "Erreur lors de la suppression de l'alias.");
      }
    })
  );

  // ================= CLIENT: OWN LEGAL DOSSIER (STRICTLY COMPANY-ISOLATED) =================

  router.get(
    '/client/legal-dossier',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      try {
        const result = await getClientLegalDossierAsync({
          companyId: req.auth.companyId,
          category:
            typeof req.query.category === 'string'
              ? req.query.category
              : undefined,
          search:
            typeof req.query.search === 'string' ? req.query.search : undefined,
        });
        res.json(result);
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors du chargement de votre dossier juridique.'
        );
      }
    })
  );

  router.get(
    '/client/legal-dossier/documents/:id/download',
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
        const fileData = await downloadLegalDocumentFromDrive({
          documentId: id,
          requiredCompanyId: req.auth.companyId,
          actorRole: 'CLIENT',
          actorId: req.auth.companyId,
          actorLabel: `${req.auth.client.companyName} (${req.auth.client.ifNumber})`,
          ipAddress: getClientIp(req),
        });
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        const { contentType, dispositionType } = resolveDownloadHeaders(
          fileData.mimeType,
          inline
        );

        res.setHeader('Content-Type', contentType);
        res.setHeader(
          'Content-Disposition',
          buildSafeContentDisposition(fileData.filename, dispositionType)
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(fileData.buffer);
      } catch (err) {
        sendError(
          res,
          next,
          err,
          'Erreur lors du téléchargement du document juridique.'
        );
      }
    })
  );

  return router;
}
