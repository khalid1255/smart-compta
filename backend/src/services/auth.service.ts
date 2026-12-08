import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { getAppConfig } from '../config/env.ts';
import { getAsyncDb } from '../database/connection.ts';
import { recordAuditLogAsync } from './audit.service.ts';

// Precomputed dummy bcrypt hash to equalize timing when account is not found
const DUMMY_BCRYPT_HASH =
  '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

export interface AdminUser {
  id: number | null;
  email: string;
  fullName: string;
  role: 'ADMIN';
}

export interface ClientCompanyProfile {
  id: number;
  companyName: string;
  legalForm: string;
  ifNumber: string;
  iceNumber: string | null;
  rcNumber: string | null;
  cnssNumber: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  mainActivity: string | null;
  taxRegime: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
  lastLoginAt: string | null;
  role: 'CLIENT';
}

export type AuthIdentity =
  | { role: 'ADMIN'; admin: AdminUser; sessionId: number; expiresAt: string }
  | {
      role: 'CLIENT';
      companyId: number;
      client: ClientCompanyProfile;
      sessionId: number;
      expiresAt: string;
    };

export interface AuthStatus {
  adminConfigured: boolean;
  envControlled: boolean;
  requiresBootstrap: boolean;
}

export class AuthError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
  }
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export async function getAuthStatus(): Promise<AuthStatus> {
  const config = getAppConfig();
  if (config.adminPasswordEnv.length > 0) {
    return {
      adminConfigured: true,
      envControlled: true,
      requiresBootstrap: false,
    };
  }

  const db = await getAsyncDb();
  const row = await db.queryOne<{ total: number }>(
    'SELECT COUNT(*) AS total FROM admins'
  );
  const hasAdmin = Number(row?.total ?? 0) > 0;

  return {
    adminConfigured: hasAdmin,
    envControlled: false,
    requiresBootstrap: !hasAdmin,
  };
}

async function getSessionTtlHours(): Promise<number> {
  const config = getAppConfig();
  try {
    const db = await getAsyncDb();
    const row = await db.queryOne<{ session_ttl_hours: number }>(
      'SELECT session_ttl_hours FROM settings WHERE id = 1'
    );
    if (
      row &&
      Number(row.session_ttl_hours) >= 1 &&
      Number(row.session_ttl_hours) <= 168
    ) {
      return Number(row.session_ttl_hours);
    }
  } catch {
    // Fallback to config
  }
  return config.sessionTtlHours;
}

