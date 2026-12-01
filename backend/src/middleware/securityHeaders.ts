import helmet from 'helmet';

export function createSecurityHeadersMiddleware() {
  return helmet({
    // Do not send X-Frame-Options so AI Studio iframe preview works; use CSP frame-ancestors instead
    frameguard: false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameSrc: ["'self'", 'blob:'],
        objectSrc: ["'self'", 'blob:'],
        baseUri: ["'self'"],
        frameAncestors: [
          "'self'",
          'https://aistudio.google.com',
          'https://*.google.com',
        ],
      },
    },
  });
}
