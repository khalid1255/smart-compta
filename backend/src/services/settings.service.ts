import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';

export class SettingsServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'SettingsServiceError';
    this.statusCode = statusCode;
  }
}

export interface BusinessSettingsDto {
  cabinetName: string;
  legalNotice: string | null;
  logoUrl: string | null;
  address: string | null;
  city: string;
  phone: string | null;
  email: string | null;
  ifNumber: string | null;
  iceNumber: string | null;
  rcNumber: string | null;
  currency: string;
  timezone: string;
  defaultTvaRate: number;
  quotationPrefix: string;
  quotationValidityDays: number;
  defaultPaymentTerms: string | null;
  defaultConditions: string | null;
  sessionTtlHours: number;
  updatedAt: string;
}

function validateLogoDataUrl(logoUrl: string | null | undefined): string | null {
  if (!logoUrl || !logoUrl.trim()) return null;
  const trimmed = logoUrl.trim();

  // Accept safe raster image data URLs only (PNG/JPEG) up to ~350 KB base64 to keep SQLite & PDF generation crisp & XSS-free
  if (/^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length > 500_000) {
      throw new SettingsServiceError(
        'Le logo encodé est trop volumineux (maximum ~350 Ko).',
        400
      );
    }
    return trimmed;
  }

  throw new SettingsServiceError(
    'Format de logo invalide. Veuillez importer une image PNG ou JPG valide.',
    400
  );
}

function validateTimezone(timezone: string): string {
  const cleaned = timezone.trim();
  if (!cleaned || cleaned.length > 80) {
    throw new SettingsServiceError('Fuseau horaire invalide.', 400);
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: cleaned });
    return cleaned;
  } catch {
    throw new SettingsServiceError(
      `Fuseau horaire non reconnu (${cleaned}).`,
      400
    );
  }
}

function validateCurrency(currency: string): string {
  const cleaned = currency.trim().toUpperCase();
  if (!/^[A-Z]{2,6}$/.test(cleaned)) {
    throw new SettingsServiceError(
      'Code devise invalide (2 à 6 lettres majuscules, ex. MAD).',
      400
    );
  }
  return cleaned;
}

function validateSessionTtlHours(hours: number): number {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    throw new SettingsServiceError(
      'La durée de session doit être un entier compris entre 1 et 168 heures.',
      400
    );
  }
  return hours;
}

