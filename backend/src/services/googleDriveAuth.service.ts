import crypto from 'node:crypto';
import { getAppConfig } from '../config/env.ts';
import { getAsyncDb, getDb } from '../database/connection.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';

export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
] as const;

export class LegalDriveError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'LegalDriveError';
    this.statusCode = statusCode;
  }
}

export interface GoogleOAuthTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scope?: string;
}

export interface GoogleDriveUserProfile {
  emailAddress: string | null;
  displayName: string | null;
}

export interface GoogleOAuthTransport {
  exchangeCodeForTokens(params: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }): Promise<GoogleOAuthTokenResponse>;
  refreshAccessToken(params: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
  }): Promise<GoogleOAuthTokenResponse>;
  fetchDriveUserProfile(accessToken: string): Promise<GoogleDriveUserProfile>;
  revokeToken(token: string): Promise<void>;
}

const defaultGoogleOAuthTransport: GoogleOAuthTransport = {
  async exchangeCodeForTokens(params) {
    const body = new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
    });

    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const json = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    if (!response.ok || typeof json.access_token !== 'string') {
      const desc =
        typeof json.error_description === 'string'
          ? json.error_description
          : typeof json.error === 'string'
            ? json.error
            : 'Échec de l’échange du code OAuth Google.';
      throw new LegalDriveError(
        `Authentification Google refusée : ${desc}`,
        400
      );
    }

    return {
      accessToken: json.access_token,
      refreshToken:
        typeof json.refresh_token === 'string' ? json.refresh_token : undefined,
      expiresIn:
        typeof json.expires_in === 'number' ? json.expires_in : 3600,
      scope: typeof json.scope === 'string' ? json.scope : undefined,
    };
  },

  async refreshAccessToken(params) {
    const body = new URLSearchParams({
      refresh_token: params.refreshToken,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      grant_type: 'refresh_token',
    });

    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const json = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    if (!response.ok || typeof json.access_token !== 'string') {
      const errCode = typeof json.error === 'string' ? json.error : 'oauth_error';
      if (errCode === 'invalid_grant') {
        await markDriveConnectionErrorAsync(
          "Le jeton d'accès Google Drive a expiré ou a été révoqué. Veuillez reconnecter le compte Google du cabinet."
        );
      }
      throw new LegalDriveError(
        'Impossible de renouveler la session Google Drive. Veuillez reconnecter le compte Google.',
        401
      );
    }

    return {
      accessToken: json.access_token,
      expiresIn:
        typeof json.expires_in === 'number' ? json.expires_in : 3600,
      scope: typeof json.scope === 'string' ? json.scope : undefined,
    };
  },

  async fetchDriveUserProfile(accessToken) {
    const response = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!response.ok) {
      return { emailAddress: null, displayName: null };
    }
    const data = (await response.json().catch(() => ({}))) as {
      user?: { emailAddress?: string; displayName?: string };
    };
    return {
      emailAddress: data.user?.emailAddress || null,
      displayName: data.user?.displayName || null,
    };
  },

  async revokeToken(token) {
    const body = new URLSearchParams({ token });
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }).catch(() => {
      // Best-effort revocation
    });
  },
};

let activeOAuthTransport: GoogleOAuthTransport = defaultGoogleOAuthTransport;

// Server-memory only cache for short-lived access tokens (never persisted or sent to frontend)
let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

export function setGoogleOAuthTransportForTests(
  transport: GoogleOAuthTransport | null
): void {
  activeOAuthTransport = transport || defaultGoogleOAuthTransport;
  cachedAccessToken = null;
}

export function clearInMemoryDriveAccessToken(): void {
  cachedAccessToken = null;
}