async function createSessionRecord(params: {
  role: 'ADMIN' | 'CLIENT';
  adminId: number | null;
  companyId: number | null;
  ipAddress: string | null;
  userAgent: string | null;
}): Promise<{ rawToken: string; expiresAt: string }> {
  const db = await getAsyncDb();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const ttlHours = await getSessionTtlHours();
  const expiresAt = new Date(
    Date.now() + ttlHours * 60 * 60 * 1000
  ).toISOString();

  await db.execute(
    `INSERT INTO sessions (token_hash, role, admin_id, company_id, ip_address, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      tokenHash,
      params.role,
      params.adminId,
      params.companyId,
      params.ipAddress,
      params.userAgent,
      expiresAt,
    ]
  );

  return { rawToken, expiresAt };
}

export async function bootstrapAdmin(params: {
  email: string;
  fullName: string;
  password: string;
  ipAddress: string | null;
  userAgent: string | null;
}): Promise<{ user: AdminUser; rawToken: string; expiresAt: string }> {
  const config = getAppConfig();
  if (config.adminPasswordEnv.length > 0) {
    throw new AuthError(
      'Le compte administrateur est configuré via les variables serveur.',
      403
    );
  }

  const normalizedEmail = params.email.trim().toLowerCase();
  const cleanName = params.fullName.trim();
  const passwordHash = await bcrypt.hash(params.password, config.bcryptRounds);
  const db = await getAsyncDb();

  const createdAdminId = await db.transaction(async (tx) => {
    const countRow = await tx.queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM admins'
    );
    if (Number(countRow?.total ?? 0) > 0) {
      throw new AuthError(
        'Un compte administrateur existe déjà. La configuration initiale est verrouillée.',
        403
      );
    }

    const inserted = await tx.queryOne<{ id: number }>(
      `INSERT INTO admins (email, full_name, password_hash, is_active, last_login_at)
       VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)
       RETURNING id`,
      [normalizedEmail, cleanName, passwordHash]
    );

    if (!inserted || typeof inserted.id !== 'number') {
      throw new Error("Impossible de récupérer l'identifiant administrateur créé.");
    }

    return inserted.id;
  });

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: createdAdminId,
    actorLabel: normalizedEmail,
    action: 'ADMIN_BOOTSTRAP',
    targetType: 'admin',
    targetId: createdAdminId,
    details: { email: normalizedEmail },
    ipAddress: params.ipAddress,
  });

  const session = await createSessionRecord({
    role: 'ADMIN',
    adminId: createdAdminId,
    companyId: null,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    user: {
      id: createdAdminId,
      email: normalizedEmail,
      fullName: cleanName,
      role: 'ADMIN',
    },
    rawToken: session.rawToken,
    expiresAt: session.expiresAt,
  };
}

export async function loginAdmin(params: {
  email: string;
  password: string;
  ipAddress: string | null;
  userAgent: string | null;
}): Promise<{ user: AdminUser; rawToken: string; expiresAt: string }> {
  const config = getAppConfig();
  const db = await getAsyncDb();
  const normalizedEmail = params.email.trim().toLowerCase();

  // Environment variable override if ADMIN_PASSWORD is provided
  if (config.adminPasswordEnv.length > 0) {
    const expectedEmail = config.adminEmailEnv || normalizedEmail;
    const emailMatches = normalizedEmail === expectedEmail;
    // Timing-safe comparison for env password
    const providedBuf = Buffer.from(params.password, 'utf8');
    const expectedBuf = Buffer.from(config.adminPasswordEnv, 'utf8');
    const passwordMatches =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!emailMatches || !passwordMatches) {
      await recordAuditLogAsync({
        actorRole: 'SYSTEM',
        actorLabel: normalizedEmail || 'inconnu',
        action: 'ADMIN_LOGIN_FAILED',
        targetType: 'auth',
        details: { reason: 'invalid_env_credentials' },
        ipAddress: params.ipAddress,
      });
      throw new AuthError('Email ou mot de passe administrateur invalide.', 401);
    }

    const session = await createSessionRecord({
      role: 'ADMIN',
      adminId: null,
      companyId: null,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    await recordAuditLogAsync({
      actorRole: 'ADMIN',
      actorLabel: normalizedEmail,
      action: 'ADMIN_LOGIN_SUCCESS',
      targetType: 'auth',
      details: { mode: 'env_override' },
      ipAddress: params.ipAddress,
    });

    return {
      user: {
        id: null,
        email: normalizedEmail,
        fullName: 'Administrateur Cabinet',
        role: 'ADMIN',
      },
      rawToken: session.rawToken,
      expiresAt: session.expiresAt,
    };
  }

  const adminRow = await db.queryOne<{
    id: number;
    email: string;
    full_name: string;
    password_hash: string;
    is_active: number;
  }>(
    `SELECT id, email, full_name, password_hash, is_active
     FROM admins
     WHERE email = ?`,
    [normalizedEmail]
  );

  const hashToCheck = adminRow ? adminRow.password_hash : DUMMY_BCRYPT_HASH;
  const passwordValid = await bcrypt.compare(params.password, hashToCheck);

  if (!adminRow || !passwordValid) {
    await recordAuditLogAsync({
      actorRole: 'SYSTEM',
      actorLabel: normalizedEmail || 'inconnu',
      action: 'ADMIN_LOGIN_FAILED',
      targetType: 'auth',
      details: { reason: 'invalid_credentials' },
      ipAddress: params.ipAddress,
    });
    throw new AuthError('Email ou mot de passe administrateur invalide.', 401);
  }

  if (Number(adminRow.is_active) !== 1) {
    throw new AuthError('Ce compte administrateur est désactivé.', 403);
  }

  await db.execute(
    `UPDATE admins SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [adminRow.id]
  );

  const session = await createSessionRecord({
    role: 'ADMIN',
    adminId: adminRow.id,
    companyId: null,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: adminRow.id,
    actorLabel: adminRow.email,
    action: 'ADMIN_LOGIN_SUCCESS',
    targetType: 'admin',
    targetId: adminRow.id,
    ipAddress: params.ipAddress,
  });

  return {
    user: {
      id: adminRow.id,
      email: adminRow.email,
      fullName: adminRow.full_name,
      role: 'ADMIN',
    },
    rawToken: session.rawToken,
    expiresAt: session.expiresAt,
  };
}

