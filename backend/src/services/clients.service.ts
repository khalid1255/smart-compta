import { getAsyncDb, getDb } from '../database/connection.ts';
import { isUniqueConstraintError, sqlLowerLike } from '../database/sqlHelpers.ts';
import type { DbQueryable } from '../database/types.ts';
import {
  recordAuditLog,
  recordAuditLogAsync,
  type AuditLogRecord,
} from './audit.service.ts';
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

interface CompanyRow {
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
}

function cleanOptional(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapCompanyRow(row: CompanyRow): AdminCompanyRecord {
  return {
    id: Number(row.id),
    companyName: row.company_name,
    legalForm: row.legal_form,
    ifNumber: row.if_number,
    iceNumber: row.ice_number ?? null,
    rcNumber: row.rc_number ?? null,
    cnssNumber: row.cnss_number ?? null,
    address: row.address ?? null,
    city: row.city ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    mainActivity: row.main_activity ?? null,
    taxRegime: row.tax_regime ?? null,
    accountingNotes: row.accounting_notes ?? null,
    status: row.status,
    isArchived: Number(row.is_archived) === 1,
    archivedAt: row.archived_at ?? null,
    hasAccessCode: Boolean(row.access_code_hash),
    accessCodeUpdatedAt: row.access_code_updated_at ?? null,
    lastLoginAt: row.last_login_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildListCompaniesWhere(params: ListCompaniesParams): {
  whereSql: string;
  sqlParams: Array<string | number>;
} {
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
      `(${sqlLowerLike('company_name')} OR ${sqlLowerLike('if_number')} OR ${sqlLowerLike("COALESCE(ice_number, '')")} OR ${sqlLowerLike("COALESCE(rc_number, '')")})`
    );
    sqlParams.push(pattern, pattern, pattern, pattern);
  }

  const whereSql =
    whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  return { whereSql, sqlParams };
}

export async function listCompaniesAsync(
  params: ListCompaniesParams
): Promise<ListCompaniesResult> {
  const db = await getAsyncDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 10)));
  const offset = (page - 1) * pageSize;

  const { whereSql, sqlParams } = buildListCompaniesWhere(params);

  const totalRow = await db.queryOne<{ total: number }>(
    `SELECT COUNT(*) as total FROM companies ${whereSql}`,
    sqlParams
  );

  const rows = await db.queryAll<CompanyRow>(
    `SELECT id, company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
            address, city, phone, email, main_activity, tax_regime, accounting_notes,
            status, is_archived, archived_at, access_code_hash, access_code_updated_at,
            last_login_at, created_at, updated_at
     FROM companies
     ${whereSql}
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`,
    [...sqlParams, pageSize, offset]
  );

  const countsRow = await db.queryOne<{
    all_active_scope: number | null;
    active: number | null;
    suspended: number | null;
    archived: number | null;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN is_archived = 0 THEN 1 ELSE 0 END), 0) as all_active_scope,
       COALESCE(SUM(CASE WHEN is_archived = 0 AND status = 'ACTIVE' THEN 1 ELSE 0 END), 0) as active,
       COALESCE(SUM(CASE WHEN is_archived = 0 AND status = 'SUSPENDED' THEN 1 ELSE 0 END), 0) as suspended,
       COALESCE(SUM(CASE WHEN is_archived = 1 THEN 1 ELSE 0 END), 0) as archived
     FROM companies`
  );

  const total = Number(totalRow?.total ?? 0);

  return {
    items: rows.map(mapCompanyRow),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    counts: {
      all: Number(countsRow?.all_active_scope ?? 0),
      active: Number(countsRow?.active ?? 0),
      suspended: Number(countsRow?.suspended ?? 0),
      archived: Number(countsRow?.archived ?? 0),
    },
  };
}

export function listCompanies(
  params: ListCompaniesParams
): ListCompaniesResult {
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 10)));
  const offset = (page - 1) * pageSize;

  const { whereSql, sqlParams } = buildListCompaniesWhere(params);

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
    .all(...sqlParams, pageSize, offset) as CompanyRow[];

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

async function assertUniqueIdentifiersAsync(
  executor: DbQueryable,
  params: {
    ifNumber: string;
    iceNumber: string | null;
    excludeId?: number;
  }
): Promise<void> {
  const existingIf = params.excludeId
    ? await executor.queryOne<{ id: number }>(
        'SELECT id FROM companies WHERE if_number = ? AND id != ?',
        [params.ifNumber, params.excludeId]
      )
    : await executor.queryOne<{ id: number }>(
        'SELECT id FROM companies WHERE if_number = ?',
        [params.ifNumber]
      );

  if (existingIf) {
    throw new ClientServiceError(
      'Un dossier entreprise utilise déjà cet Identifiant Fiscal (IF).',
      409
    );
  }

  if (params.iceNumber) {
    const existingIce = params.excludeId
      ? await executor.queryOne<{ id: number }>(
          'SELECT id FROM companies WHERE ice_number = ? AND id != ?',
          [params.iceNumber, params.excludeId]
        )
      : await executor.queryOne<{ id: number }>(
          'SELECT id FROM companies WHERE ice_number = ?',
          [params.iceNumber]
        );

    if (existingIce) {
      throw new ClientServiceError(
        'Un dossier entreprise utilise déjà cet identifiant ICE.',
        409
      );
    }
  }
}

function mapUniqueConstraintToClientError(err: unknown): never {
  const msg = err instanceof Error ? err.message : '';
  if (msg.includes('ice')) {
    throw new ClientServiceError(
      'Un dossier entreprise utilise déjà cet identifiant ICE.',
      409
    );
  }
  throw new ClientServiceError(
    'Un dossier entreprise utilise déjà cet Identifiant Fiscal (IF) ou ICE.',
    409
  );
}

export async function createCompanyAsync(params: {
  input: UpsertCompanyInput;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ company: AdminCompanyRecord; generatedAccessCode: string }> {
  const db = await getAsyncDb();
  const ifNumber = params.input.ifNumber.trim();
  const iceNumber = cleanOptional(params.input.iceNumber);

  const plainAccessCode =
    cleanOptional(params.input.customAccessCode) || generateAccessCode();
  const accessCodeHash = await hashSecret(plainAccessCode);

  const createdRow = await db.transaction(async (tx) => {
    await assertUniqueIdentifiersAsync(tx, { ifNumber, iceNumber });

    let createdId: number | null = null;
    try {
      const insertResult = await tx.execute(
        `INSERT INTO companies (
          company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
          address, city, phone, email, main_activity, tax_regime, accounting_notes,
          status, is_archived, access_code_hash, access_code_updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, CURRENT_TIMESTAMP)
        RETURNING id`,
        [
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
          accessCodeHash,
        ]
      );
      createdId = insertResult.lastInsertId ?? null;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        mapUniqueConstraintToClientError(err);
      }
      throw err;
    }

    if (!createdId) {
      throw new ClientServiceError(
        "Erreur lors de la création du dossier entreprise.",
        500
      );
    }

    const row = await tx.queryOne<CompanyRow>(
      'SELECT * FROM companies WHERE id = ?',
      [createdId]
    );
    if (!row) {
      throw new ClientServiceError('Entreprise créée introuvable.', 500);
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'CLIENT_CREATE',
        targetType: 'company',
        targetId: createdId,
        details: {
          companyName: row.company_name,
          ifNumber: row.if_number,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return row;
  });

  return {
    company: mapCompanyRow(createdRow),
    generatedAccessCode: plainAccessCode,
  };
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
    .get(createdId) as CompanyRow;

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

export async function getCompanyDetailsAsync(
  companyId: number
): Promise<CompanyDetailsResult | null> {
  const db = await getAsyncDb();
  const row = await db.queryOne<CompanyRow>(
    'SELECT * FROM companies WHERE id = ?',
    [companyId]
  );

  if (!row) {
    return null;
  }

  const [
    docsCount,
    legalDocsCount,
    deadlinesCount,
    quotationsCount,
    remindersCount,
    activityHistory,
  ] = await Promise.all([
    db.queryOne<{ total: number }>(
      'SELECT COUNT(*) as total FROM documents WHERE company_id = ?',
      [companyId]
    ),
    db.queryOne<{ total: number }>(
      `SELECT COUNT(*) as total FROM legal_documents
       WHERE company_id = ? AND is_archived = 0 AND is_deleted_on_drive = 0`,
      [companyId]
    ),
    db.queryOne<{ total: number }>(
      'SELECT COUNT(*) as total FROM tax_deadlines WHERE company_id = ?',
      [companyId]
    ),
    db.queryOne<{ total: number }>(
      'SELECT COUNT(*) as total FROM quotations WHERE company_id = ?',
      [companyId]
    ),
    db.queryOne<{ total: number }>(
      'SELECT COUNT(*) as total FROM reminders WHERE company_id = ?',
      [companyId]
    ),
    db.queryAll<AuditLogRecord>(
      `SELECT id, actor_role, actor_id, actor_label, action, target_type, target_id, details_json, ip_address, created_at
       FROM audit_logs
       WHERE (target_type = 'company' AND target_id = ?)
          OR (actor_role = 'CLIENT' AND actor_id = ?)
       ORDER BY id DESC
       LIMIT 30`,
      [companyId, companyId]
    ),
  ]);

  return {
    company: mapCompanyRow(row),
    stats: {
      documentsCount: Number(docsCount?.total ?? 0),
      legalDocumentsCount: Number(legalDocsCount?.total ?? 0),
      deadlinesCount: Number(deadlinesCount?.total ?? 0),
      quotationsCount: Number(quotationsCount?.total ?? 0),
      remindersCount: Number(remindersCount?.total ?? 0),
    },
    activityHistory,
  };
}

export function getCompanyDetails(
  companyId: number
): CompanyDetailsResult | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(companyId) as CompanyRow | undefined;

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

export async function updateCompanyAsync(params: {
  companyId: number;
  input: UpsertCompanyInput;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<AdminCompanyRecord> {
  const db = await getAsyncDb();

  const updatedRow = await db.transaction(async (tx) => {
    const existing = await tx.queryOne<CompanyRow>(
      'SELECT * FROM companies WHERE id = ?',
      [params.companyId]
    );

    if (!existing) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    const ifNumber = params.input.ifNumber.trim();
    const iceNumber = cleanOptional(params.input.iceNumber);

    await assertUniqueIdentifiersAsync(tx, {
      ifNumber,
      iceNumber,
      excludeId: params.companyId,
    });

    const nextStatus = params.input.status || existing.status;

    try {
      await tx.execute(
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
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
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
          params.companyId,
        ]
      );
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        mapUniqueConstraintToClientError(err);
      }
      throw err;
    }

    if (nextStatus === 'SUSPENDED') {
      await tx.execute('DELETE FROM sessions WHERE company_id = ?', [
        params.companyId,
      ]);
    }

    const row = await tx.queryOne<CompanyRow>(
      'SELECT * FROM companies WHERE id = ?',
      [params.companyId]
    );
    if (!row) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'CLIENT_UPDATE',
        targetType: 'company',
        targetId: params.companyId,
        details: {
          companyName: row.company_name,
          ifNumber: row.if_number,
          status: row.status,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return row;
  });

  return mapCompanyRow(updatedRow);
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
    .get(params.companyId) as CompanyRow | undefined;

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
    .get(params.companyId) as CompanyRow;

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

export async function setCompanyStatusAsync(params: {
  companyId: number;
  status: 'ACTIVE' | 'SUSPENDED';
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<AdminCompanyRecord> {
  const db = await getAsyncDb();

  const updatedRow = await db.transaction(async (tx) => {
    const existing = await tx.queryOne<CompanyRow>(
      'SELECT * FROM companies WHERE id = ?',
      [params.companyId]
    );

    if (!existing) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    if (params.status === 'ACTIVE') {
      await tx.execute(
        `UPDATE companies
         SET status = 'ACTIVE',
             is_archived = 0,
             archived_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [params.companyId]
      );
    } else {
      await tx.execute(
        `UPDATE companies
         SET status = 'SUSPENDED',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [params.companyId]
      );
      await tx.execute('DELETE FROM sessions WHERE company_id = ?', [
        params.companyId,
      ]);
    }

    const row = await tx.queryOne<CompanyRow>(
      'SELECT * FROM companies WHERE id = ?',
      [params.companyId]
    );
    if (!row) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action:
          params.status === 'ACTIVE' ? 'CLIENT_ACTIVATE' : 'CLIENT_SUSPEND',
        targetType: 'company',
        targetId: params.companyId,
        details: {
          companyName: row.company_name,
          ifNumber: row.if_number,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return row;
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
    .get(params.companyId) as CompanyRow | undefined;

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
    .get(params.companyId) as CompanyRow;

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

export async function resetCompanyAccessCodeAsync(params: {
  companyId: number;
  customAccessCode?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{
  generatedAccessCode: string;
  accessCodeUpdatedAt: string;
}> {
  const db = await getAsyncDb();
  const existing = await db.queryOne<{
    id: number;
    company_name: string;
    if_number: string;
  }>('SELECT id, company_name, if_number FROM companies WHERE id = ?', [
    params.companyId,
  ]);

  if (!existing) {
    throw new ClientServiceError('Entreprise introuvable.', 404);
  }

  const plainAccessCode =
    cleanOptional(params.customAccessCode) || generateAccessCode();
  const accessCodeHash = await hashSecret(plainAccessCode);

  const accessCodeUpdatedAt = await db.transaction(async (tx) => {
    const check = await tx.queryOne<{ id: number }>(
      'SELECT id FROM companies WHERE id = ?',
      [params.companyId]
    );
    if (!check) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    await tx.execute(
      `UPDATE companies
       SET access_code_hash = ?,
           access_code_updated_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [accessCodeHash, params.companyId]
    );

    // Revoke active sessions so old access credentials cannot persist
    await tx.execute('DELETE FROM sessions WHERE company_id = ?', [
      params.companyId,
    ]);

    const updated = await tx.queryOne<{ access_code_updated_at: string }>(
      'SELECT access_code_updated_at FROM companies WHERE id = ?',
      [params.companyId]
    );

    await recordAuditLogAsync(
      {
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
      },
      tx
    );

    return updated?.access_code_updated_at ?? new Date().toISOString();
  });

  return {
    generatedAccessCode: plainAccessCode,
    accessCodeUpdatedAt,
  };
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