function resolveEncryptionKeyBuffer(): Buffer {
  const raw = getAppConfig().driveTokenEncryptionKey;
  if (!raw) {
    throw new LegalDriveError(
      'La variable serveur DRIVE_TOKEN_ENCRYPTION_KEY est manquante. Configurez-la dans les secrets serveur avant de connecter Google Drive.',
      503
    );
  }

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }

  try {
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length === 32) {
      return b64;
    }
  } catch {
    // Fallback to length check below
  }

  if (Buffer.byteLength(raw, 'utf8') >= 32) {
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }

  throw new LegalDriveError(
    'La clé serveur DRIVE_TOKEN_ENCRYPTION_KEY est trop courte (minimum 32 caractères ou 64 caractères hexadécimaux).',
    503
  );
}

export function encryptRefreshToken(plainToken: string): {
  ciphertext: string;
  iv: string;
  authTag: string;
} {
  const key = resolveEncryptionKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plainToken, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptRefreshToken(params: {
  ciphertext: string;
  iv: string;
  authTag: string;
}): string {
  const key = resolveEncryptionKeyBuffer();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(params.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(params.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(params.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function hashOAuthState(rawState: string): string {
  return crypto.createHash('sha256').update(rawState, 'utf8').digest('hex');
}

async function markDriveConnectionErrorAsync(message: string): Promise<void> {
  try {
    const db = await getAsyncDb();
    await db.execute(
      `UPDATE google_drive_connections
       SET status = 'ERROR', last_sync_error = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = 1`,
      [message]
    );
  } catch {
    // Ignore DB errors inside error marker
  }
}

export interface GoogleDriveStatusDto {
  oauthConfigured: boolean;
  encryptionConfigured: boolean;
  missingEnvVars: string[];
  expectedRedirectUri: string | null;
  connected: boolean;
  status: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  googleEmail: string | null;
  googleDisplayName: string | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
}

type DriveConnectionRow = {
  google_email: string | null;
  google_display_name: string | null;
  root_folder_id: string | null;
  root_folder_name: string | null;
  encrypted_refresh_token: string | null;
  status: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  connected_at: string | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_error: string | null;
};

const SELECT_DRIVE_CONNECTION_STATUS_SQL = `SELECT google_email, google_display_name, root_folder_id, root_folder_name,
        encrypted_refresh_token, status, connected_at,
        last_sync_at, last_sync_status, last_sync_error
 FROM google_drive_connections
 WHERE id = 1`;

const GOOGLE_CLIENT_ID_REGEX =
  /^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/;

export function isValidGoogleClientIdFormat(clientId: string): boolean {
  return GOOGLE_CLIENT_ID_REGEX.test(clientId);
}

function isValidOAuthHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function resolveDriveConfigChecks(requestOrigin?: string): {
  config: ReturnType<typeof getAppConfig>;
  missingEnvVars: string[];
  hasValidClientId: boolean;
  encryptionConfigured: boolean;
  expectedRedirectUri: string | null;
  hasValidRedirectUri: boolean;
} {
  const config = getAppConfig();
  const missingEnvVars: string[] = [];
  const hasValidClientId =
    Boolean(config.googleClientId) &&
    isValidGoogleClientIdFormat(config.googleClientId);

  if (!config.googleClientId) {
    missingEnvVars.push('GOOGLE_CLIENT_ID');
  } else if (!hasValidClientId) {
    missingEnvVars.push(
      'GOOGLE_CLIENT_ID (format .apps.googleusercontent.com invalide)'
    );
  }
  if (!config.googleClientSecret) missingEnvVars.push('GOOGLE_CLIENT_SECRET');

  let encryptionConfigured = false;
  try {
    resolveEncryptionKeyBuffer();
    encryptionConfigured = true;
  } catch {
    missingEnvVars.push('DRIVE_TOKEN_ENCRYPTION_KEY');
  }

  const expectedRedirectUri =
    config.googleOauthRedirectUri ||
    (requestOrigin
      ? `${requestOrigin}/api/admin/google-drive/oauth/callback`
      : null);

  const hasValidRedirectUri =
    Boolean(expectedRedirectUri) &&
    isValidOAuthHttpUrl(expectedRedirectUri as string);

  if (!expectedRedirectUri) {
    missingEnvVars.push('GOOGLE_OAUTH_REDIRECT_URI');
  } else if (!hasValidRedirectUri) {
    missingEnvVars.push('GOOGLE_OAUTH_REDIRECT_URI (URL http/https invalide)');
  }

  return {
    config,
    missingEnvVars,
    hasValidClientId,
    encryptionConfigured,
    expectedRedirectUri,
    hasValidRedirectUri,
  };
}

function buildDriveStatusDto(
  checks: ReturnType<typeof resolveDriveConfigChecks>,
  row: DriveConnectionRow | null | undefined
): GoogleDriveStatusDto {
  const effectiveRootFolderId =
    row?.root_folder_id || checks.config.googleDriveLegalRootFolderId || null;

  const connected = Boolean(
    row && row.status === 'CONNECTED' && row.encrypted_refresh_token
  );

  return {
    oauthConfigured:
      checks.hasValidClientId &&
      Boolean(checks.config.googleClientSecret) &&
      checks.encryptionConfigured &&
      checks.hasValidRedirectUri,
    encryptionConfigured: checks.encryptionConfigured,
    missingEnvVars: checks.missingEnvVars,
    expectedRedirectUri: checks.expectedRedirectUri,
    connected,
    status: row?.status || 'DISCONNECTED',
    googleEmail: row?.google_email || null,
    googleDisplayName: row?.google_display_name || null,
    rootFolderId: effectiveRootFolderId,
    rootFolderName: row?.root_folder_name || null,
    connectedAt: row?.connected_at || null,
    lastSyncAt: row?.last_sync_at || null,
    lastSyncStatus: row?.last_sync_status || null,
    lastSyncError: row?.last_sync_error || null,
  };
}

export function getGoogleDriveStatus(
  requestOrigin?: string
): GoogleDriveStatusDto {
  const checks = resolveDriveConfigChecks(requestOrigin);
  const db = getDb();
  const row = db
    .prepare(SELECT_DRIVE_CONNECTION_STATUS_SQL)
    .get() as DriveConnectionRow | undefined;

  return buildDriveStatusDto(checks, row);
}

export async function getGoogleDriveStatusAsync(
  requestOrigin?: string
): Promise<GoogleDriveStatusDto> {
  const checks = resolveDriveConfigChecks(requestOrigin);
  const db = await getAsyncDb();
  const row = await db.queryOne<DriveConnectionRow>(
    SELECT_DRIVE_CONNECTION_STATUS_SQL
  );

  return buildDriveStatusDto(checks, row);
}

function validateOAuthStartParams(params: {
  sessionId: number;
  requestOrigin?: string;
}): {
  config: ReturnType<typeof getAppConfig>;
  redirectUri: string;
} {
  const config = getAppConfig();
  if (!config.googleClientId || !config.googleClientSecret) {
    throw new LegalDriveError(
      'Identifiants OAuth Google manquants côté serveur (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).',
      503
    );
  }
  if (!isValidGoogleClientIdFormat(config.googleClientId)) {
    throw new LegalDriveError(
      "Format de GOOGLE_CLIENT_ID invalide côté serveur : vérifiez que la variable contient l'identifiant complet « ...apps.googleusercontent.com » sans guillemets ni espaces.",
      503
    );
  }
  resolveEncryptionKeyBuffer();

  const redirectUri =
    config.googleOauthRedirectUri ||
    (params.requestOrigin
      ? `${params.requestOrigin}/api/admin/google-drive/oauth/callback`
      : '');

  if (!redirectUri) {
    throw new LegalDriveError(
      'URL de redirection OAuth introuvable. Définissez GOOGLE_OAUTH_REDIRECT_URI ou APP_URL sur le serveur.',
      503
    );
  }
  if (!isValidOAuthHttpUrl(redirectUri)) {
    throw new LegalDriveError(
      'URL de redirection OAuth invalide côté serveur (GOOGLE_OAUTH_REDIRECT_URI / APP_URL).',
      503
    );
  }

  if (!Number.isInteger(params.sessionId) || params.sessionId <= 0) {
    throw new LegalDriveError(
      'Session administrateur invalide pour initier la connexion Google Drive.',
      403
    );
  }

  return { config, redirectUri };
}

function buildGoogleOAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  rawState: string;
}): string {
  const authParams = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: GOOGLE_DRIVE_SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state: params.rawState,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`;
}

export function startGoogleDriveOAuth(params: {
  adminId: number | null;
  sessionId: number;
  requestOrigin?: string;
  actorLabel: string;
  ipAddress: string | null;
}): { authorizationUrl: string; redirectUri: string } {
  const { config, redirectUri } = validateOAuthStartParams(params);

  const db = getDb();
  const rawState = crypto.randomBytes(32).toString('base64url');
  const stateHash = hashOAuthState(rawState);
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  db.prepare(
    `DELETE FROM google_oauth_states WHERE expires_at < ? OR used_at IS NOT NULL`
  ).run(nowIso);

  db.prepare(
    `INSERT INTO google_oauth_states (state_hash, admin_id, session_id, redirect_uri, expires_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(stateHash, params.adminId, params.sessionId, redirectUri, expiresAt);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.adminId,
    actorLabel: params.actorLabel,
    action: 'DRIVE_OAUTH_START',
    targetType: 'google_drive_connection',
    targetId: 1,
    ipAddress: params.ipAddress,
  });

  return {
    authorizationUrl: buildGoogleOAuthUrl({
      clientId: config.googleClientId,
      redirectUri,
      rawState,
    }),
    redirectUri,
  };
}

export async function startGoogleDriveOAuthAsync(params: {
  adminId: number | null;
  sessionId: number;
  requestOrigin?: string;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ authorizationUrl: string; redirectUri: string }> {
  const { config, redirectUri } = validateOAuthStartParams(params);

  const db = await getAsyncDb();
  const rawState = crypto.randomBytes(32).toString('base64url');
  const stateHash = hashOAuthState(rawState);
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await db.execute(
    `DELETE FROM google_oauth_states WHERE expires_at < ? OR used_at IS NOT NULL`,
    [nowIso]
  );

  await db.execute(
    `INSERT INTO google_oauth_states (state_hash, admin_id, session_id, redirect_uri, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [stateHash, params.adminId, params.sessionId, redirectUri, expiresAt]
  );

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.adminId,
    actorLabel: params.actorLabel,
    action: 'DRIVE_OAUTH_START',
    targetType: 'google_drive_connection',
    targetId: 1,
    ipAddress: params.ipAddress,
  });

  return {
    authorizationUrl: buildGoogleOAuthUrl({
      clientId: config.googleClientId,
      redirectUri,
      rawState,
    }),
    redirectUri,
  };
}

export async function completeGoogleDriveOAuthCallback(params: {
  code: string;
  state: string;
  currentAdminId?: number | null;
  currentSessionId?: number;
  actorLabelFallback?: string;
  ipAddress: string | null;
}): Promise<{ googleEmail: string | null; googleDisplayName: string | null }> {
  const config = getAppConfig();
  if (!config.googleClientId || !config.googleClientSecret) {
    throw new LegalDriveError(
      'Identifiants OAuth Google manquants côté serveur.',
      503
    );
  }

  if (
    params.currentSessionId === undefined ||
    !Number.isInteger(params.currentSessionId) ||
    params.currentSessionId <= 0
  ) {
    throw new LegalDriveError(
      'Session administrateur requise pour ce retour OAuth.',
      403
    );
  }

  const db = await getAsyncDb();
  const stateHash = hashOAuthState(params.state);

  const stateRow = await db.transaction(async (tx) => {
    const row = await tx.queryOne<{
      id: number;
      admin_id: number | null;
      session_id: number | null;
      redirect_uri: string;
      expires_at: string;
      used_at: string | null;
    }>(
      `SELECT id, admin_id, session_id, redirect_uri, expires_at, used_at
       FROM google_oauth_states
       WHERE state_hash = ?`,
      [stateHash]
    );

    if (!row || row.used_at !== null) {
      throw new LegalDriveError(
        'État de sécurité OAuth invalide ou déjà utilisé.',
        400
      );
    }

    if (Date.parse(row.expires_at) <= Date.now()) {
      throw new LegalDriveError(
        'La demande de connexion Google Drive a expiré. Veuillez réessayer.',
        400
      );
    }

    const rowSessionId =
      row.session_id !== null && row.session_id !== undefined
        ? Number(row.session_id)
        : null;
    if (rowSessionId === null || params.currentSessionId !== rowSessionId) {
      throw new LegalDriveError(
        'Session administrateur incohérente pour ce retour OAuth.',
        403
      );
    }

    const expectedAdminId = params.currentAdminId ?? null;
    const rowAdminId =
      row.admin_id !== null && row.admin_id !== undefined
        ? Number(row.admin_id)
        : null;
    if (rowAdminId !== expectedAdminId) {
      throw new LegalDriveError(
        'Session administrateur incohérente pour ce retour OAuth.',
        403
      );
    }

    await tx.execute(
      `UPDATE google_oauth_states SET used_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [Number(row.id)]
    );

    return {
      ...row,
      id: Number(row.id),
      admin_id: rowAdminId,
      session_id: rowSessionId,
    };
  });

  const tokenData = await activeOAuthTransport.exchangeCodeForTokens({
    code: params.code,
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri: stateRow.redirect_uri,
  });

  const existingConn = await db.queryOne<{
    encrypted_refresh_token: string | null;
    token_iv: string | null;
    token_auth_tag: string | null;
    root_folder_id: string | null;
    root_folder_name: string | null;
  }>(
    `SELECT encrypted_refresh_token, token_iv, token_auth_tag, root_folder_id, root_folder_name
     FROM google_drive_connections WHERE id = 1`
  );

  let encryptedToken: { ciphertext: string; iv: string; authTag: string };
  if (tokenData.refreshToken) {
    encryptedToken = encryptRefreshToken(tokenData.refreshToken);
  } else if (
    existingConn?.encrypted_refresh_token &&
    existingConn.token_iv &&
    existingConn.token_auth_tag
  ) {
    encryptedToken = {
      ciphertext: existingConn.encrypted_refresh_token,
      iv: existingConn.token_iv,
      authTag: existingConn.token_auth_tag,
    };
  } else {
    throw new LegalDriveError(
      "Google n'a pas renvoyé de jeton de renouvellement (refresh token). Révoquez l'accès précédent dans votre compte Google puis reconnectez.",
      400
    );
  }

  const profile = await activeOAuthTransport.fetchDriveUserProfile(
    tokenData.accessToken
  );

  // Cache short-lived access token in server memory only
  cachedAccessToken = {
    token: tokenData.accessToken,
    expiresAtMs: Date.now() + Math.max(60, tokenData.expiresIn - 60) * 1000,
  };

  const rootFolderId =
    existingConn?.root_folder_id ||
    config.googleDriveLegalRootFolderId ||
    null;

  await db.execute(
    `INSERT INTO google_drive_connections (
       id, connected_by_admin_id, google_email, google_display_name,
       root_folder_id, root_folder_name, encrypted_refresh_token, token_iv, token_auth_tag,
       scopes, status, connected_at, last_sync_error, updated_at
     ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONNECTED', CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP)
     ON CONFLICT(id) DO UPDATE SET
       connected_by_admin_id = excluded.connected_by_admin_id,
       google_email = excluded.google_email,
       google_display_name = excluded.google_display_name,
       root_folder_id = COALESCE(google_drive_connections.root_folder_id, excluded.root_folder_id),
       encrypted_refresh_token = excluded.encrypted_refresh_token,
       token_iv = excluded.token_iv,
       token_auth_tag = excluded.token_auth_tag,
       scopes = excluded.scopes,
       status = 'CONNECTED',
       connected_at = CURRENT_TIMESTAMP,
       last_sync_error = NULL,
       updated_at = CURRENT_TIMESTAMP`,
    [
      stateRow.admin_id,
      profile.emailAddress,
      profile.displayName,
      rootFolderId,
      existingConn?.root_folder_name || null,
      encryptedToken.ciphertext,
      encryptedToken.iv,
      encryptedToken.authTag,
      tokenData.scope || GOOGLE_DRIVE_SCOPES.join(' '),
    ]
  );

  let actorLabel = params.actorLabelFallback || 'admin';
  if (stateRow.admin_id) {
    const adminRow = await db.queryOne<{ email: string }>(
      'SELECT email FROM admins WHERE id = ?',
      [stateRow.admin_id]
    );
    if (adminRow?.email) actorLabel = adminRow.email;
  }

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: stateRow.admin_id,
    actorLabel,
    action: 'DRIVE_OAUTH_CONNECT',
    targetType: 'google_drive_connection',
    targetId: 1,
    details: { googleEmail: profile.emailAddress },
    ipAddress: params.ipAddress,
  });

  return {
    googleEmail: profile.emailAddress,
    googleDisplayName: profile.displayName,
  };
}