export async function loginClient(params: {
  ifNumber: string;
  accessCode: string;
  ipAddress: string | null;
  userAgent: string | null;
}): Promise<{ user: ClientCompanyProfile; rawToken: string; expiresAt: string }> {
  const db = await getAsyncDb();
  const normalizedIf = params.ifNumber.trim();

  const company = await db.queryOne<{
    id: number;
    company_name: string;
    legal_form: string;
    if_number: string;
    ice_number: string | null;
    rc_number: string | null;
    cnss_number: string | null;
    address: string | null;
    city: string | null;
    phone: string | null;
    email: string | null;
    main_activity: string | null;
    tax_regime: string | null;
    status: 'ACTIVE' | 'SUSPENDED';
    is_archived: number;
    access_code_hash: string | null;
    created_at: string;
    last_login_at: string | null;
  }>(
    `SELECT id, company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
            address, city, phone, email, main_activity, tax_regime, status, is_archived,
            access_code_hash, created_at, last_login_at
     FROM companies
     WHERE if_number = ?`,
    [normalizedIf]
  );

  const hashToCheck =
    company && company.access_code_hash
      ? company.access_code_hash
      : DUMMY_BCRYPT_HASH;
  const codeValid = await bcrypt.compare(params.accessCode, hashToCheck);

  if (!company || !company.access_code_hash || !codeValid) {
    await recordAuditLogAsync({
      actorRole: 'SYSTEM',
      actorLabel: normalizedIf || 'IF_inconnu',
      action: 'CLIENT_LOGIN_FAILED',
      targetType: 'company',
      targetId: company?.id ?? null,
      details: { ifNumber: normalizedIf },
      ipAddress: params.ipAddress,
    });
    throw new AuthError(
      "Identifiant Fiscal (IF) ou code d'accès invalide.",
      401
    );
  }

  if (company.status !== 'ACTIVE' || Number(company.is_archived) === 1) {
    await recordAuditLogAsync({
      actorRole: 'CLIENT',
      actorId: company.id,
      actorLabel: `${company.company_name} (IF ${company.if_number})`,
      action: 'CLIENT_LOGIN_BLOCKED_SUSPENDED',
      targetType: 'company',
      targetId: company.id,
      ipAddress: params.ipAddress,
    });
    throw new AuthError(
      Number(company.is_archived) === 1
        ? 'Ce compte entreprise est archivé. Veuillez contacter votre cabinet comptable.'
        : 'Ce compte entreprise est actuellement suspendu. Veuillez contacter votre cabinet comptable.',
      403
    );
  }

  await db.execute(
    `UPDATE companies SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [company.id]
  );

  const session = await createSessionRecord({
    role: 'CLIENT',
    adminId: null,
    companyId: company.id,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  await recordAuditLogAsync({
    actorRole: 'CLIENT',
    actorId: company.id,
    actorLabel: `${company.company_name} (IF ${company.if_number})`,
    action: 'CLIENT_LOGIN_SUCCESS',
    targetType: 'company',
    targetId: company.id,
    ipAddress: params.ipAddress,
  });

  return {
    user: {
      id: company.id,
      companyName: company.company_name,
      legalForm: company.legal_form,
      ifNumber: company.if_number,
      iceNumber: company.ice_number,
      rcNumber: company.rc_number,
      cnssNumber: company.cnss_number,
      address: company.address,
      city: company.city,
      phone: company.phone,
      email: company.email,
      mainActivity: company.main_activity,
      taxRegime: company.tax_regime,
      status: company.status,
      createdAt: company.created_at,
      lastLoginAt: company.last_login_at,
      role: 'CLIENT',
    },
    rawToken: session.rawToken,
    expiresAt: session.expiresAt,
  };
}

export async function verifySessionToken(
  rawToken: string
): Promise<AuthIdentity | null> {
  if (!rawToken || rawToken.length < 32) {
    return null;
  }

  const db = await getAsyncDb();
  const tokenHash = hashToken(rawToken);
  const sessionRow = await db.queryOne<{
    id: number;
    role: 'ADMIN' | 'CLIENT';
    admin_id: number | null;
    company_id: number | null;
    expires_at: string;
  }>(
    `SELECT id, role, admin_id, company_id, expires_at
     FROM sessions
     WHERE token_hash = ?`,
    [tokenHash]
  );

  if (!sessionRow) {
    return null;
  }

  if (Date.parse(sessionRow.expires_at) <= Date.now()) {
    await db.execute('DELETE FROM sessions WHERE id = ?', [sessionRow.id]);
    return null;
  }

  await db.execute(
    `UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [sessionRow.id]
  );

  if (sessionRow.role === 'ADMIN') {
    const config = getAppConfig();
    if (sessionRow.admin_id !== null) {
      const adminRow = await db.queryOne<{
        id: number;
        email: string;
        full_name: string;
        is_active: number;
      }>('SELECT id, email, full_name, is_active FROM admins WHERE id = ?', [
        sessionRow.admin_id,
      ]);

      if (!adminRow || Number(adminRow.is_active) !== 1) {
        await db.execute('DELETE FROM sessions WHERE id = ?', [sessionRow.id]);
        return null;
      }
      return {
        role: 'ADMIN',
        admin: {
          id: adminRow.id,
          email: adminRow.email,
          fullName: adminRow.full_name,
          role: 'ADMIN',
        },
        sessionId: sessionRow.id,
        expiresAt: sessionRow.expires_at,
      };
    }

    if (config.adminPasswordEnv.length === 0) {
      await db.execute('DELETE FROM sessions WHERE id = ?', [sessionRow.id]);
      return null;
    }

    return {
      role: 'ADMIN',
      admin: {
        id: null,
        email: config.adminEmailEnv || 'admin@smartcompta.ma',
        fullName: 'Administrateur Cabinet',
        role: 'ADMIN',
      },
      sessionId: sessionRow.id,
      expiresAt: sessionRow.expires_at,
    };
  }

  if (sessionRow.role === 'CLIENT' && sessionRow.company_id !== null) {
    const company = await db.queryOne<{
      id: number;
      company_name: string;
      legal_form: string;
      if_number: string;
      ice_number: string | null;
      rc_number: string | null;
      cnss_number: string | null;
      address: string | null;
      city: string | null;
      phone: string | null;
      email: string | null;
      main_activity: string | null;
      tax_regime: string | null;
      status: 'ACTIVE' | 'SUSPENDED';
      is_archived: number;
      created_at: string;
      last_login_at: string | null;
    }>(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
              address, city, phone, email, main_activity, tax_regime, status, is_archived,
              created_at, last_login_at
       FROM companies
       WHERE id = ?`,
      [sessionRow.company_id]
    );

    if (!company || company.status !== 'ACTIVE' || Number(company.is_archived) === 1) {
      await db.execute('DELETE FROM sessions WHERE id = ?', [sessionRow.id]);
      return null;
    }

    return {
      role: 'CLIENT',
      companyId: company.id,
      client: {
        id: company.id,
        companyName: company.company_name,
        legalForm: company.legal_form,
        ifNumber: company.if_number,
        iceNumber: company.ice_number,
        rcNumber: company.rc_number,
        cnssNumber: company.cnss_number,
        address: company.address,
        city: company.city,
        phone: company.phone,
        email: company.email,
        mainActivity: company.main_activity,
        taxRegime: company.tax_regime,
        status: company.status,
        createdAt: company.created_at,
        lastLoginAt: company.last_login_at,
        role: 'CLIENT',
      },
      sessionId: sessionRow.id,
      expiresAt: sessionRow.expires_at,
    };
  }

  return null;
}

export async function revokeSessionToken(rawToken: string): Promise<void> {
  if (!rawToken) return;
  const db = await getAsyncDb();
  const tokenHash = hashToken(rawToken);
  await db.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}

export async function purgeExpiredSessions(): Promise<number> {
  const db = await getAsyncDb();
  const result = await db.execute(
    'DELETE FROM sessions WHERE expires_at <= ?',
    [new Date().toISOString()]
  );
  return result.rowCount;
}

export async function hashSecret(plainText: string): Promise<string> {
  const config = getAppConfig();
  return bcrypt.hash(plainText, config.bcryptRounds);
}

export function generateAccessCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (len: number) =>
    Array.from({ length: len }, () =>
      alphabet[crypto.randomInt(0, alphabet.length)]
    ).join('');
  return `SC-${pick(4)}-${pick(4)}`;
}
