import path from 'node:path';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  dataDir: string;
  dbPath: string;
  documentsDir: string;
  sessionCookieName: string;
  sessionTtlHours: number;
  bcryptRounds: number;
  timezone: string;
  adminEmailEnv: string;
  adminPasswordEnv: string;
  appUrl: string;
  maxUploadSizeBytes: number;
  geminiApiKey: string;
  geminiModel: string;
}

export function getAppConfig(): AppConfig {
  const dataDir = path.resolve(process.cwd(), process.env.DATA_DIR || './data');
  const dbPath = process.env.DB_PATH
    ? path.resolve(process.cwd(), process.env.DB_PATH)
    : path.join(dataDir, 'smart_compta.sqlite');
  const documentsDir = path.join(dataDir, 'documents');
  const maxMb = Math.max(1, Number(process.env.MAX_UPLOAD_SIZE_MB || 10));

  const rawGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const geminiApiKey =
    rawGeminiKey === 'MY_GEMINI_API_KEY' ? '' : rawGeminiKey;
  const geminiModel =
    (process.env.GEMINI_MODEL || '').trim() || 'gemini-4-hydrogen';

  return {
    port: Number(process.env.PORT || 3000),
    nodeEnv: process.env.NODE_ENV || 'development',
    dataDir,
    dbPath,
    documentsDir,
    sessionCookieName: 'smart_compta_session',
    sessionTtlHours: Math.max(1, Number(process.env.SESSION_TTL_HOURS || 12)),
    bcryptRounds: process.env.NODE_ENV === 'test' ? 4 : 12,
    timezone: 'Africa/Casablanca',
    adminEmailEnv: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPasswordEnv: process.env.ADMIN_PASSWORD || '',
    appUrl: process.env.APP_URL || '',
    maxUploadSizeBytes: Number(
      process.env.MAX_UPLOAD_SIZE_BYTES || maxMb * 1024 * 1024
    ),
    geminiApiKey,
    geminiModel,
  };
}