export async function getValidDriveAccessToken(): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAtMs > Date.now()) {
    return cachedAccessToken.token;
  }

  const config = getAppConfig();
  if (!config.googleClientId || !config.googleClientSecret) {
    throw new LegalDriveError(
      'Identifiants OAuth Google manquants côté serveur.',
      503
    );
  }

  const db = await getAsyncDb();
  const row = await db.queryOne<{
    encrypted_refresh_token: string | null;
    token_iv: string | null;
    token_auth_tag: string | null;
    status: string;
  }>(
    `SELECT encrypted_refresh_token, token_iv, token_auth_tag, status
     FROM google_drive_connections WHERE id = 1`
  );

  if (
    !row ||
    row.status === 'DISCONNECTED' ||
    !row.encrypted_refresh_token ||
    !row.token_iv ||
    !row.token_auth_tag
  ) {
    throw new LegalDriveError(
      "Google Drive n'est pas connecté. Veuillez connecter le compte Google du cabinet depuis l'interface d'administration.",
      503
    );
  }

  const refreshToken = decryptRefreshToken({
    ciphertext: row.encrypted_refresh_token,
    iv: row.token_iv,
    authTag: row.token_auth_tag,
  });

  const refreshed = await activeOAuthTransport.refreshAccessToken({
    refreshToken,
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
  });

  cachedAccessToken = {
    token: refreshed.accessToken,
    expiresAtMs: Date.now() + Math.max(60, refreshed.expiresIn - 60) * 1000,
  };

  await db.execute(
    `UPDATE google_drive_connections
     SET status = 'CONNECTED', last_sync_error = NULL, updated_at = CURRENT_TIMESTAMP
     WHERE id = 1 AND status != 'CONNECTED'`
  );

  return refreshed.accessToken;
}

export async function disconnectGoogleDrive(params: {
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  const row = await db.queryOne<{
    encrypted_refresh_token: string | null;
    token_iv: string | null;
    token_auth_tag: string | null;
  }>(
    `SELECT encrypted_refresh_token, token_iv, token_auth_tag
     FROM google_drive_connections WHERE id = 1`
  );

  if (row?.encrypted_refresh_token && row.token_iv && row.token_auth_tag) {
    try {
      const plain = decryptRefreshToken({
        ciphertext: row.encrypted_refresh_token,
        iv: row.token_iv,
        authTag: row.token_auth_tag,
      });
      await activeOAuthTransport.revokeToken(plain);
    } catch {
      // Proceed with local disconnection even if remote revocation fails
    }
  }

  cachedAccessToken = null;

  await db.execute(
    `UPDATE google_drive_connections
     SET encrypted_refresh_token = NULL,
         token_iv = NULL,
         token_auth_tag = NULL,
         google_email = NULL,
         google_display_name = NULL,
         status = 'DISCONNECTED',
         last_sync_error = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = 1`
  );

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DRIVE_OAUTH_DISCONNECT',
    targetType: 'google_drive_connection',
    targetId: 1,
    ipAddress: params.ipAddress,
  });
}
