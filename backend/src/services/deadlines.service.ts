import { getAsyncDb, getDb } from '../database/connection.ts';
import { sqlLowerLike } from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';

export class DeadlineServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DeadlineServiceError';
    this.statusCode = statusCode;
  }
}

export type TaxDeadlineStatus =
  | 'À venir'
  | 'À traiter'
  | 'En cours'
  | 'Déclarée'
  | 'Payée'
  | 'En retard'
  | 'Annulée';

export const PRIMARY_TAX_CATEGORIES = [
  'TVA',
  'IS',
  'IR',
  'RAS / Retenue à la source',
  'CNSS',
  'Paie et déclarations sociales',
  'Déclarations fiscales diverses',
  'Obligations juridiques et administratives',
  'Autres obligations personnalisées',
] as const;

export const TAX_DEADLINE_CATEGORIES = [
  ...PRIMARY_TAX_CATEGORIES,
  'Déclarations fiscales',
  'Autres obligations',
] as const;

export const TAX_DEADLINE_STATUSES: readonly TaxDeadlineStatus[] = [
  'À venir',
  'À traiter',
  'En cours',
  'Déclarée',
  'Payée',
  'En retard',
  'Annulée',
];

const COMPLETED_OR_CLOSED_STATUSES = new Set<string>([
  'Déclarée',
  'Payée',
  'Annulée',
]);

const OVERDUE_ELIGIBLE_STATUSES = new Set<string>([
  'À venir',
  'À traiter',
  'En cours',
]);

export interface TargetCompanyRef {
  id: number;
  companyName: string;
  ifNumber: string;
}

export interface LinkedDocumentSummary {
  id: number;
  title: string;
  category: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
}

export interface TaxDeadlineDto {
  id: number;
  companyId: number | null;
  companyName: string | null;
  companyIf: string | null;
  isGlobal: boolean;
  targetCompanyIds: number[];
  targetCompanies: TargetCompanyRef[];
  title: string;
  taxCategory: string;
  description: string | null;
  dueDate: string;
  periodLabel: string | null;
  responsiblePerson: string | null;
  internalNotes?: string | null;
  declaredAt: string | null;
  paidAt: string | null;
  declarationReference: string | null;
  paymentReference: string | null;
  templateId: number | null;
  recurrenceKey: string | null;
  status: TaxDeadlineStatus;
  sourceType: 'OFFICIAL' | 'CUSTOM';
  createdAt: string;
  updatedAt: string;
  linkedDocuments?: LinkedDocumentSummary[];
}

export interface ListDeadlinesParams {
  companyId?: number;
  scope?: 'ALL' | 'GLOBAL' | 'COMPANY';
  category?: string;
  status?: string;
  month?: string; // YYYY-MM
  year?: string; // YYYY
  dateFrom?: string; // YYYY-MM-DD
  dateTo?: string; // YYYY-MM-DD
  search?: string;
  referenceDate?: string;
}

export interface CompanyTrackingItem {
  companyId: number;
  companyName: string;
  ifNumber: string;
  legalForm: string;
  taxRegime: string | null;
  status: string;
  totalCount: number;
  upcomingCount: number;
  toProcessCount: number;
  inProgressCount: number;
  declaredCount: number;
  paidCount: number;
  overdueCount: number;
  pendingCount: number;
  complianceRate: number;
  nextDueDate: string | null;
}

export function getCasablancaToday(dateInput?: Date | string): string {
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
    return dateInput;
  }
  const dateObj = dateInput instanceof Date ? dateInput : new Date();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dateObj);
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((fromUtc - toUtc) / (24 * 60 * 60 * 1000));
}

/**
 * Automatically identifies overdue deadlines without touching completed/cancelled ones ('Déclarée', 'Payée', 'Annulée').
 */
export function syncOverdueDeadlines(referenceDate?: string): number {
  const db = getDb();
  const today = getCasablancaToday(referenceDate);
  const result = db
    .prepare(
      `UPDATE tax_deadlines
       SET status = 'En retard',
           updated_at = datetime('now')
       WHERE status IN ('À venir', 'À traiter', 'En cours')
         AND due_date < ?`
    )
    .run(today);
  return result.changes;
}

export async function syncOverdueDeadlinesAsync(
  referenceDate?: string,
  queryable?: DbQueryable
): Promise<number> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const today = getCasablancaToday(referenceDate);
  const res = await executor.execute(
    `UPDATE tax_deadlines
     SET status = 'En retard',
         updated_at = CURRENT_TIMESTAMP
     WHERE status IN ('À venir', 'À traiter', 'En cours')
       AND due_date < ?`,
    [today]
  );
  return res.rowCount;
}

interface RawDeadlineRow {
  id: number;
  company_id: number | null;
  company_name: string | null;
  if_number: string | null;
  is_global: number;
  title: string;
  tax_category: string;
  description: string | null;
  due_date: string;
  period_label: string | null;
  responsible_person: string | null;
  internal_notes: string | null;
  declared_at: string | null;
  paid_at: string | null;
  declaration_reference: string | null;
  payment_reference: string | null;
  template_id: number | null;
  recurrence_key: string | null;
  status: TaxDeadlineStatus;
  source_type: 'OFFICIAL' | 'CUSTOM';
  created_at: string;
  updated_at: string;
}

