import { getDb } from '../database/connection.ts';
import { recordAuditLog, type AuditLogRecord } from './audit.service.ts';
import { generateAccessCode, hashSecret } from './auth.service.ts';

export class ClientServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ClientServiceError';
    this.statusCode = statusCode;
  }
}

export interface AdminCompanyRecord {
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
  accountingNotes: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  isArchived: boolean;
  archivedAt: string | null;
  hasAccessCode: boolean;
  accessCodeUpdatedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListCompaniesParams {
  search?: string;
  status?: 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  legalForm?: string;
  page?: number;
  pageSize?: number;
}

export interface ListCompaniesResult {
  items: AdminCompanyRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: {
    all: number;
    active: number;
    suspended: number;
    archived: number;
  };
}

export interface UpsertCompanyInput {
  companyName: string;
  legalForm: string;
  ifNumber: string;
  iceNumber?: string | null;
  rcNumber?: string | null;
  cnssNumber?: string | null;
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  email?: string | null;
  mainActivity?: string | null;
  taxRegime?: string | null;
  accountingNotes?: string | null;
  status?: 'ACTIVE' | 'SUSPENDED';
  customAccessCode?: string | null;
}

export interface CompanyDetailsResult {
  company: AdminCompanyRecord;
  stats: {
    documentsCount: number;
    legalDocumentsCount: number;
    deadlinesCount: number;
    quotationsCount: number;
    remindersCount: number;
  };
  activityHistory: AuditLogRecord[];
}

function cleanOptional(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapCompanyRow(row: {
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
  accounting_notes: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  is_archived: number;
  archived_at: string | null;
  access_code_hash: string | null;
  access_code_updated_at: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}): AdminCompanyRecord {
  return {
    id: row.id,
    companyName: row.company_name,
    legalForm: row.legal_form,
    ifNumber: row.if_number,
    iceNumber: row.ice_number,
    rcNumber: row.rc_number,
    cnssNumber: row.cnss_number,
    address: row.address,
    city: row.city,
    phone: row.phone,
    email: row.email,
    mainActivity: row.main_activity,
    taxRegime: row.tax_regime,
    accountingNotes: row.accounting_notes,
    status: row.status,
    isArchived: row.is_archived === 1,
    archivedAt: row.archived_at,
    hasAccessCode: Boolean(row.access_code_hash),
    accessCodeUpdatedAt: row.access_code_updated_at,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listCompanies(
  params: ListCompaniesParams
): ListCompaniesResult {
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 10)));
  const offset = (page - 1) * pageSize;

  const whereClauses: string[] = [];
  const sqlParams: Array<string | number> = [];

  const statusFilter = params.status || 'ALL';
  if (statusFilter === 'ARCHIVED') {
    whereClauses.push('is_archived = 1');
  } else if (statusFilter === 'ACTIVE') {
    whereClauses.push(`is_archived = 0 AND status = 'ACTIVE'`);
  } else if (statusFilter === 'SUSPENDED') {
    whereClauses.push(`is_archived = 0 AND status = 'SUSPENDED'`);
  } else {
    whereClauses.push('is_archived = 0');
  }

  if (params.legalForm && params.legalForm !== 'ALL') {
    whereClauses.push('legal_form = ?');
    sqlParams.push(params.legalForm);
  }

  const search = params.search?.trim();
  if (search && search.length > 0) {
    const pattern = `%${search}%`;
    whereClauses.push(
      `(company_name LIKE ? OR if_number LIKE ? OR COALESCE(ice_number, '') LIKE ? OR COALESCE(rc_number, '') LIKE ?)`
    );
    sqlParams.push(pattern, pattern, pattern, pattern);
  }

  const whereSql =
    whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const totalRow = db
    .prepare(`SELECT COUNT(*) as total FROM companies ${whereSql}`)
    .get(...sqlParams) as { total: number };

  const rows = db
    .prepare(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
              address, city, phone, email, main_activity, tax_regime, accounting_notes,
              status, is_archived, archived_at, access_code_hash, access_code_updated_at,
              last_login_at, created_at, updated_at
       FROM companies
       ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, pageSize, offset) as Array<any>;

  const countsRow = db
    .prepare(
      `SELECT
         SUM(CASE WHEN is_archived = 0 THEN 1 ELSE 0 END) as all_active_scope,
         SUM(CASE WHEN is_archived = 0 AND status = 'ACTIVE' THEN 1 ELSE 0 END) as active,
         SUM(CASE WHEN is_archived = 0 AND status = 'SUSPENDED' THEN 1 ELSE 0 END) as suspended,
         SUM(CASE WHEN is_archived = 1 THEN 1 ELSE 0 END) as archived
       FROM companies`
    )
    .get() as {
    all_active_scope: number | null;
    active: number | null;
    suspended: number | null;
    archived: number | null;
  };

  const total = totalRow.total ?? 0;

  return {
    items: rows.map(mapCompanyRow),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    counts: {
      all: countsRow.all_active_scope ?? 0,
      active: countsRow.active ?? 0,
      suspended: countsRow.suspended ?? 0,
      archived: countsRow.archived ?? 0,
    },
  };
}

function assertUniqueIdentifiers(params: {
  ifNumber: string;
  iceNumber: string | null;
  excludeId?: number;
}): void {
  const db = getDb();

  const existingIf = params.excludeId
    ? (db
        .prepare('SELECT id FROM companies WHERE if_number = ? AND id != ?')
        .get(params.ifNumber, params.excludeId) as { id: number } | undefined)
    : (db
        .prepare('SELECT id FROM companies WHERE if_number = ?')
        .get(params.ifNumber) as { id: number } | undefined);

  if (existingIf) {
    throw new ClientServiceError(
      'Un dossier entreprise utilise déjà cet Identifiant Fiscal (IF).',
      409
    );
  }

  if (params.iceNumber) {
    const existingIce = params.excludeId
      ? (db
          .prepare('SELECT id FROM companies WHERE ice_number = ? AND id != ?')
          .get(params.iceNumber, params.excludeId) as
          | { id: number }
          | undefined)
      : (db
          .prepare('SELECT id FROM companies WHERE ice_number = ?')
          .get(params.iceNumber) as { id: number } | undefined);

    if (existingIce) {
      throw new ClientServiceError(
        'Un dossier entreprise utilise déjà cet identifiant ICE.',
        409
      );
    }
  }
}

export async function createCompany(params: {
  input: UpsertCompanyInput;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ company: AdminCompanyRecord; generatedAccessCode: string }> {
  const db = getDb();
  const ifNumber = params.input.ifNumber.trim();
  const iceNumber = cleanOptional(params.input.iceNumber);

  assertUniqueIdentifiers({ ifNumber, iceNumber });

  const plainAccessCode =
    cleanOptional(params.input.customAccessCode) || generateAccessCode();
  const accessCodeHash = await hashSecret(plainAccessCode);

  const insertResult = db
    .prepare(
      `INSERT INTO companies (
        company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
        address, city, phone, email, main_activity, tax_regime, accounting_notes,
        status, is_archived, access_code_hash, access_code_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, datetime('now'))`
    )
    .run(
      params.input.companyName.trim(),
      params.input.legalForm.trim(),
      ifNumber,
      iceNumber,
      cleanOptional(params.input.rcNumber),
      cleanOptional(params.input.cnssNumber),
      cleanOptional(params.input.address),
      cleanOptional(params.input.city),
      cleanOptional(params.input.phone),
      cleanOptional(params.input.email),
      cleanOptional(params.input.mainActivity),
      cleanOptional(params.input.taxRegime) ||
        'Régime du Résultat Net Réel (RNR)',
      cleanOptional(params.input.accountingNotes),
      params.input.status || 'ACTIVE',
      accessCodeHash
    );

  const createdId = Number(insertResult.lastInsertRowid);
  const createdRow = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(createdId) as any;

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CLIENT_CREATE',
    targetType: 'company',
    targetId: createdId,
    details: {
      companyName: createdRow.company_name,
      ifNumber: createdRow.if_number,
    },
    ipAddress: params.ipAddress,
  });

