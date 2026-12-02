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