function loadTargetCompaniesMap(
  deadlineIds: number[]
): Map<number, TargetCompanyRef[]> {
  const map = new Map<number, TargetCompanyRef[]>();
  if (deadlineIds.length === 0) return map;

  const db = getDb();
  const placeholders = deadlineIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT tdc.deadline_id, c.id, c.company_name, c.if_number
       FROM tax_deadline_companies tdc
       INNER JOIN companies c ON c.id = tdc.company_id
       WHERE tdc.deadline_id IN (${placeholders})
       ORDER BY c.company_name ASC`
    )
    .all(...deadlineIds) as Array<{
    deadline_id: number;
    id: number;
    company_name: string;
    if_number: string;
  }>;

  for (const r of rows) {
    const list = map.get(r.deadline_id) || [];
    list.push({
      id: r.id,
      companyName: r.company_name,
      ifNumber: r.if_number,
    });
    map.set(r.deadline_id, list);
  }
  return map;
}

async function loadTargetCompaniesMapAsync(
  deadlineIds: number[],
  queryable?: DbQueryable
): Promise<Map<number, TargetCompanyRef[]>> {
  const map = new Map<number, TargetCompanyRef[]>();
  if (deadlineIds.length === 0) return map;

  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const placeholders = deadlineIds.map(() => '?').join(', ');
  const rows = await executor.queryAll<{
    deadline_id: number;
    id: number;
    company_name: string;
    if_number: string;
  }>(
    `SELECT tdc.deadline_id, c.id, c.company_name, c.if_number
     FROM tax_deadline_companies tdc
     INNER JOIN companies c ON c.id = tdc.company_id
     WHERE tdc.deadline_id IN (${placeholders})
     ORDER BY c.company_name ASC`,
    deadlineIds
  );

  for (const r of rows) {
    const dlId = Number(r.deadline_id);
    const list = map.get(dlId) || [];
    list.push({
      id: Number(r.id),
      companyName: r.company_name,
      ifNumber: r.if_number,
    });
    map.set(dlId, list);
  }
  return map;
}

function mapDeadlineRow(
  row: RawDeadlineRow,
  targetCompanies: TargetCompanyRef[] = [],
  includeInternalNotes = true
): TaxDeadlineDto {
  const dto: TaxDeadlineDto = {
    id: Number(row.id),
    companyId:
      row.company_id !== null && row.company_id !== undefined
        ? Number(row.company_id)
        : null,
    companyName: row.company_name,
    companyIf: row.if_number,
    isGlobal: Number(row.is_global) === 1,
    targetCompanyIds: targetCompanies.map((c) => c.id),
    targetCompanies,
    title: row.title,
    taxCategory: row.tax_category,
    description: row.description,
    dueDate: row.due_date,
    periodLabel: row.period_label ?? null,
    responsiblePerson: row.responsible_person ?? null,
    declaredAt: row.declared_at ?? null,
    paidAt: row.paid_at ?? null,
    declarationReference: row.declaration_reference ?? null,
    paymentReference: row.payment_reference ?? null,
    templateId:
      row.template_id !== null && row.template_id !== undefined
        ? Number(row.template_id)
        : null,
    recurrenceKey: row.recurrence_key ?? null,
    status: row.status,
    sourceType: row.source_type,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (includeInternalNotes) {
    dto.internalNotes = row.internal_notes ?? null;
  }

  return dto;
}

const ADMIN_SELECT_COLUMNS = `
  td.id, td.company_id, c.company_name, c.if_number, td.is_global,
  td.title, td.tax_category, td.description, td.due_date,
  td.period_label, td.responsible_person, td.internal_notes,
  td.declared_at, td.paid_at, td.declaration_reference, td.payment_reference,
  td.template_id, td.recurrence_key,
  td.status, td.source_type, td.created_at, td.updated_at
`;

export function listAdminDeadlines(
  params: ListDeadlinesParams
): TaxDeadlineDto[] {
  syncOverdueDeadlines(params.referenceDate);
  const db = getDb();

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.scope === 'GLOBAL') {
    where.push('td.is_global = 1');
  } else if (params.scope === 'COMPANY') {
    where.push('td.is_global = 0');
  }

  if (params.companyId && params.companyId > 0) {
    where.push(
      `(td.company_id = ? OR td.is_global = 1 OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = td.id AND tdc.company_id = ?))`
    );
    sqlParams.push(params.companyId, params.companyId);
  }

  if (params.category && params.category !== 'ALL') {
    where.push('td.tax_category = ?');
    sqlParams.push(params.category);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('td.status = ?');
    sqlParams.push(params.status);
  }

  if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
    where.push(`substr(td.due_date, 1, 7) = ?`);
    sqlParams.push(params.month);
  }

  if (params.year && /^\d{4}$/.test(params.year)) {
    where.push(`substr(td.due_date, 1, 4) = ?`);
    sqlParams.push(params.year);
  }

  if (params.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.dateFrom)) {
    where.push('td.due_date >= ?');
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(params.dateTo)) {
    where.push('td.due_date <= ?');
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(td.title LIKE ? OR COALESCE(td.description, '') LIKE ? OR td.tax_category LIKE ? OR COALESCE(td.period_label, '') LIKE ? OR COALESCE(c.company_name, '') LIKE ? OR COALESCE(c.if_number, '') LIKE ? OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc2 INNER JOIN companies c2 ON c2.id = tdc2.company_id WHERE tdc2.deadline_id = td.id AND (c2.company_name LIKE ? OR c2.if_number LIKE ?)))`
    );
    sqlParams.push(
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT ${ADMIN_SELECT_COLUMNS}
       FROM tax_deadlines td
       LEFT JOIN companies c ON c.id = td.company_id
       ${whereSql}
       ORDER BY td.due_date ASC, td.id DESC`
    )
    .all(...sqlParams) as RawDeadlineRow[];

  const targetsMap = loadTargetCompaniesMap(rows.map((r) => r.id));
  return rows.map((r) => mapDeadlineRow(r, targetsMap.get(r.id) || [], true));
}

export async function listAdminDeadlinesAsync(
  params: ListDeadlinesParams,
  queryable?: DbQueryable
): Promise<TaxDeadlineDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await syncOverdueDeadlinesAsync(params.referenceDate, executor);

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.scope === 'GLOBAL') {
    where.push('td.is_global = 1');
  } else if (params.scope === 'COMPANY') {
    where.push('td.is_global = 0');
  }

  if (params.companyId && params.companyId > 0) {
    where.push(
      `(td.company_id = ? OR td.is_global = 1 OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = td.id AND tdc.company_id = ?))`
    );
    sqlParams.push(params.companyId, params.companyId);
  }

  if (params.category && params.category !== 'ALL') {
    where.push('td.tax_category = ?');
    sqlParams.push(params.category);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('td.status = ?');
    sqlParams.push(params.status);
  }

  if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
    where.push(`substr(td.due_date, 1, 7) = ?`);
    sqlParams.push(params.month);
  }

  if (params.year && /^\d{4}$/.test(params.year)) {
    where.push(`substr(td.due_date, 1, 4) = ?`);
    sqlParams.push(params.year);
  }

  if (params.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.dateFrom)) {
    where.push('td.due_date >= ?');
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(params.dateTo)) {
    where.push('td.due_date <= ?');
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(${sqlLowerLike('td.title')} OR ${sqlLowerLike("COALESCE(td.description, '')")} OR ${sqlLowerLike('td.tax_category')} OR ${sqlLowerLike("COALESCE(td.period_label, '')")} OR ${sqlLowerLike("COALESCE(c.company_name, '')")} OR ${sqlLowerLike("COALESCE(c.if_number, '')")} OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc2 INNER JOIN companies c2 ON c2.id = tdc2.company_id WHERE tdc2.deadline_id = td.id AND (${sqlLowerLike('c2.company_name')} OR ${sqlLowerLike('c2.if_number')})))`
    );
    sqlParams.push(
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const rows = await executor.queryAll<RawDeadlineRow>(
    `SELECT ${ADMIN_SELECT_COLUMNS}
     FROM tax_deadlines td
     LEFT JOIN companies c ON c.id = td.company_id
     ${whereSql}
     ORDER BY td.due_date ASC, td.id DESC`,
    sqlParams
  );

  const targetsMap = await loadTargetCompaniesMapAsync(
    rows.map((r) => Number(r.id)),
    executor
  );
  return rows.map((r) =>
    mapDeadlineRow(r, targetsMap.get(Number(r.id)) || [], true)
  );
}

export function getAdminDeadlineById(deadlineId: number): TaxDeadlineDto | null {
  syncOverdueDeadlines();
  const db = getDb();
  const row = db
    .prepare(
      `SELECT ${ADMIN_SELECT_COLUMNS}
       FROM tax_deadlines td
       LEFT JOIN companies c ON c.id = td.company_id
       WHERE td.id = ?`
    )
    .get(deadlineId) as RawDeadlineRow | undefined;

  if (!row) return null;
  const targetsMap = loadTargetCompaniesMap([row.id]);
  return mapDeadlineRow(row, targetsMap.get(row.id) || [], true);
}

export async function getAdminDeadlineByIdAsync(
  deadlineId: number,
  queryable?: DbQueryable
): Promise<TaxDeadlineDto | null> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await syncOverdueDeadlinesAsync(undefined, executor);
  const row = await executor.queryOne<RawDeadlineRow>(
    `SELECT ${ADMIN_SELECT_COLUMNS}
     FROM tax_deadlines td
     LEFT JOIN companies c ON c.id = td.company_id
     WHERE td.id = ?`,
    [deadlineId]
  );

  if (!row) return null;
  const id = Number(row.id);
  const targetsMap = await loadTargetCompaniesMapAsync([id], executor);
  return mapDeadlineRow(row, targetsMap.get(id) || [], true);
}

