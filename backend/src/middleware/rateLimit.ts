import type { Request } from 'express';
import rateLimit from 'express-rate-limit';

export function createLoginRateLimiter(maxAttempts = 10, windowMs = 15 * 60 * 1000) {
  return rateLimit({
    windowMs,
    max: maxAttempts,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error:
        'Trop de tentatives de connexion. Veuillez patienter avant de réessayer.',
    },
  });
}

export function createAiRateLimiter(maxRequests = 20, windowMs = 60 * 1000) {
  return rateLimit({
    windowMs,
    max: maxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
      if (req.auth?.role === 'CLIENT') {
        return `client:${req.auth.companyId}`;
      }
      if (req.auth?.role === 'ADMIN') {
        return `admin:${req.auth.admin.id ?? 'env'}`;
      }
      return 'unauthenticated';
    },
    message: {
      error:
        "Trop de requêtes envoyées à l'assistant IA. Veuillez patienter quelques instants avant de réessayer.",
    },
  });
}