export async function archiveCompanyAsync(params: {
  companyId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<AdminCompanyRecord> {
  const db = await getAsyncDb();

  const updatedRow = await db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_name: string;
      if_number: string;
    }>('SELECT id, company_name, if_number FROM companies WHERE id = ?', [
      params.companyId,
    ]);

    if (!existing) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    await tx.execute(
      `UPDATE companies
       SET is_archived = 1,
           archived_at = CURRENT_TIMESTAMP,
           status = 'SUSPENDED',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [params.companyId]
    );
    await tx.execute('DELETE FROM sessions WHERE company_id = ?', [
      params.companyId,
    ]);

    const row = await tx.queryOne<CompanyRow>(
      'SELECT * FROM companies WHERE id = ?',
      [params.companyId]
    );
    if (!row) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    await recordAuditLogAsync(
      {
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
      },
      tx
    );

    return row;
  });

  return mapCompanyRow(updatedRow);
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
    .get(params.companyId) as CompanyRow;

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

export async function deleteCompanySafelyAsync(params: {
  companyId: number;
  confirmIfNumber: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();

  await db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_name: string;
      if_number: string;
    }>('SELECT id, company_name, if_number FROM companies WHERE id = ?', [
      params.companyId,
    ]);

    if (!existing) {
      throw new ClientServiceError('Entreprise introuvable.', 404);
    }

    if (params.confirmIfNumber.trim() !== existing.if_number) {
      throw new ClientServiceError(
        "Confirmation invalide : veuillez saisir exactement l'Identifiant Fiscal (IF) de l'entreprise.",
        400
      );
    }

    const [docs, quotes, deadlines] = await Promise.all([
      tx.queryOne<{ total: number }>(
        'SELECT COUNT(*) as total FROM documents WHERE company_id = ?',
        [params.companyId]
      ),
      tx.queryOne<{ total: number }>(
        'SELECT COUNT(*) as total FROM quotations WHERE company_id = ?',
        [params.companyId]
      ),
      tx.queryOne<{ total: number }>(
        'SELECT COUNT(*) as total FROM tax_deadlines WHERE company_id = ?',
        [params.companyId]
      ),
    ]);

    if (
      Number(docs?.total ?? 0) > 0 ||
      Number(quotes?.total ?? 0) > 0 ||
      Number(deadlines?.total ?? 0) > 0
    ) {
      throw new ClientServiceError(
        'Suppression définitive impossible : cette entreprise possède des documents, devis ou échéances liés. Utilisez l’archivage ou la suspension.',
        409
      );
    }

    await tx.execute('DELETE FROM sessions WHERE company_id = ?', [
      params.companyId,
    ]);
    try {
      await tx.execute('DELETE FROM companies WHERE id = ?', [params.companyId]);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const msg = err instanceof Error ? err.message : '';
      if (
        code === '23503' ||
        code === 'SQLITE_CONSTRAINT_FOREIGNKEY' ||
        msg.includes('FOREIGN KEY constraint failed')
      ) {
        throw new ClientServiceError(
          'Suppression définitive impossible : cette entreprise possède des factures, paiements ou dossiers liés. Utilisez l’archivage ou la suspension.',
          409
        );
      }
      throw err;
    }

    await recordAuditLogAsync(
      {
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
      },
      tx
    );
  });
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