function getLinkedDocumentCategoriesForTaxCategory(
  taxCategory: string
): string[] {
  switch (taxCategory) {
    case 'TVA':
      return ['Déclarations TVA'];
    case 'IS':
      return ['Déclarations IS', 'Bilans', 'États financiers'];
    case 'IR':
    case 'RAS / Retenue à la source':
      return ['Déclarations IR'];
    case 'CNSS':
    case 'Paie et déclarations sociales':
      return ['Documents CNSS'];
    case 'Déclarations fiscales diverses':
    case 'Déclarations fiscales':
      return [
        'Déclarations TVA',
        'Déclarations IS',
        'Déclarations IR',
        'Attestations',
      ];
    case 'Obligations juridiques et administratives':
      return ['Documents juridiques', 'Contrats', 'Attestations'];
    default:
      return [];
  }
}

export function listClientDeadlines(
  companyId: number,
  params: Omit<ListDeadlinesParams, 'companyId' | 'scope'>
): TaxDeadlineDto[] {
  syncOverdueDeadlines(params.referenceDate);
  const db = getDb();

  const where: string[] = [
    `(td.is_global = 1 OR td.company_id = ? OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = td.id AND tdc.company_id = ?))`,
  ];
  const sqlParams: Array<string | number> = [companyId, companyId];

  if (params.category && params.category !== 'ALL') {
    where.push('td.tax_category = ?');
    sqlParams.push(params.category);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('td.status = ?');
    sqlParams.push(params.status);
  }

  if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
    where.push(`substr(td.due_date, 1, 7) = ?`);
    sqlParams.push(params.month);
  }

  if (params.year && /^\d{4}$/.test(params.year)) {
    where.push(`substr(td.due_date, 1, 4) = ?`);
    sqlParams.push(params.year);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(td.title LIKE ? OR COALESCE(td.description, '') LIKE ? OR td.tax_category LIKE ? OR COALESCE(td.period_label, '') LIKE ?)`
    );
    sqlParams.push(pattern, pattern, pattern, pattern);
  }

  // Strictly omit internal_notes and other companies' IDs/names for client isolation
  const rows = db
    .prepare(
      `SELECT td.id,
              CASE WHEN td.company_id = ? THEN td.company_id ELSE NULL END as company_id,
              NULL as company_name,
              NULL as if_number,
              td.is_global,
              td.title, td.tax_category, td.description, td.due_date,
              td.period_label, td.responsible_person,
              NULL as internal_notes,
              td.declared_at, td.paid_at, td.declaration_reference, td.payment_reference,
              td.template_id, td.recurrence_key,
              td.status, td.source_type, td.created_at, td.updated_at
       FROM tax_deadlines td
       WHERE ${where.join(' AND ')}
       ORDER BY td.due_date ASC, td.id DESC`
    )
    .all(companyId, ...sqlParams) as RawDeadlineRow[];

  // Fetch company's own documents once to link relevant categories cleanly
  const companyDocs = db
    .prepare(
      `SELECT id, title, category, original_filename, mime_type, file_size, created_at
       FROM documents
       WHERE company_id = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(companyId) as Array<{
    id: number;
    title: string;
    category: string;
    original_filename: string;
    mime_type: string;
    file_size: number;
    created_at: string;
  }>;

  return rows.map((row) => {
    const dto = mapDeadlineRow(row, [], false);
    const matchingCats = getLinkedDocumentCategoriesForTaxCategory(
      row.tax_category
    );
    dto.linkedDocuments =
      matchingCats.length > 0
        ? companyDocs
            .filter((d) => matchingCats.includes(d.category))
            .slice(0, 5)
            .map((d) => ({
              id: d.id,
              title: d.title,
              category: d.category,
              originalFilename: d.original_filename,
              mimeType: d.mime_type,
              fileSize: d.file_size,
              createdAt: d.created_at,
            }))
        : [];
    return dto;
  });
}

