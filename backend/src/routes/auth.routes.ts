import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getAppConfig } from '../config/env.ts';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAuth } from '../middleware/auth.ts';
import { createLoginRateLimiter } from '../middleware/rateLimit.ts';
import { recordAuditLogAsync } from '../services/audit.service.ts';
import {
  AuthError,
  bootstrapAdmin,
  getAuthStatus,
  loginAdmin,
  loginClient,
  revokeSessionToken,
} from '../services/auth.service.ts';

const bootstrapSchema = z.object({
  email: z.string().trim().email('Adresse email invalide.').max(180),
  fullName: z
    .string()
    .trim()
    .min(2, 'Le nom complet doit contenir au moins 2 caractères.')
    .max(120),
  password: z
    .string()
    .min(10, 'Le mot de passe doit contenir au moins 10 caractères.')
    .max(128),
});

const adminLoginSchema = z.object({
  email: z.string().trim().email('Adresse email invalide.').max(180),
  password: z.string().min(1, 'Mot de passe requis.').max(128),
});

const clientLoginSchema = z.object({
  ifNumber: z
    .string()
    .trim()
    .min(4, "L'Identifiant Fiscal (IF) est requis.")
    .max(30),
  accessCode: z
    .string()
    .trim()
    .min(4, "Le code d'accès est requis.")
    .max(64),
});

function getClientIp(req: Request): string | null {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) {
    return true;
  }

  const forwardedProto = (req.get('x-forwarded-proto') || '').toLowerCase();
  if (forwardedProto.split(',').some((proto) => proto.trim() === 'https')) {
    return true;
  }

  if ((req.get('x-forwarded-ssl') || '').toLowerCase() === 'on') {
    return true;
  }

  const origin = (req.get('origin') || '').toLowerCase();
  if (origin.startsWith('https://')) {
    return true;
  }

  const referer = (req.get('referer') || '').toLowerCase();
  if (referer.startsWith('https://')) {
    return true;
  }

  const forwardedHost = (req.get('x-forwarded-host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (
    forwardedHost &&
    !forwardedHost.startsWith('localhost') &&
    !forwardedHost.startsWith('127.0.0.1') &&
    !forwardedHost.startsWith('[::1]')
  ) {
    return true;
  }

  return false;
}

function setSessionCookie(
  req: Request,
  res: Response,
  rawToken: string,
  expiresAt: string
): void {
  const config = getAppConfig();
  const isHttps = isHttpsRequest(req);
  const maxAgeSeconds = Math.max(
    60,
    Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)
  );

  const parts = [
    `${config.sessionCookieName}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];

  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const config = getAppConfig();
  const isHttps = isHttpsRequest(req);

  const parts = [
    `${config.sessionCookieName}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];

  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

export function createAuthRouter(options?: {
  loginMaxAttempts?: number;
  loginWindowMs?: number;
}): Router {
  const router = Router();
  const loginLimiter = createLoginRateLimiter(
    options?.loginMaxAttempts ?? 10,
    options?.loginWindowMs ?? 15 * 60 * 1000
  );

  router.get(
    '/status',
    asyncHandler(async (_req, res) => {
      res.json(await getAuthStatus());
    })
  );

  router.post('/bootstrap', loginLimiter, asyncHandler(async (req, res, next) => {
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Données invalides.',
      });
      return;
    }

    try {
      const result = await bootstrapAdmin({
        email: parsed.data.email,
        fullName: parsed.data.fullName,
        password: parsed.data.password,
        ipAddress: getClientIp(req),
        userAgent: req.get('user-agent') || null,
      });

      setSessionCookie(req, res, result.rawToken, result.expiresAt);
      res.status(201).json({
        role: 'ADMIN',
        user: result.user,
        expiresAt: result.expiresAt,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      if (err instanceof DatabaseBusyError) {
        next(err);
        return;
      }
      res.status(500).json({
        error: 'Erreur interne lors de la configuration initiale.',
      });
    }
  }));

  router.post('/admin/login', loginLimiter, asyncHandler(async (req, res, next) => {
    const parsed = adminLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Identifiants invalides.',
      });
      return;
    }

    try {
      const result = await loginAdmin({
        email: parsed.data.email,
        password: parsed.data.password,
        ipAddress: getClientIp(req),
        userAgent: req.get('user-agent') || null,
      });

      setSessionCookie(req, res, result.rawToken, result.expiresAt);
      res.json({
        role: 'ADMIN',
        user: result.user,
        expiresAt: result.expiresAt,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      if (err instanceof DatabaseBusyError) {
        next(err);
        return;
      }
      res.status(500).json({
        error: 'Erreur interne lors de la connexion administrateur.',
      });
    }
  }));

  router.post('/client/login', loginLimiter, asyncHandler(async (req, res, next) => {
    const parsed = clientLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Identifiants invalides.',
      });
      return;
    }

    try {
      const result = await loginClient({
        ifNumber: parsed.data.ifNumber,
        accessCode: parsed.data.accessCode,
        ipAddress: getClientIp(req),
        userAgent: req.get('user-agent') || null,
      });

      setSessionCookie(req, res, result.rawToken, result.expiresAt);
      res.json({
        role: 'CLIENT',
        user: result.user,
        expiresAt: result.expiresAt,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      if (err instanceof DatabaseBusyError) {
        next(err);
        return;
      }
      res.status(500).json({
        error: 'Erreur interne lors de la connexion entreprise.',
      });
    }
  }));

  router.get('/me', requireAuth, (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Session invalide.' });
      return;
    }
    if (req.auth.role === 'ADMIN') {
      res.json({
        role: 'ADMIN',
        user: req.auth.admin,
        expiresAt: req.auth.expiresAt,
      });
      return;
    }
    res.json({
      role: 'CLIENT',
      user: req.auth.client,
      expiresAt: req.auth.expiresAt,
    });
  });

  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      if (req.sessionToken) {
        await revokeSessionToken(req.sessionToken);
      }
      if (req.auth) {
        await recordAuditLogAsync({
          actorRole: req.auth.role,
          actorId:
            req.auth.role === 'ADMIN' ? req.auth.admin.id : req.auth.companyId,
          actorLabel:
            req.auth.role === 'ADMIN'
              ? req.auth.admin.email
              : `${req.auth.client.companyName} (IF ${req.auth.client.ifNumber})`,
          action: 'LOGOUT',
          ipAddress: getClientIp(req),
        });
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    })
  );

  return router;
}