  return {
    company: mapCompanyRow(createdRow),
    generatedAccessCode: plainAccessCode,
  };
}

export function getCompanyDetails(
  companyId: number
): CompanyDetailsResult | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(companyId) as any;

  if (!row) {
    return null;
  }

  const docsCount = db
    .prepare('SELECT COUNT(*) as total FROM documents WHERE company_id = ?')
    .get(companyId) as { total: number };
  const legalDocsCount = db
    .prepare(
      `SELECT COUNT(*) as total FROM legal_documents
       WHERE company_id = ? AND is_archived = 0 AND is_deleted_on_drive = 0`
    )
    .get(companyId) as { total: number };
  const deadlinesCount = db
    .prepare('SELECT COUNT(*) as total FROM tax_deadlines WHERE company_id = ?')
    .get(companyId) as { total: number };
  const quotationsCount = db
    .prepare('SELECT COUNT(*) as total FROM quotations WHERE company_id = ?')
    .get(companyId) as { total: number };
  const remindersCount = db
    .prepare('SELECT COUNT(*) as total FROM reminders WHERE company_id = ?')
    .get(companyId) as { total: number };

  const activityHistory = db
    .prepare(
      `SELECT id, actor_role, actor_id, actor_label, action, target_type, target_id, details_json, ip_address, created_at
       FROM audit_logs
       WHERE (target_type = 'company' AND target_id = ?)
          OR (actor_role = 'CLIENT' AND actor_id = ?)
       ORDER BY id DESC
       LIMIT 30`
    )
    .all(companyId, companyId) as AuditLogRecord[];

  return {
    company: mapCompanyRow(row),
    stats: {
      documentsCount: docsCount.total ?? 0,
      legalDocumentsCount: legalDocsCount.total ?? 0,
      deadlinesCount: deadlinesCount.total ?? 0,
      quotationsCount: quotationsCount.total ?? 0,
      remindersCount: remindersCount.total ?? 0,
    },
    activityHistory,
  };
}