export async function listClientDeadlinesAsync(
  companyId: number,
  params: Omit<ListDeadlinesParams, 'companyId' | 'scope'>,
  queryable?: DbQueryable
): Promise<TaxDeadlineDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await syncOverdueDeadlinesAsync(params.referenceDate, executor);

  const where: string[] = [
    `(td.is_global = 1 OR td.company_id = ? OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = td.id AND tdc.company_id = ?))`,
  ];
  const sqlParams: Array<string | number> = [companyId, companyId];

  if (params.category && params.category !== 'ALL') {
    where.push('td.tax_category = ?');
    sqlParams.push(params.category);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('td.status = ?');
    sqlParams.push(params.status);
  }

  if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
    where.push(`substr(td.due_date, 1, 7) = ?`);
    sqlParams.push(params.month);
  }

  if (params.year && /^\d{4}$/.test(params.year)) {
    where.push(`substr(td.due_date, 1, 4) = ?`);
    sqlParams.push(params.year);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(${sqlLowerLike('td.title')} OR ${sqlLowerLike("COALESCE(td.description, '')")} OR ${sqlLowerLike('td.tax_category')} OR ${sqlLowerLike("COALESCE(td.period_label, '')")})`
    );
    sqlParams.push(pattern, pattern, pattern, pattern);
  }

  const rows = await executor.queryAll<RawDeadlineRow>(
    `SELECT td.id,
            CASE WHEN td.company_id = ? THEN td.company_id ELSE NULL END as company_id,
            NULL as company_name,
            NULL as if_number,
            td.is_global,
            td.title, td.tax_category, td.description, td.due_date,
            td.period_label, td.responsible_person,
            NULL as internal_notes,
            td.declared_at, td.paid_at, td.declaration_reference, td.payment_reference,
            td.template_id, td.recurrence_key,
            td.status, td.source_type, td.created_at, td.updated_at
     FROM tax_deadlines td
     WHERE ${where.join(' AND ')}
     ORDER BY td.due_date ASC, td.id DESC`,
    [companyId, ...sqlParams]
  );

  const companyDocs = await executor.queryAll<{
    id: number;
    title: string;
    category: string;
    original_filename: string;
    mime_type: string;
    file_size: number | string;
    created_at: string;
  }>(
    `SELECT id, title, category, original_filename, mime_type, file_size, created_at
     FROM documents
     WHERE company_id = ?
     ORDER BY created_at DESC, id DESC`,
    [companyId]
  );

  return rows.map((row) => {
    const dto = mapDeadlineRow(row, [], false);
    const matchingCats = getLinkedDocumentCategoriesForTaxCategory(
      row.tax_category
    );
    dto.linkedDocuments =
      matchingCats.length > 0
        ? companyDocs
            .filter((d) => matchingCats.includes(d.category))
            .slice(0, 5)
            .map((d) => ({
              id: Number(d.id),
              title: d.title,
              category: d.category,
              originalFilename: d.original_filename,
              mimeType: d.mime_type,
              fileSize: Number(d.file_size),
              createdAt: d.created_at,
            }))
        : [];
    return dto;
  });
}

function resolveEffectiveStatus(
  requestedStatus: TaxDeadlineStatus,
  dueDate: string,
  referenceDate?: string
): TaxDeadlineStatus {
  if (COMPLETED_OR_CLOSED_STATUSES.has(requestedStatus)) {
    return requestedStatus;
  }
  const today = getCasablancaToday(referenceDate);
  if (dueDate < today && OVERDUE_ELIGIBLE_STATUSES.has(requestedStatus)) {
    return 'En retard';
  }
  return requestedStatus;
}

function cleanOptionalText(val?: string | null): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveTargetScope(params: {
  isGlobal: boolean;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
}): {
  isGlobal: boolean;
  primaryCompanyId: number | null;
  junctionCompanyIds: number[];
} {
  const db = getDb();
  const explicitIds = Array.from(
    new Set(
      (params.targetCompanyIds || []).filter(
        (id) => Number.isInteger(id) && id > 0
      )
    )
  );

  if (params.isGlobal && explicitIds.length === 0) {
    return { isGlobal: true, primaryCompanyId: null, junctionCompanyIds: [] };
  }

  const candidateIds =
    explicitIds.length > 0
      ? explicitIds
      : params.companyId && params.companyId > 0
      ? [params.companyId]
      : [];

  if (candidateIds.length === 0) {
    throw new DeadlineServiceError(
      'Veuillez sélectionner au moins une entreprise ou définir une échéance globale.',
      400
    );
  }

  const placeholders = candidateIds.map(() => '?').join(', ');
  const existingCompanies = db
    .prepare(`SELECT id FROM companies WHERE id IN (${placeholders})`)
    .all(...candidateIds) as Array<{ id: number }>;

  if (existingCompanies.length !== candidateIds.length) {
    throw new DeadlineServiceError('Entreprise introuvable.', 404);
  }

  if (candidateIds.length === 1) {
    return {
      isGlobal: false,
      primaryCompanyId: candidateIds[0],
      junctionCompanyIds: [],
    };
  }

  return {
    isGlobal: false,
    primaryCompanyId: null,
    junctionCompanyIds: candidateIds,
  };
}

async function resolveTargetScopeAsync(
  params: {
    isGlobal: boolean;
    companyId?: number | null;
    targetCompanyIds?: number[] | null;
  },
  queryable?: DbQueryable
): Promise<{
  isGlobal: boolean;
  primaryCompanyId: number | null;
  junctionCompanyIds: number[];
}> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const explicitIds = Array.from(
    new Set(
      (params.targetCompanyIds || []).filter(
        (id) => Number.isInteger(id) && id > 0
      )
    )
  );

  if (params.isGlobal && explicitIds.length === 0) {
    return { isGlobal: true, primaryCompanyId: null, junctionCompanyIds: [] };
  }

  const candidateIds =
    explicitIds.length > 0
      ? explicitIds
      : params.companyId && params.companyId > 0
      ? [params.companyId]
      : [];

  if (candidateIds.length === 0) {
    throw new DeadlineServiceError(
      'Veuillez sélectionner au moins une entreprise ou définir une échéance globale.',
      400
    );
  }

  const placeholders = candidateIds.map(() => '?').join(', ');
  const existingCompanies = await executor.queryAll<{ id: number }>(
    `SELECT id FROM companies WHERE id IN (${placeholders})`,
    candidateIds
  );

  if (existingCompanies.length !== candidateIds.length) {
    throw new DeadlineServiceError('Entreprise introuvable.', 404);
  }

  if (candidateIds.length === 1) {
    return {
      isGlobal: false,
      primaryCompanyId: candidateIds[0],
      junctionCompanyIds: [],
    };
  }

  return {
    isGlobal: false,
    primaryCompanyId: null,
    junctionCompanyIds: candidateIds,
  };
}

export function createDeadline(params: {
  title: string;
  taxCategory: string;
  description?: string | null;
  dueDate: string;
  status?: TaxDeadlineStatus;
  isGlobal: boolean;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  periodLabel?: string | null;
  responsiblePerson?: string | null;
  internalNotes?: string | null;
  declaredAt?: string | null;
  paidAt?: string | null;
  declarationReference?: string | null;
  paymentReference?: string | null;
  templateId?: number | null;
  recurrenceKey?: string | null;
  sourceType?: 'OFFICIAL' | 'CUSTOM';
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxDeadlineDto {
  const db = getDb();

  const scope = resolveTargetScope({
    isGlobal: params.isGlobal,
    companyId: params.companyId,
    targetCompanyIds: params.targetCompanyIds,
  });

  const effectiveStatus = resolveEffectiveStatus(
    params.status || 'À venir',
    params.dueDate,
    params.referenceDate
  );

  const today = getCasablancaToday(params.referenceDate);
  const resolvedDeclaredAt =
    cleanOptionalText(params.declaredAt) ||
    (effectiveStatus === 'Déclarée' ? today : null);
  const resolvedPaidAt =
    cleanOptionalText(params.paidAt) ||
    (effectiveStatus === 'Payée' ? today : null);

  const createdId = db.transaction(() => {
    const res = db
      .prepare(
        `INSERT INTO tax_deadlines (
          company_id, is_global, title, tax_category, description, due_date,
          period_label, responsible_person, internal_notes,
          declared_at, paid_at, declaration_reference, payment_reference,
          template_id, recurrence_key, status, source_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        scope.primaryCompanyId,
        scope.isGlobal ? 1 : 0,
        params.title.trim(),
        params.taxCategory.trim(),
        cleanOptionalText(params.description),
        params.dueDate,
        cleanOptionalText(params.periodLabel),
        cleanOptionalText(params.responsiblePerson),
        cleanOptionalText(params.internalNotes),
        resolvedDeclaredAt,
        resolvedPaidAt,
        cleanOptionalText(params.declarationReference),
        cleanOptionalText(params.paymentReference),
        params.templateId ?? null,
        cleanOptionalText(params.recurrenceKey),
        effectiveStatus,
        params.sourceType || 'CUSTOM'
      );

    const id = Number(res.lastInsertRowid);
    if (scope.junctionCompanyIds.length > 0) {
      const insertTarget = db.prepare(
        `INSERT OR IGNORE INTO tax_deadline_companies (deadline_id, company_id) VALUES (?, ?)`
      );
      for (const cid of scope.junctionCompanyIds) {
        insertTarget.run(id, cid);
      }
    }
    return id;
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DEADLINE_CREATE',
    targetType: scope.primaryCompanyId ? 'company' : 'tax_deadline',
    targetId: scope.primaryCompanyId ?? createdId,
    details: {
      deadlineId: createdId,
      title: params.title.trim(),
      dueDate: params.dueDate,
      isGlobal: scope.isGlobal,
      targetCompanyIds: scope.junctionCompanyIds,
    },
    ipAddress: params.ipAddress,
  });

  const created = getAdminDeadlineById(createdId);
  if (!created) {
    throw new DeadlineServiceError('Erreur création échéance.', 500);
  }
  return created;
}

