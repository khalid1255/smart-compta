import type { NextFunction, Request, Response } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfProtection(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  // Require explicit custom header to block simple cross-site form/CORS requests
  const requestedWith = req.get('x-requested-with');
  if (
    requestedWith !== 'SmartCompta' &&
    requestedWith !== 'XMLHttpRequest'
  ) {
    res.status(403).json({
      error: 'Requête rejetée : en-tête de sécurité CSRF manquant.',
    });
    return;
  }

  // When Origin is present, verify it matches the server host
  const origin = req.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const forwardedHost = req.get('x-forwarded-host');
      const host = (forwardedHost || req.get('host') || '').split(',')[0].trim();
      if (host && originHost !== host) {
        res.status(403).json({
          error: 'Origine de requête non autorisée.',
        });
        return;
      }
    } catch {
      res.status(403).json({
        error: 'En-tête Origin invalide.',
      });
      return;
    }
  }

  next();
}