export function updateCompany(params: {
  companyId: number;
  input: UpsertCompanyInput;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): AdminCompanyRecord {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(params.companyId) as any;

  if (!existing) {
    throw new ClientServiceError('Entreprise introuvable.', 404);
  }

  const ifNumber = params.input.ifNumber.trim();
  const iceNumber = cleanOptional(params.input.iceNumber);

  assertUniqueIdentifiers({
    ifNumber,
    iceNumber,
    excludeId: params.companyId,
  });

  const nextStatus = params.input.status || existing.status;

  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET company_name = ?,
           legal_form = ?,
           if_number = ?,
           ice_number = ?,
           rc_number = ?,
           cnss_number = ?,
           address = ?,
           city = ?,
           phone = ?,
           email = ?,
           main_activity = ?,
           tax_regime = ?,
           accounting_notes = ?,
           status = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.input.companyName.trim(),
      params.input.legalForm.trim(),
      ifNumber,
      iceNumber,
      cleanOptional(params.input.rcNumber),
      cleanOptional(params.input.cnssNumber),
      cleanOptional(params.input.address),
      cleanOptional(params.input.city),
      cleanOptional(params.input.phone),
      cleanOptional(params.input.email),
      cleanOptional(params.input.mainActivity),
      cleanOptional(params.input.taxRegime) || existing.tax_regime,
      cleanOptional(params.input.accountingNotes),
      nextStatus,
      params.companyId
    );

    if (nextStatus === 'SUSPENDED') {
      db.prepare('DELETE FROM sessions WHERE company_id = ?').run(
        params.companyId
      );
    }
  })();

  const updatedRow = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(params.companyId) as any;

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CLIENT_UPDATE',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      companyName: updatedRow.company_name,
      ifNumber: updatedRow.if_number,
      status: updatedRow.status,
    },
    ipAddress: params.ipAddress,
  });

  return mapCompanyRow(updatedRow);
}

export function setCompanyStatus(params: {
  companyId: number;
  status: 'ACTIVE' | 'SUSPENDED';
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): AdminCompanyRecord {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(params.companyId) as any;

  if (!existing) {
    throw new ClientServiceError('Entreprise introuvable.', 404);
  }

  db.transaction(() => {
    if (params.status === 'ACTIVE') {
      db.prepare(
        `UPDATE companies
         SET status = 'ACTIVE',
             is_archived = 0,
             archived_at = NULL,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(params.companyId);
    } else {
      db.prepare(
        `UPDATE companies
         SET status = 'SUSPENDED',
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(params.companyId);
      db.prepare('DELETE FROM sessions WHERE company_id = ?').run(
        params.companyId
      );
    }
  })();

  const updatedRow = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(params.companyId) as any;

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action:
      params.status === 'ACTIVE' ? 'CLIENT_ACTIVATE' : 'CLIENT_SUSPEND',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      companyName: updatedRow.company_name,
      ifNumber: updatedRow.if_number,
    },
    ipAddress: params.ipAddress,
  });

  return mapCompanyRow(updatedRow);
}