export async function createDeadlineAsync(
  params: {
    title: string;
    taxCategory: string;
    description?: string | null;
    dueDate: string;
    status?: TaxDeadlineStatus;
    isGlobal: boolean;
    companyId?: number | null;
    targetCompanyIds?: number[] | null;
    periodLabel?: string | null;
    responsiblePerson?: string | null;
    internalNotes?: string | null;
    declaredAt?: string | null;
    paidAt?: string | null;
    declarationReference?: string | null;
    paymentReference?: string | null;
    templateId?: number | null;
    recurrenceKey?: string | null;
    sourceType?: 'OFFICIAL' | 'CUSTOM';
    referenceDate?: string;
    actorId: number | null;
    actorLabel: string;
    ipAddress: string | null;
  },
  queryable?: DbQueryable
): Promise<TaxDeadlineDto> {
  const runInTx = async (tx: DbQueryable): Promise<TaxDeadlineDto> => {
    const scope = await resolveTargetScopeAsync(
      {
        isGlobal: params.isGlobal,
        companyId: params.companyId,
        targetCompanyIds: params.targetCompanyIds,
      },
      tx
    );

    const effectiveStatus = resolveEffectiveStatus(
      params.status || 'À venir',
      params.dueDate,
      params.referenceDate
    );

    const today = getCasablancaToday(params.referenceDate);
    const resolvedDeclaredAt =
      cleanOptionalText(params.declaredAt) ||
      (effectiveStatus === 'Déclarée' ? today : null);
    const resolvedPaidAt =
      cleanOptionalText(params.paidAt) ||
      (effectiveStatus === 'Payée' ? today : null);

    const res = await tx.execute(
      `INSERT INTO tax_deadlines (
        company_id, is_global, title, tax_category, description, due_date,
        period_label, responsible_person, internal_notes,
        declared_at, paid_at, declaration_reference, payment_reference,
        template_id, recurrence_key, status, source_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id`,
      [
        scope.primaryCompanyId,
        scope.isGlobal ? 1 : 0,
        params.title.trim(),
        params.taxCategory.trim(),
        cleanOptionalText(params.description),
        params.dueDate,
        cleanOptionalText(params.periodLabel),
        cleanOptionalText(params.responsiblePerson),
        cleanOptionalText(params.internalNotes),
        resolvedDeclaredAt,
        resolvedPaidAt,
        cleanOptionalText(params.declarationReference),
        cleanOptionalText(params.paymentReference),
        params.templateId ?? null,
        cleanOptionalText(params.recurrenceKey),
        effectiveStatus,
        params.sourceType || 'CUSTOM',
      ]
    );

    const createdId = Number(res.lastInsertId);
    for (const cid of scope.junctionCompanyIds) {
      await tx.execute(
        `INSERT INTO tax_deadline_companies (deadline_id, company_id)
         VALUES (?, ?)
         ON CONFLICT (deadline_id, company_id) DO NOTHING`,
        [createdId, cid]
      );
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DEADLINE_CREATE',
        targetType: scope.primaryCompanyId ? 'company' : 'tax_deadline',
        targetId: scope.primaryCompanyId ?? createdId,
        details: {
          deadlineId: createdId,
          title: params.title.trim(),
          dueDate: params.dueDate,
          isGlobal: scope.isGlobal,
          targetCompanyIds: scope.junctionCompanyIds,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const created = await getAdminDeadlineByIdAsync(createdId, tx);
    if (!created) {
      throw new DeadlineServiceError('Erreur création échéance.', 500);
    }
    return created;
  };

  const activeTx = queryable ?? getActiveTransactionQueryable();
  if (activeTx) {
    return runInTx(activeTx);
  }
  const db = await getAsyncDb();
  return db.transaction(runInTx);
}

export function updateDeadline(params: {
  deadlineId: number;
  title: string;
  taxCategory: string;
  description?: string | null;
  dueDate: string;
  status: TaxDeadlineStatus;
  isGlobal: boolean;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  periodLabel?: string | null;
  responsiblePerson?: string | null;
  internalNotes?: string | null;
  declaredAt?: string | null;
  paidAt?: string | null;
  declarationReference?: string | null;
  paymentReference?: string | null;
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxDeadlineDto {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, declared_at, paid_at, internal_notes, declaration_reference, payment_reference, period_label, responsible_person
       FROM tax_deadlines WHERE id = ?`
    )
    .get(params.deadlineId) as
    | {
        id: number;
        declared_at: string | null;
        paid_at: string | null;
        internal_notes: string | null;
        declaration_reference: string | null;
        payment_reference: string | null;
        period_label: string | null;
        responsible_person: string | null;
      }
    | undefined;

  if (!existing) {
    throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
  }

  const scope = resolveTargetScope({
    isGlobal: params.isGlobal,
    companyId: params.companyId,
    targetCompanyIds: params.targetCompanyIds,
  });

  const effectiveStatus = resolveEffectiveStatus(
    params.status,
    params.dueDate,
    params.referenceDate
  );
  const today = getCasablancaToday(params.referenceDate);

  const resolvedDeclaredAt =
    params.declaredAt !== undefined
      ? cleanOptionalText(params.declaredAt)
      : existing.declared_at || (effectiveStatus === 'Déclarée' ? today : null);

  const resolvedPaidAt =
    params.paidAt !== undefined
      ? cleanOptionalText(params.paidAt)
      : existing.paid_at || (effectiveStatus === 'Payée' ? today : null);

  db.transaction(() => {
    db.prepare(
      `UPDATE tax_deadlines
       SET company_id = ?,
           is_global = ?,
           title = ?,
           tax_category = ?,
           description = ?,
           due_date = ?,
           period_label = ?,
           responsible_person = ?,
           internal_notes = ?,
           declared_at = ?,
           paid_at = ?,
           declaration_reference = ?,
           payment_reference = ?,
           status = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      scope.primaryCompanyId,
      scope.isGlobal ? 1 : 0,
      params.title.trim(),
      params.taxCategory.trim(),
      cleanOptionalText(params.description),
      params.dueDate,
      params.periodLabel !== undefined
        ? cleanOptionalText(params.periodLabel)
        : existing.period_label,
      params.responsiblePerson !== undefined
        ? cleanOptionalText(params.responsiblePerson)
        : existing.responsible_person,
      params.internalNotes !== undefined
        ? cleanOptionalText(params.internalNotes)
        : existing.internal_notes,
      resolvedDeclaredAt,
      resolvedPaidAt,
      params.declarationReference !== undefined
        ? cleanOptionalText(params.declarationReference)
        : existing.declaration_reference,
      params.paymentReference !== undefined
        ? cleanOptionalText(params.paymentReference)
        : existing.payment_reference,
      effectiveStatus,
      params.deadlineId
    );

    db.prepare('DELETE FROM tax_deadline_companies WHERE deadline_id = ?').run(
      params.deadlineId
    );
    if (scope.junctionCompanyIds.length > 0) {
      const insertTarget = db.prepare(
        `INSERT OR IGNORE INTO tax_deadline_companies (deadline_id, company_id) VALUES (?, ?)`
      );
      for (const cid of scope.junctionCompanyIds) {
        insertTarget.run(params.deadlineId, cid);
      }
    }
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DEADLINE_UPDATE',
    targetType: scope.primaryCompanyId ? 'company' : 'tax_deadline',
    targetId: scope.primaryCompanyId ?? params.deadlineId,
    details: {
      deadlineId: params.deadlineId,
      title: params.title.trim(),
      status: effectiveStatus,
    },
    ipAddress: params.ipAddress,
  });

  const updated = getAdminDeadlineById(params.deadlineId);
  if (!updated) {
    throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
  }
  return updated;
}

export async function updateDeadlineAsync(params: {
  deadlineId: number;
  title: string;
  taxCategory: string;
  description?: string | null;
  dueDate: string;
  status: TaxDeadlineStatus;
  isGlobal: boolean;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  periodLabel?: string | null;
  responsiblePerson?: string | null;
  internalNotes?: string | null;
  declaredAt?: string | null;
  paidAt?: string | null;
  declarationReference?: string | null;
  paymentReference?: string | null;
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxDeadlineDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      declared_at: string | null;
      paid_at: string | null;
      internal_notes: string | null;
      declaration_reference: string | null;
      payment_reference: string | null;
      period_label: string | null;
      responsible_person: string | null;
    }>(
      `SELECT id, declared_at, paid_at, internal_notes, declaration_reference, payment_reference, period_label, responsible_person
       FROM tax_deadlines WHERE id = ?`,
      [params.deadlineId]
    );

    if (!existing) {
      throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
    }

    const scope = await resolveTargetScopeAsync(
      {
        isGlobal: params.isGlobal,
        companyId: params.companyId,
        targetCompanyIds: params.targetCompanyIds,
      },
      tx
    );

    const effectiveStatus = resolveEffectiveStatus(
      params.status,
      params.dueDate,
      params.referenceDate
    );
    const today = getCasablancaToday(params.referenceDate);

    const resolvedDeclaredAt =
      params.declaredAt !== undefined
        ? cleanOptionalText(params.declaredAt)
        : existing.declared_at || (effectiveStatus === 'Déclarée' ? today : null);

    const resolvedPaidAt =
      params.paidAt !== undefined
        ? cleanOptionalText(params.paidAt)
        : existing.paid_at || (effectiveStatus === 'Payée' ? today : null);

    await tx.execute(
      `UPDATE tax_deadlines
       SET company_id = ?,
           is_global = ?,
           title = ?,
           tax_category = ?,
           description = ?,
           due_date = ?,
           period_label = ?,
           responsible_person = ?,
           internal_notes = ?,
           declared_at = ?,
           paid_at = ?,
           declaration_reference = ?,
           payment_reference = ?,
           status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        scope.primaryCompanyId,
        scope.isGlobal ? 1 : 0,
        params.title.trim(),
        params.taxCategory.trim(),
        cleanOptionalText(params.description),
        params.dueDate,
        params.periodLabel !== undefined
          ? cleanOptionalText(params.periodLabel)
          : existing.period_label,
        params.responsiblePerson !== undefined
          ? cleanOptionalText(params.responsiblePerson)
          : existing.responsible_person,
        params.internalNotes !== undefined
          ? cleanOptionalText(params.internalNotes)
          : existing.internal_notes,
        resolvedDeclaredAt,
        resolvedPaidAt,
        params.declarationReference !== undefined
          ? cleanOptionalText(params.declarationReference)
          : existing.declaration_reference,
        params.paymentReference !== undefined
          ? cleanOptionalText(params.paymentReference)
          : existing.payment_reference,
        effectiveStatus,
        params.deadlineId,
      ]
    );

    await tx.execute(
      'DELETE FROM tax_deadline_companies WHERE deadline_id = ?',
      [params.deadlineId]
    );
    for (const cid of scope.junctionCompanyIds) {
      await tx.execute(
        `INSERT INTO tax_deadline_companies (deadline_id, company_id)
         VALUES (?, ?)
         ON CONFLICT (deadline_id, company_id) DO NOTHING`,
        [params.deadlineId, cid]
      );
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DEADLINE_UPDATE',
        targetType: scope.primaryCompanyId ? 'company' : 'tax_deadline',
        targetId: scope.primaryCompanyId ?? params.deadlineId,
        details: {
          deadlineId: params.deadlineId,
          title: params.title.trim(),
          status: effectiveStatus,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const updated = await getAdminDeadlineByIdAsync(params.deadlineId, tx);
    if (!updated) {
      throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
    }
    return updated;
  });
}

export function setDeadlineStatus(params: {
  deadlineId: number;
  status: TaxDeadlineStatus;
  declaredAt?: string | null;
  paidAt?: string | null;
  declarationReference?: string | null;
  paymentReference?: string | null;
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxDeadlineDto {
  const db = getDb();
  const existing = db
    .prepare(
      'SELECT id, company_id, title, due_date, declared_at, paid_at, declaration_reference, payment_reference FROM tax_deadlines WHERE id = ?'
    )
    .get(params.deadlineId) as
    | {
        id: number;
        company_id: number | null;
        title: string;
        due_date: string;
        declared_at: string | null;
        paid_at: string | null;
        declaration_reference: string | null;
        payment_reference: string | null;
      }
    | undefined;

  if (!existing) {
    throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
  }

  const effectiveStatus = resolveEffectiveStatus(
    params.status,
    existing.due_date,
    params.referenceDate
  );

  const today = getCasablancaToday(params.referenceDate);
  const declaredAt =
    params.declaredAt !== undefined
      ? cleanOptionalText(params.declaredAt)
      : effectiveStatus === 'Déclarée'
      ? existing.declared_at || today
      : existing.declared_at;
  const paidAt =
    params.paidAt !== undefined
      ? cleanOptionalText(params.paidAt)
      : effectiveStatus === 'Payée'
      ? existing.paid_at || today
      : existing.paid_at;

  const declarationRef =
    params.declarationReference !== undefined
      ? cleanOptionalText(params.declarationReference)
      : existing.declaration_reference;
  const paymentRef =
    params.paymentReference !== undefined
      ? cleanOptionalText(params.paymentReference)
      : existing.payment_reference;

  db.prepare(
    `UPDATE tax_deadlines
     SET status = ?,
         declared_at = ?,
         paid_at = ?,
         declaration_reference = ?,
         payment_reference = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    effectiveStatus,
    declaredAt,
    paidAt,
    declarationRef,
    paymentRef,
    params.deadlineId
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DEADLINE_STATUS_CHANGE',
    targetType: existing.company_id ? 'company' : 'tax_deadline',
    targetId: existing.company_id ?? params.deadlineId,
    details: {
      deadlineId: params.deadlineId,
      title: existing.title,
      status: effectiveStatus,
      declaredAt,
      paidAt,
    },
    ipAddress: params.ipAddress,
  });

  const updated = getAdminDeadlineById(params.deadlineId);
  if (!updated) {
    throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
  }
  return updated;
}

