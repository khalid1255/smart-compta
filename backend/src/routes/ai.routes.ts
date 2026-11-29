import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getAppConfig } from '../config/env.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';
import { createAiRateLimiter } from '../middleware/rateLimit.ts';
import {
  AiChatServiceError,
  clearConversationMessages,
  createConversation,
  deleteConversation,
  getAdminAiUsageStats,
  getAiSettings,
  getConversationWithMessages,
  getUserAiStatus,
  listConversations,
  listSelectableDocumentsForAi,
  renameConversation,
  sendMessageToConversation,
  updateAiSettings,
} from '../services/aiChat.service.ts';

const aiSettingsSchema = z.object({
  clientAccessEnabled: z.boolean(),
  maxMessagesPerUser: z.coerce.number().int().min(1).max(100_000),
  maxMessageLength: z.coerce.number().int().min(100).max(20_000),
  dailyUsageLimit: z.coerce.number().int().min(1).max(10_000),
  enableWebSearch: z.boolean(),
});

const createConversationSchema = z.object({
  title: z.string().trim().max(120).optional().nullable(),
});

const renameConversationSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Le titre de la conversation est requis.')
    .max(120, 'Le titre ne doit pas dépasser 120 caractères.'),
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

function handleOptionalAiUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    next();
    return;
  }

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
      error: 'Erreur lors de la réception du fichier à analyser.',
    });
  });
}

function sendErrorResponse(res: Response, err: unknown, fallback: string): void {
  if (err instanceof AiChatServiceError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: fallback });
}

export interface CreateAiRouterOptions {
  aiMaxRequests?: number;
  aiWindowMs?: number;
}

export function createAiRouter(options?: CreateAiRouterOptions): Router {
  const router = Router();
  const aiRateLimiter = createAiRateLimiter(
    options?.aiMaxRequests ?? 20,
    options?.aiWindowMs ?? 60 * 1000
  );

  // ================= ADMIN AI SETTINGS & GLOBAL USAGE =================
  router.get('/admin/ai/settings', requireAdmin, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const status = getUserAiStatus(req.auth);
    const settings = getAiSettings();
    const globalUsage = getAdminAiUsageStats();

    res.json({
      settings,
      apiKeyConfigured: status.apiKeyConfigured,
      modelName: status.modelName,
      modelValid: status.modelValid,
      globalUsage,
    });
  });

  router.put('/admin/ai/settings', requireAdmin, (req, res) => {
    const parsed = aiSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error:
          parsed.error.issues[0]?.message ||
          "Paramètres de l'assistant IA invalides.",
      });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const settings = updateAiSettings({
        clientAccessEnabled: parsed.data.clientAccessEnabled,
        maxMessagesPerUser: parsed.data.maxMessagesPerUser,
        maxMessageLength: parsed.data.maxMessageLength,
        dailyUsageLimit: parsed.data.dailyUsageLimit,
        enableWebSearch: parsed.data.enableWebSearch,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.json({ settings });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        "Erreur lors de la sauvegarde des paramètres de l'assistant IA."
      );
    }
  });

  // ================= AUTHENTICATED USER AI WORKSPACE =================
  router.get('/ai/status', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    res.json(getUserAiStatus(req.auth));
  });

  router.get('/ai/documents', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    try {
      const companyIdParam = Number(req.query.companyId || 0);
      const documents = listSelectableDocumentsForAi(
        req.auth,
        Number.isFinite(companyIdParam) && companyIdParam > 0
          ? companyIdParam
          : undefined
      );
      res.json({ documents });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors de la récupération des documents disponibles.'
      );
    }
  });

  router.get('/ai/conversations', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    try {
      const search =
        typeof req.query.search === 'string' ? req.query.search : undefined;
      const conversations = listConversations(req.auth, search);
      res.json({ conversations });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors du chargement des conversations.'
      );
    }
  });

  router.post('/ai/conversations', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const parsed = createConversationSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({
        error:
          parsed.error.issues[0]?.message ||
          'Données de conversation invalides.',
      });
      return;
    }

    try {
      const conversation = createConversation(req.auth, parsed.data.title);
      res.status(201).json({ conversation });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors de la création de la conversation.'
      );
    }
  });

  router.get('/ai/conversations/:id', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant de conversation invalide.' });
      return;
    }

    try {
      const result = getConversationWithMessages(req.auth, id);
      res.json(result);
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors du chargement de la conversation.'
      );
    }
  });

  router.patch('/ai/conversations/:id', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant de conversation invalide.' });
      return;
    }

    const parsed = renameConversationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error:
          parsed.error.issues[0]?.message ||
          'Titre de conversation invalide.',
      });
      return;
    }

    try {
      const conversation = renameConversation(req.auth, id, parsed.data.title);
      res.json({ conversation });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors du renommage de la conversation.'
      );
    }
  });

  router.post('/ai/conversations/:id/clear', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant de conversation invalide.' });
      return;
    }

    try {
      const conversation = clearConversationMessages(req.auth, id);
      res.json({ conversation });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors de la réinitialisation de la conversation.'
      );
    }
  });

  router.delete('/ai/conversations/:id', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant de conversation invalide.' });
      return;
    }

    try {
      deleteConversation(req.auth, id);
      res.json({ ok: true });
    } catch (err) {
      sendErrorResponse(
        res,
        err,
        'Erreur lors de la suppression de la conversation.'
      );
    }
  });

  router.post(
    '/ai/conversations/:id/messages',
    requireAuth,
    aiRateLimiter,
    handleOptionalAiUpload,
    async (req, res) => {
      if (!req.auth) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant de conversation invalide.' });
        return;
      }

      const rawMessage = req.body?.message;
      if (rawMessage !== undefined && typeof rawMessage !== 'string') {
        res.status(400).json({ error: 'Le format du message est invalide.' });
        return;
      }

      const rawDocId = req.body?.documentId;
      let documentId: number | null = null;
      if (rawDocId !== undefined && rawDocId !== null && String(rawDocId).trim() !== '') {
        const parsedDocId = Number(rawDocId);
        if (!Number.isSafeInteger(parsedDocId) || parsedDocId <= 0) {
          res.status(400).json({ error: 'Identifiant de document invalide.' });
          return;
        }
        documentId = parsedDocId;
      }

      const consentRaw = req.body?.externalAiConsent;
      const externalAiConsent =
        consentRaw === true || consentRaw === 'true' || consentRaw === '1';

      try {
        const result = await sendMessageToConversation({
          auth: req.auth,
          conversationId: id,
          message: rawMessage || '',
          documentId,
          uploadedFile: req.file
            ? {
                originalname: req.file.originalname,
                mimetype: req.file.mimetype,
                buffer: req.file.buffer,
              }
            : null,
          externalAiConsent,
          ipAddress: getClientIp(req),
        });
        res.status(201).json(result);
      } catch (err) {
        sendErrorResponse(
          res,
          err,
          "Erreur lors de la génération de la réponse de l'assistant."
        );
      }
    }
  );

  return router;
}