export function getBusinessSettings(): BusinessSettingsDto {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT cabinet_name, legal_notice, logo_url, address, city, phone, email,
              if_number, ice_number, rc_number, currency, timezone,
              default_tva_rate, quotation_prefix, quotation_validity_days,
              default_payment_terms, default_conditions, session_ttl_hours, updated_at
       FROM settings
       WHERE id = 1`
    )
    .get() as any;

  return {
    cabinetName: row?.cabinet_name || 'SMART COMPTA',
    legalNotice: row?.legal_notice ?? null,
    logoUrl: row?.logo_url ?? null,
    address: row?.address ?? null,
    city: row?.city || 'Casablanca',
    phone: row?.phone ?? null,
    email: row?.email ?? null,
    ifNumber: row?.if_number ?? null,
    iceNumber: row?.ice_number ?? null,
    rcNumber: row?.rc_number ?? null,
    currency: row?.currency || 'MAD',
    timezone: row?.timezone || 'Africa/Casablanca',
    defaultTvaRate: Number(row?.default_tva_rate ?? 20),
    quotationPrefix: row?.quotation_prefix || 'DEV',
    quotationValidityDays: Number(row?.quotation_validity_days ?? 30),
    defaultPaymentTerms: row?.default_payment_terms ?? null,
    defaultConditions: row?.default_conditions ?? null,
    sessionTtlHours: Number(row?.session_ttl_hours ?? 12),
    updatedAt: row?.updated_at || new Date().toISOString(),
  };
}

export function updateBusinessSettings(params: {
  cabinetName: string;
  legalNotice?: string | null;
  logoUrl?: string | null;
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  email?: string | null;
  ifNumber?: string | null;
  iceNumber?: string | null;
  rcNumber?: string | null;
  currency?: string;
  timezone?: string;
  defaultTvaRate: number;
  quotationPrefix: string;
  quotationValidityDays: number;
  defaultPaymentTerms?: string | null;
  defaultConditions?: string | null;
  sessionTtlHours?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): BusinessSettingsDto {
  const db = getDb();
  const current = getBusinessSettings();

  const cabinetName = params.cabinetName.trim();
  if (cabinetName.length < 2) {
    throw new SettingsServiceError(
      'La raison sociale du cabinet doit contenir au moins 2 caractères.',
      400
    );
  }

  const prefix = params.quotationPrefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (prefix.length < 2 || prefix.length > 10) {
    throw new SettingsServiceError(
      'Le préfixe des devis doit contenir entre 2 et 10 caractères alphanumériques.',
      400
    );
  }

  if (
    !Number.isFinite(params.defaultTvaRate) ||
    params.defaultTvaRate < 0 ||
    params.defaultTvaRate > 100
  ) {
    throw new SettingsServiceError('Taux de TVA par défaut invalide.', 400);
  }

  if (
    !Number.isFinite(params.quotationValidityDays) ||
    params.quotationValidityDays < 1 ||
    params.quotationValidityDays > 365
  ) {
    throw new SettingsServiceError(
      'La durée de validité par défaut doit être comprise entre 1 et 365 jours.',
      400
    );
  }

  const clean = (val: string | null | undefined): string | null =>
    val && val.trim().length > 0 ? val.trim() : null;

  const cleanedEmail = clean(params.email);
  if (cleanedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanedEmail)) {
    throw new SettingsServiceError('Adresse e-mail du cabinet invalide.', 400);
  }

  const currency =
    params.currency !== undefined
      ? validateCurrency(params.currency)
      : current.currency;
  const timezone =
    params.timezone !== undefined
      ? validateTimezone(params.timezone)
      : current.timezone;
  const sessionTtlHours =
    params.sessionTtlHours !== undefined
      ? validateSessionTtlHours(Number(params.sessionTtlHours))
      : current.sessionTtlHours;

  const safeLogo = validateLogoDataUrl(params.logoUrl);

  db.prepare(
    `UPDATE settings
     SET cabinet_name = ?,
         legal_notice = ?,
         logo_url = ?,
         address = ?,
         city = ?,
         phone = ?,
         email = ?,
         if_number = ?,
         ice_number = ?,
         rc_number = ?,
         currency = ?,
         timezone = ?,
         default_tva_rate = ?,
         quotation_prefix = ?,
         quotation_validity_days = ?,
         default_payment_terms = ?,
         default_conditions = ?,
         session_ttl_hours = ?,
         updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    cabinetName,
    clean(params.legalNotice),
    safeLogo,
    clean(params.address),
    clean(params.city) || 'Casablanca',
    clean(params.phone),
    cleanedEmail,
    clean(params.ifNumber),
    clean(params.iceNumber),
    clean(params.rcNumber),
    currency,
    timezone,
    Math.round(params.defaultTvaRate * 100) / 100,
    prefix,
    Math.floor(params.quotationValidityDays),
    clean(params.defaultPaymentTerms),
    clean(params.defaultConditions),
    sessionTtlHours
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'SETTINGS_UPDATE',
    targetType: 'settings',
    targetId: 1,
    details: {
      cabinetName,
      quotationPrefix: prefix,
      currency,
      timezone,
      defaultTvaRate: Math.round(params.defaultTvaRate * 100) / 100,
      sessionTtlHours,
    },
    ipAddress: params.ipAddress,
  });

  return getBusinessSettings();
}

export function updateSecuritySettings(params: {
  sessionTtlHours: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { sessionTtlHours: number; updatedAt: string } {
  const db = getDb();
  const ttl = validateSessionTtlHours(Number(params.sessionTtlHours));

  db.prepare(
    `UPDATE settings
     SET session_ttl_hours = ?,
         updated_at = datetime('now')
     WHERE id = 1`
  ).run(ttl);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'SETTINGS_SECURITY_UPDATE',
    targetType: 'settings',
    targetId: 1,
    details: { sessionTtlHours: ttl },
    ipAddress: params.ipAddress,
  });

  const updated = getBusinessSettings();
  return {
    sessionTtlHours: updated.sessionTtlHours,
    updatedAt: updated.updatedAt,
  };
}
