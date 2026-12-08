import type { NextFunction, Request, Response } from 'express';
import { getAppConfig } from '../config/env.ts';
import {
  verifySessionToken,
  type AuthIdentity,
} from '../services/auth.service.ts';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthIdentity;
      sessionToken?: string;
    }
  }
}

export function extractSessionToken(req: Request): string | null {
  const config = getAppConfig();
  const cookieToken = req.cookies?.[config.sessionCookieName];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }

  const authHeader = req.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken.length > 0) {
      return bearerToken;
    }
  }

  return null;
}

export async function attachAuthSession(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawToken = extractSessionToken(req);
    if (rawToken) {
      const identity = await verifySessionToken(rawToken);
      if (identity) {
        req.auth = identity;
        req.sessionToken = rawToken;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    res.status(401).json({
      error: 'Authentification requise. Veuillez vous connecter.',
    });
    return;
  }
  next();
}

export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    res.status(401).json({
      error: 'Authentification requise. Veuillez vous connecter.',
    });
    return;
  }
  if (req.auth.role !== 'ADMIN') {
    res.status(403).json({
      error: 'Accès refusé. Droits administrateur requis.',
    });
    return;
  }
  next();
}

export function requireClient(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    res.status(401).json({
      error: 'Authentification requise. Veuillez vous connecter.',
    });
    return;
  }
  if (req.auth.role !== 'CLIENT') {
    res.status(403).json({
      error: 'Accès réservé aux comptes entreprises clients.',
    });
    return;
  }
  next();
}