export async function setDeadlineStatusAsync(params: {
  deadlineId: number;
  status: TaxDeadlineStatus;
  declaredAt?: string | null;
  paidAt?: string | null;
  declarationReference?: string | null;
  paymentReference?: string | null;
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxDeadlineDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number | null;
      title: string;
      due_date: string;
      declared_at: string | null;
      paid_at: string | null;
      declaration_reference: string | null;
      payment_reference: string | null;
    }>(
      'SELECT id, company_id, title, due_date, declared_at, paid_at, declaration_reference, payment_reference FROM tax_deadlines WHERE id = ?',
      [params.deadlineId]
    );

    if (!existing) {
      throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
    }

    const effectiveStatus = resolveEffectiveStatus(
      params.status,
      existing.due_date,
      params.referenceDate
    );

    const today = getCasablancaToday(params.referenceDate);
    const declaredAt =
      params.declaredAt !== undefined
        ? cleanOptionalText(params.declaredAt)
        : effectiveStatus === 'Déclarée'
        ? existing.declared_at || today
        : existing.declared_at;
    const paidAt =
      params.paidAt !== undefined
        ? cleanOptionalText(params.paidAt)
        : effectiveStatus === 'Payée'
        ? existing.paid_at || today
        : existing.paid_at;

    const declarationRef =
      params.declarationReference !== undefined
        ? cleanOptionalText(params.declarationReference)
        : existing.declaration_reference;
    const paymentRef =
      params.paymentReference !== undefined
        ? cleanOptionalText(params.paymentReference)
        : existing.payment_reference;

    await tx.execute(
      `UPDATE tax_deadlines
       SET status = ?,
           declared_at = ?,
           paid_at = ?,
           declaration_reference = ?,
           payment_reference = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        effectiveStatus,
        declaredAt,
        paidAt,
        declarationRef,
        paymentRef,
        params.deadlineId,
      ]
    );

    const existingCompanyId =
      existing.company_id !== null && existing.company_id !== undefined
        ? Number(existing.company_id)
        : null;

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DEADLINE_STATUS_CHANGE',
        targetType: existingCompanyId ? 'company' : 'tax_deadline',
        targetId: existingCompanyId ?? params.deadlineId,
        details: {
          deadlineId: params.deadlineId,
          title: existing.title,
          status: effectiveStatus,
          declaredAt,
          paidAt,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const updated = await getAdminDeadlineByIdAsync(params.deadlineId, tx);
    if (!updated) {
      throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
    }
    return updated;
  });
}

export function duplicateDeadline(params: {
  deadlineId: number;
  dueDate?: string;
  periodLabel?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxDeadlineDto {
  const source = getAdminDeadlineById(params.deadlineId);
  if (!source) {
    throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
  }

  let nextDueDate = params.dueDate;
  if (!nextDueDate) {
    const [y, m, d] = source.dueDate.split('-').map(Number);
    const nextMonthDate = new Date(Date.UTC(y, m, 1));
    const maxDay = new Date(
      Date.UTC(nextMonthDate.getUTCFullYear(), nextMonthDate.getUTCMonth() + 1, 0)
    ).getUTCDate();
    const clampedDay = Math.min(d, maxDay);
    nextDueDate = `${nextMonthDate.getUTCFullYear()}-${String(
      nextMonthDate.getUTCMonth() + 1
    ).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
  }

  const created = createDeadline({
    title: source.title,
    taxCategory: source.taxCategory,
    description: source.description,
    dueDate: nextDueDate,
    status: 'À venir',
    isGlobal: source.isGlobal,
    companyId: source.companyId,
    targetCompanyIds: source.targetCompanyIds,
    periodLabel:
      params.periodLabel !== undefined
        ? params.periodLabel
        : source.periodLabel,
    responsiblePerson: source.responsiblePerson,
    internalNotes: source.internalNotes,
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DEADLINE_DUPLICATE',
    targetType: created.companyId ? 'company' : 'tax_deadline',
    targetId: created.companyId ?? created.id,
    details: {
      sourceDeadlineId: params.deadlineId,
      newDeadlineId: created.id,
      dueDate: created.dueDate,
    },
    ipAddress: params.ipAddress,
  });

  return created;
}

export async function duplicateDeadlineAsync(params: {
  deadlineId: number;
  dueDate?: string;
  periodLabel?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxDeadlineDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const source = await getAdminDeadlineByIdAsync(params.deadlineId, tx);
    if (!source) {
      throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
    }

    let nextDueDate = params.dueDate;
    if (!nextDueDate) {
      const [y, m, d] = source.dueDate.split('-').map(Number);
      const nextMonthDate = new Date(Date.UTC(y, m, 1));
      const maxDay = new Date(
        Date.UTC(
          nextMonthDate.getUTCFullYear(),
          nextMonthDate.getUTCMonth() + 1,
          0
        )
      ).getUTCDate();
      const clampedDay = Math.min(d, maxDay);
      nextDueDate = `${nextMonthDate.getUTCFullYear()}-${String(
        nextMonthDate.getUTCMonth() + 1
      ).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
    }

    const created = await createDeadlineAsync(
      {
        title: source.title,
        taxCategory: source.taxCategory,
        description: source.description,
        dueDate: nextDueDate,
        status: 'À venir',
        isGlobal: source.isGlobal,
        companyId: source.companyId,
        targetCompanyIds: source.targetCompanyIds,
        periodLabel:
          params.periodLabel !== undefined
            ? params.periodLabel
            : source.periodLabel,
        responsiblePerson: source.responsiblePerson,
        internalNotes: source.internalNotes,
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        ipAddress: params.ipAddress,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DEADLINE_DUPLICATE',
        targetType: created.companyId ? 'company' : 'tax_deadline',
        targetId: created.companyId ?? created.id,
        details: {
          sourceDeadlineId: params.deadlineId,
          newDeadlineId: created.id,
          dueDate: created.dueDate,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return created;
  });
}

export function deleteDeadline(params: {
  deadlineId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_id, title FROM tax_deadlines WHERE id = ?')
    .get(params.deadlineId) as
    | { id: number; company_id: number | null; title: string }
    | undefined;

  if (!existing) {
    throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
  }

  db.prepare('DELETE FROM tax_deadlines WHERE id = ?').run(params.deadlineId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DEADLINE_DELETE',
    targetType: existing.company_id ? 'company' : 'tax_deadline',
    targetId: existing.company_id ?? existing.id,
    details: { deadlineId: existing.id, title: existing.title },
    ipAddress: params.ipAddress,
  });
}

export async function deleteDeadlineAsync(params: {
  deadlineId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  await db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number | null;
      title: string;
    }>('SELECT id, company_id, title FROM tax_deadlines WHERE id = ?', [
      params.deadlineId,
    ]);

    if (!existing) {
      throw new DeadlineServiceError('Échéance fiscale introuvable.', 404);
    }

    await tx.execute('DELETE FROM tax_deadlines WHERE id = ?', [
      params.deadlineId,
    ]);

    const existingId = Number(existing.id);
    const existingCompanyId =
      existing.company_id !== null && existing.company_id !== undefined
        ? Number(existing.company_id)
        : null;

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DEADLINE_DELETE',
        targetType: existingCompanyId ? 'company' : 'tax_deadline',
        targetId: existingCompanyId ?? existingId,
        details: { deadlineId: existingId, title: existing.title },
        ipAddress: params.ipAddress,
      },
      tx
    );
  });
}

export function getCompanyDeadlinesTracking(params: {
  companyId?: number;
  pendingOnly?: boolean;
  category?: string;
  search?: string;
  referenceDate?: string;
}): CompanyTrackingItem[] {
  syncOverdueDeadlines(params.referenceDate);
  const db = getDb();

  const companiesWhere: string[] = ['is_archived = 0'];
  const companiesParams: Array<string | number> = [];

  if (params.companyId && params.companyId > 0) {
    companiesWhere.push('id = ?');
    companiesParams.push(params.companyId);
  }

  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    companiesWhere.push('(company_name LIKE ? OR if_number LIKE ?)');
    companiesParams.push(p, p);
  }

  const companies = db
    .prepare(
      `SELECT id, company_name, if_number, legal_form, tax_regime, status
       FROM companies
       WHERE ${companiesWhere.join(' AND ')}
       ORDER BY company_name ASC`
    )
    .all(...companiesParams) as Array<{
    id: number;
    company_name: string;
    if_number: string;
    legal_form: string;
    tax_regime: string | null;
    status: string;
  }>;

  if (companies.length === 0) return [];

  const deadlineWhere: string[] = [];
  const deadlineParams: Array<string | number> = [];
  if (params.category && params.category !== 'ALL') {
    deadlineWhere.push('td.tax_category = ?');
    deadlineParams.push(params.category);
  }
  const dlWhereSql =
    deadlineWhere.length > 0 ? `WHERE ${deadlineWhere.join(' AND ')}` : '';

  const allDeadlines = db
    .prepare(
      `SELECT td.id, td.company_id, td.is_global, td.due_date, td.status
       FROM tax_deadlines td
       ${dlWhereSql}
       ORDER BY td.due_date ASC`
    )
    .all(...deadlineParams) as Array<{
    id: number;
    company_id: number | null;
    is_global: number;
    due_date: string;
    status: TaxDeadlineStatus;
  }>;

  const multiTargets = db
    .prepare(`SELECT deadline_id, company_id FROM tax_deadline_companies`)
    .all() as Array<{ deadline_id: number; company_id: number }>;

  const deadlineMultiMap = new Map<number, Set<number>>();
  for (const row of multiTargets) {
    const set = deadlineMultiMap.get(row.deadline_id) || new Set<number>();
    set.add(row.company_id);
    deadlineMultiMap.set(row.deadline_id, set);
  }

  const results: CompanyTrackingItem[] = [];

  for (const comp of companies) {
    let totalCount = 0;
    let upcomingCount = 0;
    let toProcessCount = 0;
    let inProgressCount = 0;
    let declaredCount = 0;
    let paidCount = 0;
    let overdueCount = 0;
    let nextDueDate: string | null = null;

    for (const dl of allDeadlines) {
      const applies =
        dl.is_global === 1 ||
        dl.company_id === comp.id ||
        Boolean(deadlineMultiMap.get(dl.id)?.has(comp.id));

      if (!applies) continue;
      if (dl.status === 'Annulée') continue;

      totalCount++;
      if (dl.status === 'À venir') upcomingCount++;
      else if (dl.status === 'À traiter') toProcessCount++;
      else if (dl.status === 'En cours') inProgressCount++;
      else if (dl.status === 'Déclarée') declaredCount++;
      else if (dl.status === 'Payée') paidCount++;
      else if (dl.status === 'En retard') overdueCount++;

      if (
        !COMPLETED_OR_CLOSED_STATUSES.has(dl.status) &&
        (!nextDueDate || dl.due_date < nextDueDate)
      ) {
        nextDueDate = dl.due_date;
      }
    }

    const pendingCount =
      upcomingCount + toProcessCount + inProgressCount + overdueCount;
    if (params.pendingOnly && pendingCount === 0) {
      continue;
    }

    const completedCount = declaredCount + paidCount;
    const complianceRate =
      totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100;

    results.push({
      companyId: comp.id,
      companyName: comp.company_name,
      ifNumber: comp.if_number,
      legalForm: comp.legal_form,
      taxRegime: comp.tax_regime,
      status: comp.status,
      totalCount,
      upcomingCount,
      toProcessCount,
      inProgressCount,
      declaredCount,
      paidCount,
      overdueCount,
      pendingCount,
      complianceRate,
      nextDueDate,
    });
  }

  return results;
}

export async function getCompanyDeadlinesTrackingAsync(params: {
  companyId?: number;
  pendingOnly?: boolean;
  category?: string;
  search?: string;
  referenceDate?: string;
}): Promise<CompanyTrackingItem[]> {
  const db = await getAsyncDb();
  await syncOverdueDeadlinesAsync(params.referenceDate, db);

  const companiesWhere: string[] = ['is_archived = 0'];
  const companiesParams: Array<string | number> = [];

  if (params.companyId && params.companyId > 0) {
    companiesWhere.push('id = ?');
    companiesParams.push(params.companyId);
  }

  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    companiesWhere.push(
      `(${sqlLowerLike('company_name')} OR ${sqlLowerLike('if_number')})`
    );
    companiesParams.push(p, p);
  }

  const companies = await db.queryAll<{
    id: number;
    company_name: string;
    if_number: string;
    legal_form: string;
    tax_regime: string | null;
    status: string;
  }>(
    `SELECT id, company_name, if_number, legal_form, tax_regime, status
     FROM companies
     WHERE ${companiesWhere.join(' AND ')}
     ORDER BY company_name ASC`,
    companiesParams
  );

  if (companies.length === 0) return [];

  const deadlineWhere: string[] = [];
  const deadlineParams: Array<string | number> = [];
  if (params.category && params.category !== 'ALL') {
    deadlineWhere.push('td.tax_category = ?');
    deadlineParams.push(params.category);
  }
  const dlWhereSql =
    deadlineWhere.length > 0 ? `WHERE ${deadlineWhere.join(' AND ')}` : '';

  const allDeadlines = await db.queryAll<{
    id: number;
    company_id: number | null;
    is_global: number;
    due_date: string;
    status: TaxDeadlineStatus;
  }>(
    `SELECT td.id, td.company_id, td.is_global, td.due_date, td.status
     FROM tax_deadlines td
     ${dlWhereSql}
     ORDER BY td.due_date ASC`,
    deadlineParams
  );

  const multiTargets = await db.queryAll<{
    deadline_id: number;
    company_id: number;
  }>(`SELECT deadline_id, company_id FROM tax_deadline_companies`);

  const deadlineMultiMap = new Map<number, Set<number>>();
  for (const row of multiTargets) {
    const dlId = Number(row.deadline_id);
    const set = deadlineMultiMap.get(dlId) || new Set<number>();
    set.add(Number(row.company_id));
    deadlineMultiMap.set(dlId, set);
  }

  const results: CompanyTrackingItem[] = [];

  for (const comp of companies) {
    const compId = Number(comp.id);
    let totalCount = 0;
    let upcomingCount = 0;
    let toProcessCount = 0;
    let inProgressCount = 0;
    let declaredCount = 0;
    let paidCount = 0;
    let overdueCount = 0;
    let nextDueDate: string | null = null;

    for (const dl of allDeadlines) {
      const dlId = Number(dl.id);
      const dlCompanyId =
        dl.company_id !== null && dl.company_id !== undefined
          ? Number(dl.company_id)
          : null;
      const applies =
        Number(dl.is_global) === 1 ||
        dlCompanyId === compId ||
        Boolean(deadlineMultiMap.get(dlId)?.has(compId));

      if (!applies) continue;
      if (dl.status === 'Annulée') continue;

      totalCount++;
      if (dl.status === 'À venir') upcomingCount++;
      else if (dl.status === 'À traiter') toProcessCount++;
      else if (dl.status === 'En cours') inProgressCount++;
      else if (dl.status === 'Déclarée') declaredCount++;
      else if (dl.status === 'Payée') paidCount++;
      else if (dl.status === 'En retard') overdueCount++;

      if (
        !COMPLETED_OR_CLOSED_STATUSES.has(dl.status) &&
        (!nextDueDate || dl.due_date < nextDueDate)
      ) {
        nextDueDate = dl.due_date;
      }
    }

    const pendingCount =
      upcomingCount + toProcessCount + inProgressCount + overdueCount;
    if (params.pendingOnly && pendingCount === 0) {
      continue;
    }

    const completedCount = declaredCount + paidCount;
    const complianceRate =
      totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100;

    results.push({
      companyId: compId,
      companyName: comp.company_name,
      ifNumber: comp.if_number,
      legalForm: comp.legal_form,
      taxRegime: comp.tax_regime,
      status: comp.status,
      totalCount,
      upcomingCount,
      toProcessCount,
      inProgressCount,
      declaredCount,
      paidCount,
      overdueCount,
      pendingCount,
      complianceRate,
      nextDueDate,
    });
  }

  return results;
}