export async function resetCompanyAccessCode(params: {
  companyId: number;
  customAccessCode?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{
  generatedAccessCode: string;
  accessCodeUpdatedAt: string;
}> {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_name, if_number FROM companies WHERE id = ?')
    .get(params.companyId) as
    | { id: number; company_name: string; if_number: string }
    | undefined;

  if (!existing) {
    throw new ClientServiceError('Entreprise introuvable.', 404);
  }

  const plainAccessCode =
    cleanOptional(params.customAccessCode) || generateAccessCode();
  const accessCodeHash = await hashSecret(plainAccessCode);

  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET access_code_hash = ?,
           access_code_updated_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(accessCodeHash, params.companyId);

    // Revoke active sessions so old access credentials cannot persist
    db.prepare('DELETE FROM sessions WHERE company_id = ?').run(
      params.companyId
    );
  })();

  const updated = db
    .prepare('SELECT access_code_updated_at FROM companies WHERE id = ?')
    .get(params.companyId) as { access_code_updated_at: string };

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CLIENT_ACCESS_CODE_RESET',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      companyName: existing.company_name,
      ifNumber: existing.if_number,
    },
    ipAddress: params.ipAddress,
  });

  return {
    generatedAccessCode: plainAccessCode,
    accessCodeUpdatedAt: updated.access_code_updated_at,
  };
}

export function archiveCompany(params: {
  companyId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): AdminCompanyRecord {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_name, if_number FROM companies WHERE id = ?')
    .get(params.companyId) as
    | { id: number; company_name: string; if_number: string }
    | undefined;

  if (!existing) {
    throw new ClientServiceError('Entreprise introuvable.', 404);
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET is_archived = 1,
           archived_at = datetime('now'),
           status = 'SUSPENDED',
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(params.companyId);
    db.prepare('DELETE FROM sessions WHERE company_id = ?').run(
      params.companyId
    );
  })();

  const updatedRow = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(params.companyId) as any;

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CLIENT_ARCHIVE',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      companyName: existing.company_name,
      ifNumber: existing.if_number,
    },
    ipAddress: params.ipAddress,
  });

  return mapCompanyRow(updatedRow);
}

export function deleteCompanySafely(params: {
  companyId: number;
  confirmIfNumber: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_name, if_number FROM companies WHERE id = ?')
    .get(params.companyId) as
    | { id: number; company_name: string; if_number: string }
    | undefined;

  if (!existing) {
    throw new ClientServiceError('Entreprise introuvable.', 404);
  }

  if (params.confirmIfNumber.trim() !== existing.if_number) {
    throw new ClientServiceError(
      "Confirmation invalide : veuillez saisir exactement l'Identifiant Fiscal (IF) de l'entreprise.",
      400
    );
  }

  const docs = db
    .prepare('SELECT COUNT(*) as total FROM documents WHERE company_id = ?')
    .get(params.companyId) as { total: number };
  const quotes = db
    .prepare('SELECT COUNT(*) as total FROM quotations WHERE company_id = ?')
    .get(params.companyId) as { total: number };
  const deadlines = db
    .prepare('SELECT COUNT(*) as total FROM tax_deadlines WHERE company_id = ?')
    .get(params.companyId) as { total: number };

  if (docs.total > 0 || quotes.total > 0 || deadlines.total > 0) {
    throw new ClientServiceError(
      'Suppression définitive impossible : cette entreprise possède des documents, devis ou échéances liés. Utilisez l’archivage ou la suspension.',
      409
    );
  }

  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE company_id = ?').run(
      params.companyId
    );
    db.prepare('DELETE FROM companies WHERE id = ?').run(params.companyId);
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CLIENT_DELETE',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      companyName: existing.company_name,
      ifNumber: existing.if_number,
    },
    ipAddress: params.ipAddress,
  });
}
