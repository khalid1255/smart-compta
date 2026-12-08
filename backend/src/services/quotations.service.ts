import { getAsyncDb, getDb } from '../database/connection.ts';
import { sqlDateOnlyExpr, sqlLowerLike } from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import type { PricingMode } from './catalog.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  createNotification,
  createNotificationAsync,
} from './notifications.service.ts';
import {
  getBusinessSettings,
  getBusinessSettingsAsync,
} from './settings.service.ts';

export class QuotationServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'QuotationServiceError';
    this.statusCode = statusCode;
  }
}

export type QuotationStatus =
  | 'Brouillon'
  | 'Envoyé'
  | 'Accepté'
  | 'Refusé'
  | 'Expiré';

export const QUOTATION_STATUSES: readonly QuotationStatus[] = [
  'Brouillon',
  'Envoyé',
  'Accepté',
  'Refusé',
  'Expiré',
];

export interface ClientSnapshot {
  companyName: string;
  legalForm: string;
  ifNumber: string;
  iceNumber: string | null;
  rcNumber: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
}

export interface QuotationItemInput {
  serviceId?: number | null;
  categoryName?: string | null;
  label: string;
  description?: string | null;
  quantity: number;
  unitLabel?: string | null;
  pricingMode?: PricingMode;
  unitPrice: number;
  discountPercent?: number;
  tvaRate?: number;
  isTvaExempt?: boolean;
}

export interface QuotationItemDto {
  id: number;
  quotationId: number;
  serviceId: number | null;
  categoryName: string | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  pricingMode: PricingMode;
  unitPrice: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHtBeforeDiscount: number;
  lineDiscountAmount: number;
  lineHt: number;
  lineTvaAmount: number;
  lineTtc: number;
  sortOrder: number;
}

export interface LinkedInvoiceSummary {
  id: number;
  reference: string;
  status: string;
  totalTtc: number;
  issueDate: string;
}

export interface QuotationDto {
  id: number;
  reference: string;
  companyId: number;
  companyName: string;
  companyIf: string;
  status: QuotationStatus;
  issueDate: string;
  validUntil: string | null;
  discountPercent: number;
  discountAmount: number;
  subtotalHt: number;
  taxableBase: number;
  additionalFees: number;
  additionalFeesTvaRate: number;
  additionalFeesIsTvaExempt: boolean;
  additionalFeesLabel: string | null;
  tvaRate: number;
  tvaAmount: number;
  totalTtc: number;
  paymentTerms: string | null;
  conditions: string | null;
  notes: string | null;
  clientSnapshot: ClientSnapshot;
  linkedInvoice: LinkedInvoiceSummary | null;
  decisionStatus: string | null;
  decisionAt: string | null;
  decisionByCompanyId: number | null;
  createdByAdminId: number | null;
  createdAt: string;
  updatedAt: string;
  items?: QuotationItemDto[];
}

export interface ListQuotationsParams {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface ListQuotationsResult {
  items: QuotationDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface ComputedLine {
  serviceId: number | null;
  categoryName: string | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  pricingMode: PricingMode;
  unitPrice: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHtBeforeDiscountCents: number;
  lineDiscountCents: number;
  lineHtAfterLineDiscountCents: number;
  lineTaxableHtCents: number;
  lineTvaCents: number;
  lineTtcCents: number;
  sortOrder: number;
}

interface ComputedQuotationTotals {
  lines: ComputedLine[];
  globalDiscountPercent: number;
  subtotalHtCents: number;
  totalDiscountCents: number;
  taxableBaseCents: number;
  additionalFeesCents: number;
  additionalFeesTvaRate: number;
  additionalFeesIsTvaExempt: boolean;
  additionalFeesTvaCents: number;
  totalTvaCents: number;
  totalTtcCents: number;
  effectiveTvaRate: number;
}

function centsToAmount(cents: number): number {
  return Math.round(cents) / 100;
}

function amountToCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100);
}

function assertFiniteRange(
  val: number,
  min: number,
  max: number,
  errorMessage: string
): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    throw new QuotationServiceError(errorMessage, 400);
  }
  return val;
}

export function calculateQuotationTotals(params: {
  items: QuotationItemInput[];
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
}): ComputedQuotationTotals {
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new QuotationServiceError(
      'Le devis doit contenir au moins une ligne de prestation.',
      400
    );
  }

  const globalDiscountPercent =
    Math.round(
      assertFiniteRange(
        params.discountPercent ?? 0,
        0,
        100,
        'La remise globale doit être comprise entre 0 % et 100 %.'
      ) * 100
    ) / 100;

  const additionalFees =
    Math.round(
      assertFiniteRange(
        params.additionalFees ?? 0,
        0,
        100_000_000,
        'Les frais additionnels doivent être un montant positif ou nul.'
      ) * 100
    ) / 100;

  const additionalFeesIsTvaExempt = Boolean(params.additionalFeesIsTvaExempt);
  const additionalFeesTvaRate = additionalFeesIsTvaExempt
    ? 0
    : Math.round(
        assertFiniteRange(
          params.additionalFeesTvaRate ?? 20,
          0,
          100,
          'Le taux de TVA des frais additionnels doit être compris entre 0 % et 100 %.'
        ) * 100
      ) / 100;

  const preliminaryLines: ComputedLine[] = params.items.map((item, index) => {
    const label = (item.label || '').trim();
    if (label.length < 2 || label.length > 200) {
      throw new QuotationServiceError(
        `Ligne ${index + 1} : le libellé doit contenir entre 2 et 200 caractères.`,
        400
      );
    }

    const quantity =
      Math.round(
        assertFiniteRange(
          Number(item.quantity),
          0.01,
          1_000_000,
          `Ligne ${index + 1} : la quantité doit être strictement positive.`
        ) * 100
      ) / 100;

    const unitPrice =
      Math.round(
        assertFiniteRange(
          Number(item.unitPrice),
          0,
          100_000_000,
          `Ligne ${index + 1} : le prix unitaire doit être un nombre valide supérieur ou égal à 0.`
        ) * 100
      ) / 100;

    const lineDiscountPercent =
      Math.round(
        assertFiniteRange(
          Number(item.discountPercent ?? 0),
          0,
          100,
          `Ligne ${index + 1} : la remise doit être comprise entre 0 % et 100 %.`
        ) * 100
      ) / 100;

    const isTvaExempt = Boolean(item.isTvaExempt);
    const tvaRate = isTvaExempt
      ? 0
      : Math.round(
          assertFiniteRange(
            Number(item.tvaRate ?? 20),
            0,
            100,
            `Ligne ${index + 1} : le taux de TVA doit être compris entre 0 % et 100 %.`
          ) * 100
        ) / 100;

    const unitPriceCents = amountToCents(unitPrice);
    const lineGrossCents = Math.round(quantity * unitPriceCents);
    const lineDiscountCents = Math.round(
      (lineGrossCents * lineDiscountPercent) / 100
    );
    const lineHtAfterLineDiscountCents = lineGrossCents - lineDiscountCents;

    return {
      serviceId: item.serviceId && item.serviceId > 0 ? item.serviceId : null,
      categoryName:
        item.categoryName && item.categoryName.trim().length > 0
          ? item.categoryName.trim()
          : null,
      label,
      description:
        item.description && item.description.trim().length > 0
          ? item.description.trim()
          : null,
      quantity,
      unitLabel:
        item.unitLabel && item.unitLabel.trim().length > 0
          ? item.unitLabel.trim()
          : 'Forfait',
      pricingMode: item.pricingMode || 'MANUAL',
      unitPrice,
      discountPercent: lineDiscountPercent,
      tvaRate,
      isTvaExempt,
      lineHtBeforeDiscountCents: lineGrossCents,
      lineDiscountCents,
      lineHtAfterLineDiscountCents,
      lineTaxableHtCents: lineHtAfterLineDiscountCents,
      lineTvaCents: 0,
      lineTtcCents: 0,
      sortOrder: index + 1,
    };
  });

  const grossLinesCents = preliminaryLines.reduce(
    (sum, l) => sum + l.lineHtBeforeDiscountCents,
    0
  );
  const lineDiscountsTotalCents = preliminaryLines.reduce(
    (sum, l) => sum + l.lineDiscountCents,
    0
  );
  const linesAfterLineDiscountCents = grossLinesCents - lineDiscountsTotalCents;

  const globalDiscountCents = Math.round(
    (linesAfterLineDiscountCents * globalDiscountPercent) / 100
  );

  // Proportionally allocate global discount to lines so per-line TVA matches global taxable base exactly
  if (globalDiscountCents > 0 && linesAfterLineDiscountCents > 0) {
    let allocated = 0;
    let largestIdx = 0;
    preliminaryLines.forEach((line, idx) => {
      if (
        line.lineHtAfterLineDiscountCents >
        preliminaryLines[largestIdx].lineHtAfterLineDiscountCents
      ) {
        largestIdx = idx;
      }
      const share = Math.floor(
        (line.lineHtAfterLineDiscountCents * globalDiscountCents) /
          linesAfterLineDiscountCents
      );
      line.lineTaxableHtCents = line.lineHtAfterLineDiscountCents - share;
      allocated += share;
    });
    const remainder = globalDiscountCents - allocated;
    if (remainder !== 0) {
      preliminaryLines[largestIdx].lineTaxableHtCents = Math.max(
        0,
        preliminaryLines[largestIdx].lineTaxableHtCents - remainder
      );
    }
  }

  let linesTvaCents = 0;
  let linesTaxableCents = 0;
  for (const line of preliminaryLines) {
    line.lineTvaCents = line.isTvaExempt
      ? 0
      : Math.round((line.lineTaxableHtCents * line.tvaRate) / 100);
    line.lineTtcCents = line.lineTaxableHtCents + line.lineTvaCents;
    linesTaxableCents += line.lineTaxableHtCents;
    linesTvaCents += line.lineTvaCents;
  }

  const additionalFeesCents = amountToCents(additionalFees);
  const additionalFeesTvaCents = additionalFeesIsTvaExempt
    ? 0
    : Math.round((additionalFeesCents * additionalFeesTvaRate) / 100);

  const subtotalHtCents = grossLinesCents + additionalFeesCents;
  const totalDiscountCents = lineDiscountsTotalCents + globalDiscountCents;
  const taxableBaseCents = linesTaxableCents + additionalFeesCents;
  const totalTvaCents = linesTvaCents + additionalFeesTvaCents;
  const totalTtcCents = taxableBaseCents + totalTvaCents;

  const effectiveTvaRate =
    taxableBaseCents > 0
      ? Math.round(((totalTvaCents * 100) / taxableBaseCents) * 100) / 100
      : 0;

  return {
    lines: preliminaryLines,
    globalDiscountPercent,
    subtotalHtCents,
    totalDiscountCents,
    taxableBaseCents,
    additionalFeesCents,
    additionalFeesTvaRate,
    additionalFeesIsTvaExempt,
    additionalFeesTvaCents,
    totalTvaCents,
    totalTtcCents,
    effectiveTvaRate,
  };
}

export function syncExpiredQuotations(): number {
  const db = getDb();
  const today = getCasablancaToday();
  const res = db
    .prepare(
      `UPDATE quotations
       SET status = 'Expiré',
           updated_at = datetime('now')
       WHERE status = 'Envoyé'
         AND valid_until IS NOT NULL
         AND trim(valid_until) != ''
         AND valid_until < ?`
    )
    .run(today);
  return res.changes;
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function generateNextQuotationReference(issueDate: string): string {
  const db = getDb();
  const settings = getBusinessSettings();
  const prefix = settings.quotationPrefix || 'DEV';
  const year = Number(issueDate.slice(0, 4)) || new Date().getUTCFullYear();

  const seqRow = db
    .prepare('SELECT last_number FROM quotation_sequences WHERE year = ?')
    .get(year) as { last_number: number } | undefined;

  const pattern = `${prefix}-${year}-%`;
  const existingRefs = db
    .prepare('SELECT reference FROM quotations WHERE reference LIKE ?')
    .all(pattern) as Array<{ reference: string }>;

  let maxExisting = seqRow?.last_number ?? 0;
  for (const r of existingRefs) {
    const parts = r.reference.split('-');
    const tail = Number(parts[parts.length - 1]);
    if (Number.isInteger(tail) && tail > maxExisting) {
      maxExisting = tail;
    }
  }

  const nextNum = maxExisting + 1;
  db.prepare(
    `INSERT INTO quotation_sequences (year, last_number)
     VALUES (?, ?)
     ON CONFLICT(year) DO UPDATE SET last_number = excluded.last_number`
  ).run(year, nextNum);

  return `${prefix}-${year}-${String(nextNum).padStart(4, '0')}`;
}

function buildClientSnapshotFromCompanyRow(c: {
  company_name: string;
  legal_form: string;
  if_number: string;
  ice_number: string | null;
  rc_number: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
}): ClientSnapshot {
  return {
    companyName: c.company_name,
    legalForm: c.legal_form,
    ifNumber: c.if_number,
    iceNumber: c.ice_number,
    rcNumber: c.rc_number,
    address: c.address,
    city: c.city,
    phone: c.phone,
    email: c.email,
  };
}

function mapQuotationRow(
  row: any,
  items?: QuotationItemDto[]
): QuotationDto {
  let snapshot: ClientSnapshot;
  if (row.client_snapshot_json) {
    try {
      snapshot = JSON.parse(row.client_snapshot_json) as ClientSnapshot;
    } catch {
      snapshot = buildClientSnapshotFromCompanyRow(row);
    }
  } else {
    snapshot = buildClientSnapshotFromCompanyRow(row);
  }

  return {
    id: Number(row.id),
    reference: row.reference,
    companyId: Number(row.company_id),
    companyName: snapshot.companyName || row.company_name,
    companyIf: snapshot.ifNumber || row.if_number,
    status: row.status,
    issueDate: row.issue_date,
    validUntil: row.valid_until,
    discountPercent: Number(row.discount_percent ?? 0),
    discountAmount: Number(row.discount_amount ?? 0),
    subtotalHt: Number(row.subtotal_ht ?? 0),
    taxableBase: Number(row.taxable_base ?? row.subtotal_ht ?? 0),
    additionalFees: Number(row.additional_fees ?? 0),
    additionalFeesTvaRate: Number(row.additional_fees_tva_rate ?? 20),
    additionalFeesIsTvaExempt: Number(row.additional_fees_is_tva_exempt) === 1,
    additionalFeesLabel: row.additional_fees_label ?? null,
    tvaRate: Number(row.tva_rate ?? 0),
    tvaAmount: Number(row.tva_amount ?? 0),
    totalTtc: Number(row.total_ttc ?? 0),
    paymentTerms: row.payment_terms ?? null,
    conditions: row.conditions ?? null,
    notes: row.notes ?? null,
    clientSnapshot: snapshot,
    linkedInvoice: row.linked_invoice_id
      ? {
          id: Number(row.linked_invoice_id),
          reference: String(row.linked_invoice_reference),
          status: String(row.linked_invoice_status),
          totalTtc: centsToAmount(Number(row.linked_invoice_total_ttc_cents || 0)),
          issueDate: String(row.linked_invoice_issue_date),
        }
      : null,
    decisionStatus: row.decision_status ?? null,
    decisionAt: row.decision_at ?? null,
    decisionByCompanyId:
      row.decision_by_company_id !== null && row.decision_by_company_id !== undefined
        ? Number(row.decision_by_company_id)
        : null,
    createdByAdminId:
      row.created_by_admin_id !== null && row.created_by_admin_id !== undefined
        ? Number(row.created_by_admin_id)
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(items ? { items } : {}),
  };
}

function mapQuotationItemRow(row: any): QuotationItemDto {
  return {
    id: Number(row.id),
    quotationId: Number(row.quotation_id),
    serviceId:
      row.service_id !== null && row.service_id !== undefined
        ? Number(row.service_id)
        : null,
    categoryName: row.category_name ?? null,
    label: row.label,
    description: row.description ?? null,
    quantity: Number(row.quantity ?? 1),
    unitLabel: row.unit_label || 'Forfait',
    pricingMode: row.pricing_mode || 'MANUAL',
    unitPrice: Number(row.unit_price ?? 0),
    discountPercent: Number(row.discount_percent ?? 0),
    tvaRate: Number(row.tva_rate ?? 0),
    isTvaExempt: Number(row.is_tva_exempt) === 1,
    lineHtBeforeDiscount: Number(row.line_ht_before_discount ?? row.line_total ?? 0),
    lineDiscountAmount: Number(row.line_discount_amount ?? 0),
    lineHt: Number(row.line_ht ?? row.line_total ?? 0),
    lineTvaAmount: Number(row.line_tva_amount ?? 0),
    lineTtc: Number(row.line_ttc ?? row.line_total ?? 0),
    sortOrder: Number(row.sort_order ?? 0),
  };
}

function loadQuotationItems(quotationId: number): QuotationItemDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, quotation_id, service_id, category_name, label, description,
              quantity, unit_label, pricing_mode, unit_price, discount_percent,
              tva_rate, is_tva_exempt, line_ht_before_discount, line_discount_amount,
              line_ht, line_tva_amount, line_ttc, line_total, sort_order
       FROM quotation_items
       WHERE quotation_id = ?
       ORDER BY sort_order ASC, id ASC`
    )
    .all(quotationId) as Array<any>;

  return rows.map(mapQuotationItemRow);
}

export function listAdminQuotations(
  params: ListQuotationsParams
): ListQuotationsResult {
  syncExpiredQuotations();
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 15)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.companyId && params.companyId > 0) {
    where.push('q.company_id = ?');
    sqlParams.push(params.companyId);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('q.status = ?');
    sqlParams.push(params.status);
  }

  if (params.dateFrom) {
    where.push('date(q.issue_date) >= date(?)');
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo) {
    where.push('date(q.issue_date) <= date(?)');
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(q.reference LIKE ? OR c.company_name LIKE ? OR c.if_number LIKE ?)`
    );
    sqlParams.push(pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM quotations q
       INNER JOIN companies c ON c.id = q.company_id
       ${whereSql}`
    )
    .get(...sqlParams) as { total: number };

  const rows = db
    .prepare(
      `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
              c.rc_number, c.address, c.city, c.phone, c.email,
              inv.id AS linked_invoice_id,
              inv.reference AS linked_invoice_reference,
              inv.status AS linked_invoice_status,
              inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
              inv.issue_date AS linked_invoice_issue_date
       FROM quotations q
       INNER JOIN companies c ON c.id = q.company_id
       LEFT JOIN invoices inv ON inv.quotation_id = q.id
       ${whereSql}
       ORDER BY q.issue_date DESC, q.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, pageSize, offset) as Array<any>;

  const total = totalRow.total ?? 0;

  return {
    items: rows.map((r) => mapQuotationRow(r)),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export function listClientQuotations(
  companyId: number,
  params: Omit<ListQuotationsParams, 'companyId'>
): ListQuotationsResult {
  syncExpiredQuotations();
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 20)));
  const offset = (page - 1) * pageSize;

  const where: string[] = ['q.company_id = ?'];
  const sqlParams: Array<string | number> = [companyId];

  if (params.status && params.status !== 'ALL') {
    where.push('q.status = ?');
    sqlParams.push(params.status);
  }

  if (params.dateFrom) {
    where.push('date(q.issue_date) >= date(?)');
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo) {
    where.push('date(q.issue_date) <= date(?)');
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(`(q.reference LIKE ? OR COALESCE(q.notes, '') LIKE ?)`);
    sqlParams.push(pattern, pattern);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;

  const totalRow = db
    .prepare(`SELECT COUNT(*) as total FROM quotations q ${whereSql}`)
    .get(...sqlParams) as { total: number };

  const rows = db
    .prepare(
      `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
              c.rc_number, c.address, c.city, c.phone, c.email,
              inv.id AS linked_invoice_id,
              inv.reference AS linked_invoice_reference,
              inv.status AS linked_invoice_status,
              inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
              inv.issue_date AS linked_invoice_issue_date
       FROM quotations q
       INNER JOIN companies c ON c.id = q.company_id
       LEFT JOIN invoices inv ON inv.quotation_id = q.id AND inv.status != 'Brouillon'
       ${whereSql}
       ORDER BY q.issue_date DESC, q.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, pageSize, offset) as Array<any>;

  const total = totalRow.total ?? 0;

  return {
    items: rows.map((r) => mapQuotationRow(r)),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export function getAdminQuotationById(quotationId: number): QuotationDto {
  syncExpiredQuotations();
  const db = getDb();
  const row = db
    .prepare(
      `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
              c.rc_number, c.address, c.city, c.phone, c.email,
              inv.id AS linked_invoice_id,
              inv.reference AS linked_invoice_reference,
              inv.status AS linked_invoice_status,
              inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
              inv.issue_date AS linked_invoice_issue_date
       FROM quotations q
       INNER JOIN companies c ON c.id = q.company_id
       LEFT JOIN invoices inv ON inv.quotation_id = q.id
       WHERE q.id = ?`
    )
    .get(quotationId) as any;

  if (!row) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  return mapQuotationRow(row, loadQuotationItems(quotationId));
}

export function getClientQuotationById(
  companyId: number,
  quotationId: number
): QuotationDto {
  syncExpiredQuotations();
  const db = getDb();
  const row = db
    .prepare(
      `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
              c.rc_number, c.address, c.city, c.phone, c.email,
              inv.id AS linked_invoice_id,
              inv.reference AS linked_invoice_reference,
              inv.status AS linked_invoice_status,
              inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
              inv.issue_date AS linked_invoice_issue_date
       FROM quotations q
       INNER JOIN companies c ON c.id = q.company_id
       LEFT JOIN invoices inv ON inv.quotation_id = q.id AND inv.status != 'Brouillon'
       WHERE q.id = ?`
    )
    .get(quotationId) as any;

  if (!row) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  if (row.company_id !== companyId) {
    throw new QuotationServiceError(
      'Accès refusé : ce devis appartient à une autre entreprise.',
      403
    );
  }

  return mapQuotationRow(row, loadQuotationItems(quotationId));
}

function validateAndHydrateLineServices(
  items: QuotationItemInput[]
): QuotationItemInput[] {
  const db = getDb();
  const findService = db.prepare(
    `SELECT s.id, s.pricing_mode, s.unit_label, c.name as category_name
     FROM service_catalog s
     LEFT JOIN service_categories c ON c.id = s.category_id
     WHERE s.id = ?`
  );

  return items.map((item) => {
    if (!item.serviceId) {
      return {
        ...item,
        categoryName: item.categoryName || 'Prestation personnalisée',
      };
    }

    const svc = findService.get(item.serviceId) as
      | {
          id: number;
          pricing_mode: PricingMode;
          unit_label: string | null;
          category_name: string | null;
        }
      | undefined;

    if (!svc) {
      throw new QuotationServiceError(
        `Prestation catalogue #${item.serviceId} introuvable.`,
        404
      );
    }

    return {
      ...item,
      categoryName: item.categoryName || svc.category_name || null,
      unitLabel: item.unitLabel || svc.unit_label || 'Forfait',
      pricingMode: item.pricingMode || svc.pricing_mode,
    };
  });
}

function insertQuotationItems(
  quotationId: number,
  computed: ComputedQuotationTotals
): void {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO quotation_items (
      quotation_id, service_id, category_name, label, description,
      quantity, unit_label, pricing_mode, unit_price, discount_percent,
      tva_rate, is_tva_exempt, line_ht_before_discount, line_discount_amount,
      line_ht, line_tva_amount, line_ttc, line_total, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const line of computed.lines) {
    const lineHtAmount = centsToAmount(line.lineTaxableHtCents);
    stmt.run(
      quotationId,
      line.serviceId,
      line.categoryName,
      line.label,
      line.description,
      line.quantity,
      line.unitLabel,
      line.pricingMode,
      line.unitPrice,
      line.discountPercent,
      line.tvaRate,
      line.isTvaExempt ? 1 : 0,
      centsToAmount(line.lineHtBeforeDiscountCents),
      centsToAmount(line.lineDiscountCents),
      lineHtAmount,
      centsToAmount(line.lineTvaCents),
      centsToAmount(line.lineTtcCents),
      lineHtAmount,
      line.sortOrder
    );
  }
}

export function createQuotation(params: {
  companyId: number;
  issueDate?: string;
  validUntil?: string | null;
  status?: 'Brouillon' | 'Envoyé';
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
  additionalFeesLabel?: string | null;
  paymentTerms?: string | null;
  conditions?: string | null;
  notes?: string | null;
  items: QuotationItemInput[];
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): QuotationDto {
  const db = getDb();
  const settings = getBusinessSettings();

  const company = db
    .prepare(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number,
              address, city, phone, email, is_archived
       FROM companies
       WHERE id = ?`
    )
    .get(params.companyId) as any;

  if (!company) {
    throw new QuotationServiceError('Entreprise cliente introuvable.', 404);
  }
  if (company.is_archived === 1) {
    throw new QuotationServiceError(
      'Impossible de créer un devis pour une entreprise archivée.',
      400
    );
  }

  const issueDate =
    params.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(params.issueDate)
      ? params.issueDate
      : getCasablancaToday();

  const validUntil =
    params.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(params.validUntil)
      ? params.validUntil
      : addDaysToIsoDate(issueDate, settings.quotationValidityDays || 30);

  if (validUntil < issueDate) {
    throw new QuotationServiceError(
      "La date de validité ne peut pas être antérieure à la date d'émission.",
      400
    );
  }

  const hydratedItems = validateAndHydrateLineServices(params.items);
  const computed = calculateQuotationTotals({
    items: hydratedItems,
    discountPercent: params.discountPercent,
    additionalFees: params.additionalFees,
    additionalFeesTvaRate: params.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: params.additionalFeesIsTvaExempt,
  });

  const clientSnapshot = buildClientSnapshotFromCompanyRow(company);
  const initialStatus = params.status === 'Envoyé' ? 'Envoyé' : 'Brouillon';

  const clean = (v: string | null | undefined): string | null =>
    v && v.trim().length > 0 ? v.trim() : null;

  const createdId = db.transaction(() => {
    const reference = generateNextQuotationReference(issueDate);

    const res = db
      .prepare(
        `INSERT INTO quotations (
          reference, company_id, status, issue_date, valid_until,
          discount_percent, discount_amount, subtotal_ht, taxable_base,
          additional_fees, additional_fees_tva_rate, additional_fees_is_tva_exempt,
          additional_fees_label, tva_rate, tva_amount, total_ttc,
          payment_terms, conditions, notes, client_snapshot_json, created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        reference,
        params.companyId,
        initialStatus,
        issueDate,
        validUntil,
        computed.globalDiscountPercent,
        centsToAmount(computed.totalDiscountCents),
        centsToAmount(computed.subtotalHtCents),
        centsToAmount(computed.taxableBaseCents),
        centsToAmount(computed.additionalFeesCents),
        computed.additionalFeesTvaRate,
        computed.additionalFeesIsTvaExempt ? 1 : 0,
        clean(params.additionalFeesLabel),
        computed.effectiveTvaRate,
        centsToAmount(computed.totalTvaCents),
        centsToAmount(computed.totalTtcCents),
        clean(params.paymentTerms) ?? settings.defaultPaymentTerms,
        clean(params.conditions) ?? settings.defaultConditions,
        clean(params.notes),
        JSON.stringify(clientSnapshot),
        params.actorId
      );

    const quotationId = Number(res.lastInsertRowid);
    insertQuotationItems(quotationId, computed);
    return quotationId;
  })();

  const created = getAdminQuotationById(createdId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'QUOTATION_CREATE',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      quotationId: created.id,
      reference: created.reference,
      totalTtc: created.totalTtc,
      status: created.status,
    },
    ipAddress: params.ipAddress,
  });

  if (created.status === 'Envoyé') {
    createNotification({
      recipientRole: 'CLIENT',
      companyId: created.companyId,
      notificationType: 'QUOTATION_SENT',
      eventKey: `QUOTATION:${created.id}:QUOTATION_SENT:CLIENT:CREATE`,
      severity: 'INFO',
      title: `Nouveau devis reçu : ${created.reference}`,
      message: `Votre cabinet vous a transmis le devis ${created.reference} d’un montant de ${created.totalTtc.toFixed(2)} MAD TTC.`,
    });
  }

  return created;
}

export function updateQuotation(params: {
  quotationId: number;
  companyId: number;
  issueDate: string;
  validUntil?: string | null;
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
  additionalFeesLabel?: string | null;
  paymentTerms?: string | null;
  conditions?: string | null;
  notes?: string | null;
  items: QuotationItemInput[];
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): QuotationDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, reference, status FROM quotations WHERE id = ?')
    .get(params.quotationId) as
    | { id: number; reference: string; status: QuotationStatus }
    | undefined;

  if (!existing) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  if (existing.status !== 'Brouillon') {
    throw new QuotationServiceError(
      'Seuls les devis au statut Brouillon peuvent être modifiés. Dupliquez le devis pour établir une nouvelle proposition.',
      409
    );
  }

  const company = db
    .prepare(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number,
              address, city, phone, email, is_archived
       FROM companies
       WHERE id = ?`
    )
    .get(params.companyId) as any;

  if (!company) {
    throw new QuotationServiceError('Entreprise cliente introuvable.', 404);
  }

  const validUntil =
    params.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(params.validUntil)
      ? params.validUntil
      : null;

  if (validUntil && validUntil < params.issueDate) {
    throw new QuotationServiceError(
      "La date de validité ne peut pas être antérieure à la date d'émission.",
      400
    );
  }

  const hydratedItems = validateAndHydrateLineServices(params.items);
  const computed = calculateQuotationTotals({
    items: hydratedItems,
    discountPercent: params.discountPercent,
    additionalFees: params.additionalFees,
    additionalFeesTvaRate: params.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: params.additionalFeesIsTvaExempt,
  });

  const clientSnapshot = buildClientSnapshotFromCompanyRow(company);
  const clean = (v: string | null | undefined): string | null =>
    v && v.trim().length > 0 ? v.trim() : null;

  db.transaction(() => {
    db.prepare(
      `UPDATE quotations
       SET company_id = ?,
           issue_date = ?,
           valid_until = ?,
           discount_percent = ?,
           discount_amount = ?,
           subtotal_ht = ?,
           taxable_base = ?,
           additional_fees = ?,
           additional_fees_tva_rate = ?,
           additional_fees_is_tva_exempt = ?,
           additional_fees_label = ?,
           tva_rate = ?,
           tva_amount = ?,
           total_ttc = ?,
           payment_terms = ?,
           conditions = ?,
           notes = ?,
           client_snapshot_json = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.companyId,
      params.issueDate,
      validUntil,
      computed.globalDiscountPercent,
      centsToAmount(computed.totalDiscountCents),
      centsToAmount(computed.subtotalHtCents),
      centsToAmount(computed.taxableBaseCents),
      centsToAmount(computed.additionalFeesCents),
      computed.additionalFeesTvaRate,
      computed.additionalFeesIsTvaExempt ? 1 : 0,
      clean(params.additionalFeesLabel),
      computed.effectiveTvaRate,
      centsToAmount(computed.totalTvaCents),
      centsToAmount(computed.totalTtcCents),
      clean(params.paymentTerms),
      clean(params.conditions),
      clean(params.notes),
      JSON.stringify(clientSnapshot),
      params.quotationId
    );

    db.prepare('DELETE FROM quotation_items WHERE quotation_id = ?').run(
      params.quotationId
    );
    insertQuotationItems(params.quotationId, computed);
  })();

  const updated = getAdminQuotationById(params.quotationId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'QUOTATION_UPDATE',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      quotationId: updated.id,
      reference: updated.reference,
      totalTtc: updated.totalTtc,
    },
    ipAddress: params.ipAddress,
  });

  return updated;
}

export function changeQuotationStatus(params: {
  quotationId: number;
  status: QuotationStatus;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): QuotationDto {
  const db = getDb();
  const existing = db
    .prepare(
      'SELECT id, company_id, reference, status, total_ttc FROM quotations WHERE id = ?'
    )
    .get(params.quotationId) as
    | {
        id: number;
        company_id: number;
        reference: string;
        status: QuotationStatus;
        total_ttc: number;
      }
    | undefined;

  if (!existing) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  if (params.status === 'Brouillon' && existing.status !== 'Brouillon') {
    const linkedInvoice = db
      .prepare('SELECT id, reference FROM invoices WHERE quotation_id = ? LIMIT 1')
      .get(params.quotationId) as { id: number; reference: string } | undefined;
    if (linkedInvoice) {
      throw new QuotationServiceError(
        `Impossible de repasser en Brouillon : ce devis est déjà lié à la facture ${linkedInvoice.reference}.`,
        409
      );
    }
  }

  db.prepare(
    `UPDATE quotations
     SET status = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(params.status, params.quotationId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'QUOTATION_STATUS_CHANGE',
    targetType: 'company',
    targetId: existing.company_id,
    details: {
      quotationId: existing.id,
      reference: existing.reference,
      previousStatus: existing.status,
      newStatus: params.status,
    },
    ipAddress: params.ipAddress,
  });

  if (existing.status !== params.status) {
    if (params.status === 'Envoyé') {
      createNotification({
        recipientRole: 'CLIENT',
        companyId: existing.company_id,
        notificationType: 'QUOTATION_SENT',
        eventKey: `QUOTATION:${existing.id}:QUOTATION_SENT:CLIENT:STATUS`,
        severity: 'INFO',
        title: `Nouveau devis reçu : ${existing.reference}`,
        message: `Votre cabinet vous a transmis le devis ${existing.reference} d’un montant de ${Number(existing.total_ttc).toFixed(2)} MAD TTC.`,
      });
    } else if (params.status === 'Accepté' || params.status === 'Refusé') {
      const notifType =
        params.status === 'Accepté'
          ? 'QUOTATION_ACCEPTED'
          : 'QUOTATION_REJECTED';
      createNotification({
        recipientRole: 'CLIENT',
        companyId: existing.company_id,
        notificationType: notifType,
        eventKey: `QUOTATION:${existing.id}:${notifType}:CLIENT:STATUS`,
        severity: params.status === 'Accepté' ? 'INFO' : 'WARNING',
        title: `Devis ${existing.reference} ${params.status === 'Accepté' ? 'accepté' : 'refusé'}`,
        message: `Le statut de votre devis ${existing.reference} a été mis à jour : ${params.status}.`,
      });
    }
  }

  return getAdminQuotationById(params.quotationId);
}

export function decideClientQuotation(params: {
  companyId: number;
  quotationId: number;
  decision: 'Accepté' | 'Refusé';
  actorLabel: string;
  ipAddress: string | null;
}): QuotationDto {
  syncExpiredQuotations();
  const db = getDb();

  db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT q.id, q.company_id, q.reference, q.status, q.total_ttc,
                c.company_name
         FROM quotations q
         INNER JOIN companies c ON c.id = q.company_id
         WHERE q.id = ?`
      )
      .get(params.quotationId) as
      | {
          id: number;
          company_id: number;
          reference: string;
          status: QuotationStatus;
          total_ttc: number;
          company_name: string;
        }
      | undefined;

    if (!existing) {
      throw new QuotationServiceError('Devis introuvable.', 404);
    }

    if (existing.company_id !== params.companyId) {
      throw new QuotationServiceError(
        'Accès refusé : ce devis appartient à une autre entreprise.',
        403
      );
    }

    if (existing.status !== 'Envoyé') {
      throw new QuotationServiceError(
        `Ce devis ne peut plus être modifié car son statut actuel est « ${existing.status} ».`,
        409
      );
    }

    const updateRes = db
      .prepare(
        `UPDATE quotations
         SET status = ?,
             decision_status = ?,
             decision_at = datetime('now'),
             decision_by_company_id = ?,
             updated_at = datetime('now')
         WHERE id = ? AND company_id = ? AND status = 'Envoyé'`
      )
      .run(
        params.decision,
        params.decision,
        params.companyId,
        params.quotationId,
        params.companyId
      );

    if (updateRes.changes !== 1) {
      throw new QuotationServiceError(
        'Impossible d’enregistrer la décision sur ce devis.',
        409
      );
    }

    const isAccepted = params.decision === 'Accepté';
    const notificationType = isAccepted
      ? 'QUOTATION_ACCEPTED'
      : 'QUOTATION_REJECTED';

    recordAuditLog({
      actorRole: 'CLIENT',
      actorId: params.companyId,
      actorLabel: params.actorLabel,
      action: isAccepted
        ? 'QUOTATION_CLIENT_ACCEPT'
        : 'QUOTATION_CLIENT_REJECT',
      targetType: 'company',
      targetId: params.companyId,
      details: {
        quotationId: existing.id,
        reference: existing.reference,
        previousStatus: existing.status,
        decision: params.decision,
      },
      ipAddress: params.ipAddress,
    });

    createNotification({
      recipientRole: 'ADMIN',
      companyId: existing.company_id,
      notificationType,
      eventKey: `QUOTATION:${existing.id}:${notificationType}:ADMIN:DECISION`,
      severity: isAccepted ? 'INFO' : 'WARNING',
      title: `Devis ${existing.reference} ${isAccepted ? 'accepté' : 'refusé'} par ${existing.company_name}`,
      message: `Le client ${existing.company_name} a ${isAccepted ? 'accepté' : 'refusé'} le devis ${existing.reference} (${Number(existing.total_ttc).toFixed(2)} MAD TTC).`,
    });

    createNotification({
      recipientRole: 'CLIENT',
      companyId: existing.company_id,
      notificationType,
      eventKey: `QUOTATION:${existing.id}:${notificationType}:CLIENT:DECISION`,
      severity: 'INFO',
      title: `Décision enregistrée : Devis ${existing.reference}`,
      message: `Vous avez ${isAccepted ? 'accepté' : 'refusé'} le devis ${existing.reference}. Votre cabinet en a été notifié.`,
    });
  })();

  return getClientQuotationById(params.companyId, params.quotationId);
}

export function duplicateQuotation(params: {
  quotationId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): QuotationDto {
  const source = getAdminQuotationById(params.quotationId);
  const settings = getBusinessSettings();
  const today = getCasablancaToday();
  const validUntil = addDaysToIsoDate(today, settings.quotationValidityDays || 30);

  const created = createQuotation({
    companyId: source.companyId,
    issueDate: today,
    validUntil,
    status: 'Brouillon',
    discountPercent: source.discountPercent,
    additionalFees: source.additionalFees,
    additionalFeesTvaRate: source.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: source.additionalFeesIsTvaExempt,
    additionalFeesLabel: source.additionalFeesLabel,
    paymentTerms: source.paymentTerms,
    conditions: source.conditions,
    notes: source.notes,
    items: (source.items || []).map((it) => ({
      serviceId: it.serviceId,
      categoryName: it.categoryName,
      label: it.label,
      description: it.description,
      quantity: it.quantity,
      unitLabel: it.unitLabel,
      pricingMode: it.pricingMode,
      unitPrice: it.unitPrice,
      discountPercent: it.discountPercent,
      tvaRate: it.tvaRate,
      isTvaExempt: it.isTvaExempt,
    })),
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'QUOTATION_DUPLICATE',
    targetType: 'company',
    targetId: created.companyId,
    details: {
      sourceReference: source.reference,
      newReference: created.reference,
      quotationId: created.id,
    },
    ipAddress: params.ipAddress,
  });

  return created;
}

export function deleteDraftQuotation(params: {
  quotationId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { deletedId: number; reference: string } {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_id, reference, status FROM quotations WHERE id = ?')
    .get(params.quotationId) as
    | { id: number; company_id: number; reference: string; status: QuotationStatus }
    | undefined;

  if (!existing) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  if (existing.status !== 'Brouillon') {
    throw new QuotationServiceError(
      'Seuls les devis au statut Brouillon peuvent être supprimés.',
      409
    );
  }

  const linkedInvoice = db
    .prepare('SELECT id, reference FROM invoices WHERE quotation_id = ? LIMIT 1')
    .get(params.quotationId) as { id: number; reference: string } | undefined;

  if (linkedInvoice) {
    throw new QuotationServiceError(
      `Suppression impossible : ce devis est lié à la facture ${linkedInvoice.reference}.`,
      409
    );
  }

  db.transaction(() => {
    db.prepare('DELETE FROM quotation_items WHERE quotation_id = ?').run(
      params.quotationId
    );
    const deleteResult = db
      .prepare("DELETE FROM quotations WHERE id = ? AND status = 'Brouillon'")
      .run(params.quotationId);

    if (deleteResult.changes !== 1) {
      throw new QuotationServiceError(
        'La suppression du devis a échoué : aucun enregistrement supprimé.',
        409
      );
    }

    const stillPresent = db
      .prepare('SELECT id FROM quotations WHERE id = ?')
      .get(params.quotationId);
    if (stillPresent) {
      throw new QuotationServiceError(
        'La suppression du devis n’a pas pu être confirmée en base de données.',
        500
      );
    }
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'QUOTATION_DELETE',
    targetType: 'company',
    targetId: existing.company_id,
    details: {
      quotationId: existing.id,
      reference: existing.reference,
    },
    ipAddress: params.ipAddress,
  });

  return {
    deletedId: existing.id,
    reference: existing.reference,
  };
}

export async function syncExpiredQuotationsAsync(
  queryable?: DbQueryable
): Promise<number> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const today = getCasablancaToday();
  const res = await executor.execute(
    `UPDATE quotations
     SET status = 'Expiré',
         updated_at = CURRENT_TIMESTAMP
     WHERE status = 'Envoyé'
       AND valid_until IS NOT NULL
       AND trim(valid_until) != ''
       AND valid_until < ?`,
    [today]
  );
  return res.rowCount;
}

async function generateNextQuotationReferenceAsync(
  issueDate: string,
  quotationPrefix: string,
  tx: DbQueryable
): Promise<string> {
  const prefix = quotationPrefix || 'DEV';
  const year = Number(issueDate.slice(0, 4)) || new Date().getUTCFullYear();

  await tx.execute(
    'INSERT INTO quotation_sequences (year, last_number) VALUES (?, 0) ON CONFLICT (year) DO NOTHING',
    [year]
  );
  const updatedSeq = await tx.queryOne<{ last_number: number | string }>(
    'UPDATE quotation_sequences SET last_number = last_number + 1 WHERE year = ? RETURNING last_number',
    [year]
  );
  let nextNum = Number(updatedSeq?.last_number || 1);

  const pattern = `${prefix}-${year}-%`;
  const existingRefs = await tx.queryAll<{ reference: string }>(
    'SELECT reference FROM quotations WHERE reference LIKE ?',
    [pattern]
  );

  let maxExisting = nextNum - 1;
  for (const r of existingRefs) {
    const parts = r.reference.split('-');
    const tail = Number(parts[parts.length - 1]);
    if (Number.isInteger(tail) && tail > maxExisting) {
      maxExisting = tail;
    }
  }

  if (maxExisting >= nextNum) {
    nextNum = maxExisting + 1;
    await tx.execute(
      'UPDATE quotation_sequences SET last_number = ? WHERE year = ?',
      [nextNum, year]
    );
  }

  return `${prefix}-${year}-${String(nextNum).padStart(4, '0')}`;
}

async function loadQuotationItemsAsync(
  quotationId: number,
  executor: DbQueryable
): Promise<QuotationItemDto[]> {
  const rows = await executor.queryAll<any>(
    `SELECT id, quotation_id, service_id, category_name, label, description,
            quantity, unit_label, pricing_mode, unit_price, discount_percent,
            tva_rate, is_tva_exempt, line_ht_before_discount, line_discount_amount,
            line_ht, line_tva_amount, line_ttc, line_total, sort_order
     FROM quotation_items
     WHERE quotation_id = ?
     ORDER BY sort_order ASC, id ASC`,
    [quotationId]
  );

  return rows.map(mapQuotationItemRow);
}

export async function listAdminQuotationsAsync(
  params: ListQuotationsParams
): Promise<ListQuotationsResult> {
  await syncExpiredQuotationsAsync();
  const db = await getAsyncDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 15)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.companyId && params.companyId > 0) {
    where.push('q.company_id = ?');
    sqlParams.push(params.companyId);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('q.status = ?');
    sqlParams.push(params.status);
  }

  if (params.dateFrom) {
    where.push(
      `${sqlDateOnlyExpr(db.engine, 'q.issue_date')} >= ${sqlDateOnlyExpr(db.engine, '?')}`
    );
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo) {
    where.push(
      `${sqlDateOnlyExpr(db.engine, 'q.issue_date')} <= ${sqlDateOnlyExpr(db.engine, '?')}`
    );
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(${sqlLowerLike('q.reference')} OR ${sqlLowerLike('c.company_name')} OR ${sqlLowerLike('c.if_number')})`
    );
    sqlParams.push(pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = await db.queryOne<{ total: number | string }>(
    `SELECT COUNT(*) as total
     FROM quotations q
     INNER JOIN companies c ON c.id = q.company_id
     ${whereSql}`,
    sqlParams
  );

  const rows = await db.queryAll<any>(
    `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
            c.rc_number, c.address, c.city, c.phone, c.email,
            inv.id AS linked_invoice_id,
            inv.reference AS linked_invoice_reference,
            inv.status AS linked_invoice_status,
            inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
            inv.issue_date AS linked_invoice_issue_date
     FROM quotations q
     INNER JOIN companies c ON c.id = q.company_id
     LEFT JOIN invoices inv ON inv.quotation_id = q.id
     ${whereSql}
     ORDER BY q.issue_date DESC, q.id DESC
     LIMIT ? OFFSET ?`,
    [...sqlParams, pageSize, offset]
  );

  const total = Number(totalRow?.total ?? 0);

  return {
    items: rows.map((r) => mapQuotationRow(r)),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function listClientQuotationsAsync(
  companyId: number,
  params: Omit<ListQuotationsParams, 'companyId'>
): Promise<ListQuotationsResult> {
  await syncExpiredQuotationsAsync();
  const db = await getAsyncDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 20)));
  const offset = (page - 1) * pageSize;

  const where: string[] = ['q.company_id = ?'];
  const sqlParams: Array<string | number> = [companyId];

  if (params.status && params.status !== 'ALL') {
    where.push('q.status = ?');
    sqlParams.push(params.status);
  }

  if (params.dateFrom) {
    where.push(
      `${sqlDateOnlyExpr(db.engine, 'q.issue_date')} >= ${sqlDateOnlyExpr(db.engine, '?')}`
    );
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo) {
    where.push(
      `${sqlDateOnlyExpr(db.engine, 'q.issue_date')} <= ${sqlDateOnlyExpr(db.engine, '?')}`
    );
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(${sqlLowerLike('q.reference')} OR ${sqlLowerLike("COALESCE(q.notes, '')")})`
    );
    sqlParams.push(pattern, pattern);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;

  const totalRow = await db.queryOne<{ total: number | string }>(
    `SELECT COUNT(*) as total FROM quotations q ${whereSql}`,
    sqlParams
  );

  const rows = await db.queryAll<any>(
    `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
            c.rc_number, c.address, c.city, c.phone, c.email,
            inv.id AS linked_invoice_id,
            inv.reference AS linked_invoice_reference,
            inv.status AS linked_invoice_status,
            inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
            inv.issue_date AS linked_invoice_issue_date
     FROM quotations q
     INNER JOIN companies c ON c.id = q.company_id
     LEFT JOIN invoices inv ON inv.quotation_id = q.id AND inv.status != 'Brouillon'
     ${whereSql}
     ORDER BY q.issue_date DESC, q.id DESC
     LIMIT ? OFFSET ?`,
    [...sqlParams, pageSize, offset]
  );

  const total = Number(totalRow?.total ?? 0);

  return {
    items: rows.map((r) => mapQuotationRow(r)),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function getAdminQuotationByIdAsync(
  quotationId: number,
  queryable?: DbQueryable
): Promise<QuotationDto> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  if (!queryable && !getActiveTransactionQueryable()) {
    await syncExpiredQuotationsAsync(executor);
  }
  const row = await executor.queryOne<any>(
    `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
            c.rc_number, c.address, c.city, c.phone, c.email,
            inv.id AS linked_invoice_id,
            inv.reference AS linked_invoice_reference,
            inv.status AS linked_invoice_status,
            inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
            inv.issue_date AS linked_invoice_issue_date
     FROM quotations q
     INNER JOIN companies c ON c.id = q.company_id
     LEFT JOIN invoices inv ON inv.quotation_id = q.id
     WHERE q.id = ?`,
    [quotationId]
  );

  if (!row) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  return mapQuotationRow(row, await loadQuotationItemsAsync(quotationId, executor));
}

export async function getClientQuotationByIdAsync(
  companyId: number,
  quotationId: number,
  queryable?: DbQueryable
): Promise<QuotationDto> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  if (!queryable && !getActiveTransactionQueryable()) {
    await syncExpiredQuotationsAsync(executor);
  }
  const row = await executor.queryOne<any>(
    `SELECT q.*, c.company_name, c.legal_form, c.if_number, c.ice_number,
            c.rc_number, c.address, c.city, c.phone, c.email,
            inv.id AS linked_invoice_id,
            inv.reference AS linked_invoice_reference,
            inv.status AS linked_invoice_status,
            inv.total_ttc_cents AS linked_invoice_total_ttc_cents,
            inv.issue_date AS linked_invoice_issue_date
     FROM quotations q
     INNER JOIN companies c ON c.id = q.company_id
     LEFT JOIN invoices inv ON inv.quotation_id = q.id AND inv.status != 'Brouillon'
     WHERE q.id = ?`,
    [quotationId]
  );

  if (!row) {
    throw new QuotationServiceError('Devis introuvable.', 404);
  }

  if (Number(row.company_id) !== companyId) {
    throw new QuotationServiceError(
      'Accès refusé : ce devis appartient à une autre entreprise.',
      403
    );
  }

  return mapQuotationRow(row, await loadQuotationItemsAsync(quotationId, executor));
}

async function validateAndHydrateLineServicesAsync(
  items: QuotationItemInput[],
  executor: DbQueryable
): Promise<QuotationItemInput[]> {
  const hydrated: QuotationItemInput[] = [];
  for (const item of items) {
    if (!item.serviceId) {
      hydrated.push({
        ...item,
        categoryName: item.categoryName || 'Prestation personnalisée',
      });
      continue;
    }

    const svc = await executor.queryOne<{
      id: number;
      pricing_mode: PricingMode;
      unit_label: string | null;
      category_name: string | null;
    }>(
      `SELECT s.id, s.pricing_mode, s.unit_label, c.name as category_name
       FROM service_catalog s
       LEFT JOIN service_categories c ON c.id = s.category_id
       WHERE s.id = ?`,
      [item.serviceId]
    );

    if (!svc) {
      throw new QuotationServiceError(
        `Prestation catalogue #${item.serviceId} introuvable.`,
        404
      );
    }

    hydrated.push({
      ...item,
      categoryName: item.categoryName || svc.category_name || null,
      unitLabel: item.unitLabel || svc.unit_label || 'Forfait',
      pricingMode: item.pricingMode || svc.pricing_mode,
    });
  }
  return hydrated;
}

async function insertQuotationItemsAsync(
  quotationId: number,
  computed: ComputedQuotationTotals,
  tx: DbQueryable
): Promise<void> {
  const sql = `INSERT INTO quotation_items (
    quotation_id, service_id, category_name, label, description,
    quantity, unit_label, pricing_mode, unit_price, discount_percent,
    tva_rate, is_tva_exempt, line_ht_before_discount, line_discount_amount,
    line_ht, line_tva_amount, line_ttc, line_total, sort_order
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  for (const line of computed.lines) {
    const lineHtAmount = centsToAmount(line.lineTaxableHtCents);
    await tx.execute(sql, [
      quotationId,
      line.serviceId,
      line.categoryName,
      line.label,
      line.description,
      line.quantity,
      line.unitLabel,
      line.pricingMode,
      line.unitPrice,
      line.discountPercent,
      line.tvaRate,
      line.isTvaExempt ? 1 : 0,
      centsToAmount(line.lineHtBeforeDiscountCents),
      centsToAmount(line.lineDiscountCents),
      lineHtAmount,
      centsToAmount(line.lineTvaCents),
      centsToAmount(line.lineTtcCents),
      lineHtAmount,
      line.sortOrder,
    ]);
  }
}

export async function createQuotationAsync(params: {
  companyId: number;
  issueDate?: string;
  validUntil?: string | null;
  status?: 'Brouillon' | 'Envoyé';
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
  additionalFeesLabel?: string | null;
  paymentTerms?: string | null;
  conditions?: string | null;
  notes?: string | null;
  items: QuotationItemInput[];
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<QuotationDto> {
  const db = await getAsyncDb();
  const settings = await getBusinessSettingsAsync();

  const issueDate =
    params.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(params.issueDate)
      ? params.issueDate
      : getCasablancaToday();

  const validUntil =
    params.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(params.validUntil)
      ? params.validUntil
      : addDaysToIsoDate(issueDate, settings.quotationValidityDays || 30);

  if (validUntil < issueDate) {
    throw new QuotationServiceError(
      "La date de validité ne peut pas être antérieure à la date d'émission.",
      400
    );
  }

  const initialStatus = params.status === 'Envoyé' ? 'Envoyé' : 'Brouillon';
  const clean = (v: string | null | undefined): string | null =>
    v && v.trim().length > 0 ? v.trim() : null;

  return db.transaction(async (tx) => {
    const company = await tx.queryOne<any>(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number,
              address, city, phone, email, is_archived
       FROM companies
       WHERE id = ?`,
      [params.companyId]
    );

    if (!company) {
      throw new QuotationServiceError('Entreprise cliente introuvable.', 404);
    }
    if (Number(company.is_archived) === 1) {
      throw new QuotationServiceError(
        'Impossible de créer un devis pour une entreprise archivée.',
        400
      );
    }

    const hydratedItems = await validateAndHydrateLineServicesAsync(
      params.items,
      tx
    );
    const computed = calculateQuotationTotals({
      items: hydratedItems,
      discountPercent: params.discountPercent,
      additionalFees: params.additionalFees,
      additionalFeesTvaRate: params.additionalFeesTvaRate,
      additionalFeesIsTvaExempt: params.additionalFeesIsTvaExempt,
    });

    const clientSnapshot = buildClientSnapshotFromCompanyRow(company);
    const reference = await generateNextQuotationReferenceAsync(
      issueDate,
      settings.quotationPrefix,
      tx
    );

    const res = await tx.execute(
      `INSERT INTO quotations (
        reference, company_id, status, issue_date, valid_until,
        discount_percent, discount_amount, subtotal_ht, taxable_base,
        additional_fees, additional_fees_tva_rate, additional_fees_is_tva_exempt,
        additional_fees_label, tva_rate, tva_amount, total_ttc,
        payment_terms, conditions, notes, client_snapshot_json, created_by_admin_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id`,
      [
        reference,
        params.companyId,
        initialStatus,
        issueDate,
        validUntil,
        computed.globalDiscountPercent,
        centsToAmount(computed.totalDiscountCents),
        centsToAmount(computed.subtotalHtCents),
        centsToAmount(computed.taxableBaseCents),
        centsToAmount(computed.additionalFeesCents),
        computed.additionalFeesTvaRate,
        computed.additionalFeesIsTvaExempt ? 1 : 0,
        clean(params.additionalFeesLabel),
        computed.effectiveTvaRate,
        centsToAmount(computed.totalTvaCents),
        centsToAmount(computed.totalTtcCents),
        clean(params.paymentTerms) ?? settings.defaultPaymentTerms,
        clean(params.conditions) ?? settings.defaultConditions,
        clean(params.notes),
        JSON.stringify(clientSnapshot),
        params.actorId,
      ]
    );

    const quotationId = res.lastInsertId;
    if (!quotationId) {
      throw new QuotationServiceError('Impossible de créer le devis.', 500);
    }

    await insertQuotationItemsAsync(quotationId, computed, tx);
    const created = await getAdminQuotationByIdAsync(quotationId, tx);

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'QUOTATION_CREATE',
        targetType: 'company',
        targetId: params.companyId,
        details: {
          quotationId: created.id,
          reference: created.reference,
          totalTtc: created.totalTtc,
          status: created.status,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    if (created.status === 'Envoyé') {
      await createNotificationAsync(
        {
          recipientRole: 'CLIENT',
          companyId: created.companyId,
          notificationType: 'QUOTATION_SENT',
          eventKey: `QUOTATION:${created.id}:QUOTATION_SENT:CLIENT:CREATE`,
          severity: 'INFO',
          title: `Nouveau devis reçu : ${created.reference}`,
          message: `Votre cabinet vous a transmis le devis ${created.reference} d’un montant de ${created.totalTtc.toFixed(2)} MAD TTC.`,
        },
        tx
      );
    }

    return created;
  });
}

export async function updateQuotationAsync(params: {
  quotationId: number;
  companyId: number;
  issueDate: string;
  validUntil?: string | null;
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
  additionalFeesLabel?: string | null;
  paymentTerms?: string | null;
  conditions?: string | null;
  notes?: string | null;
  items: QuotationItemInput[];
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<QuotationDto> {
  const validUntil =
    params.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(params.validUntil)
      ? params.validUntil
      : null;

  if (validUntil && validUntil < params.issueDate) {
    throw new QuotationServiceError(
      "La date de validité ne peut pas être antérieure à la date d'émission.",
      400
    );
  }

  const clean = (v: string | null | undefined): string | null =>
    v && v.trim().length > 0 ? v.trim() : null;

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      reference: string;
      status: QuotationStatus;
    }>('SELECT id, reference, status FROM quotations WHERE id = ?', [
      params.quotationId,
    ]);

    if (!existing) {
      throw new QuotationServiceError('Devis introuvable.', 404);
    }

    if (existing.status !== 'Brouillon') {
      throw new QuotationServiceError(
        'Seuls les devis au statut Brouillon peuvent être modifiés. Dupliquez le devis pour établir une nouvelle proposition.',
        409
      );
    }

    const company = await tx.queryOne<any>(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number,
              address, city, phone, email, is_archived
       FROM companies
       WHERE id = ?`,
      [params.companyId]
    );

    if (!company) {
      throw new QuotationServiceError('Entreprise cliente introuvable.', 404);
    }

    const hydratedItems = await validateAndHydrateLineServicesAsync(
      params.items,
      tx
    );
    const computed = calculateQuotationTotals({
      items: hydratedItems,
      discountPercent: params.discountPercent,
      additionalFees: params.additionalFees,
      additionalFeesTvaRate: params.additionalFeesTvaRate,
      additionalFeesIsTvaExempt: params.additionalFeesIsTvaExempt,
    });

    const clientSnapshot = buildClientSnapshotFromCompanyRow(company);

    await tx.execute(
      `UPDATE quotations
       SET company_id = ?,
           issue_date = ?,
           valid_until = ?,
           discount_percent = ?,
           discount_amount = ?,
           subtotal_ht = ?,
           taxable_base = ?,
           additional_fees = ?,
           additional_fees_tva_rate = ?,
           additional_fees_is_tva_exempt = ?,
           additional_fees_label = ?,
           tva_rate = ?,
           tva_amount = ?,
           total_ttc = ?,
           payment_terms = ?,
           conditions = ?,
           notes = ?,
           client_snapshot_json = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        params.companyId,
        params.issueDate,
        validUntil,
        computed.globalDiscountPercent,
        centsToAmount(computed.totalDiscountCents),
        centsToAmount(computed.subtotalHtCents),
        centsToAmount(computed.taxableBaseCents),
        centsToAmount(computed.additionalFeesCents),
        computed.additionalFeesTvaRate,
        computed.additionalFeesIsTvaExempt ? 1 : 0,
        clean(params.additionalFeesLabel),
        computed.effectiveTvaRate,
        centsToAmount(computed.totalTvaCents),
        centsToAmount(computed.totalTtcCents),
        clean(params.paymentTerms),
        clean(params.conditions),
        clean(params.notes),
        JSON.stringify(clientSnapshot),
        params.quotationId,
      ]
    );

    await tx.execute('DELETE FROM quotation_items WHERE quotation_id = ?', [
      params.quotationId,
    ]);
    await insertQuotationItemsAsync(params.quotationId, computed, tx);

    const updated = await getAdminQuotationByIdAsync(params.quotationId, tx);

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'QUOTATION_UPDATE',
        targetType: 'company',
        targetId: params.companyId,
        details: {
          quotationId: updated.id,
          reference: updated.reference,
          totalTtc: updated.totalTtc,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return updated;
  });
}

export async function changeQuotationStatusAsync(params: {
  quotationId: number;
  status: QuotationStatus;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<QuotationDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      reference: string;
      status: QuotationStatus;
      total_ttc: number;
    }>(
      'SELECT id, company_id, reference, status, total_ttc FROM quotations WHERE id = ?',
      [params.quotationId]
    );

    if (!existing) {
      throw new QuotationServiceError('Devis introuvable.', 404);
    }

    if (params.status === 'Brouillon' && existing.status !== 'Brouillon') {
      const linkedInvoice = await tx.queryOne<{ id: number; reference: string }>(
        'SELECT id, reference FROM invoices WHERE quotation_id = ? LIMIT 1',
        [params.quotationId]
      );
      if (linkedInvoice) {
        throw new QuotationServiceError(
          `Impossible de repasser en Brouillon : ce devis est déjà lié à la facture ${linkedInvoice.reference}.`,
          409
        );
      }
    }

    await tx.execute(
      `UPDATE quotations
       SET status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [params.status, params.quotationId]
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'QUOTATION_STATUS_CHANGE',
        targetType: 'company',
        targetId: Number(existing.company_id),
        details: {
          quotationId: Number(existing.id),
          reference: existing.reference,
          previousStatus: existing.status,
          newStatus: params.status,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    if (existing.status !== params.status) {
      if (params.status === 'Envoyé') {
        await createNotificationAsync(
          {
            recipientRole: 'CLIENT',
            companyId: Number(existing.company_id),
            notificationType: 'QUOTATION_SENT',
            eventKey: `QUOTATION:${Number(existing.id)}:QUOTATION_SENT:CLIENT:STATUS`,
            severity: 'INFO',
            title: `Nouveau devis reçu : ${existing.reference}`,
            message: `Votre cabinet vous a transmis le devis ${existing.reference} d’un montant de ${Number(existing.total_ttc).toFixed(2)} MAD TTC.`,
          },
          tx
        );
      } else if (params.status === 'Accepté' || params.status === 'Refusé') {
        const notifType =
          params.status === 'Accepté'
            ? 'QUOTATION_ACCEPTED'
            : 'QUOTATION_REJECTED';
        await createNotificationAsync(
          {
            recipientRole: 'CLIENT',
            companyId: Number(existing.company_id),
            notificationType: notifType,
            eventKey: `QUOTATION:${Number(existing.id)}:${notifType}:CLIENT:STATUS`,
            severity: params.status === 'Accepté' ? 'INFO' : 'WARNING',
            title: `Devis ${existing.reference} ${params.status === 'Accepté' ? 'accepté' : 'refusé'}`,
            message: `Le statut de votre devis ${existing.reference} a été mis à jour : ${params.status}.`,
          },
          tx
        );
      }
    }

    return getAdminQuotationByIdAsync(params.quotationId, tx);
  });
}

export async function decideClientQuotationAsync(params: {
  companyId: number;
  quotationId: number;
  decision: 'Accepté' | 'Refusé';
  actorLabel: string;
  ipAddress: string | null;
}): Promise<QuotationDto> {
  await syncExpiredQuotationsAsync();
  const db = await getAsyncDb();

  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      reference: string;
      status: QuotationStatus;
      total_ttc: number;
      company_name: string;
    }>(
      `SELECT q.id, q.company_id, q.reference, q.status, q.total_ttc,
              c.company_name
       FROM quotations q
       INNER JOIN companies c ON c.id = q.company_id
       WHERE q.id = ?`,
      [params.quotationId]
    );

    if (!existing) {
      throw new QuotationServiceError('Devis introuvable.', 404);
    }

    if (Number(existing.company_id) !== params.companyId) {
      throw new QuotationServiceError(
        'Accès refusé : ce devis appartient à une autre entreprise.',
        403
      );
    }

    if (existing.status !== 'Envoyé') {
      throw new QuotationServiceError(
        `Ce devis ne peut plus être modifié car son statut actuel est « ${existing.status} ».`,
        409
      );
    }

    const updateRes = await tx.execute(
      `UPDATE quotations
       SET status = ?,
           decision_status = ?,
           decision_at = CURRENT_TIMESTAMP,
           decision_by_company_id = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND company_id = ? AND status = 'Envoyé'`,
      [
        params.decision,
        params.decision,
        params.companyId,
        params.quotationId,
        params.companyId,
      ]
    );

    if (updateRes.rowCount !== 1) {
      throw new QuotationServiceError(
        'Impossible d’enregistrer la décision sur ce devis.',
        409
      );
    }

    const isAccepted = params.decision === 'Accepté';
    const notificationType = isAccepted
      ? 'QUOTATION_ACCEPTED'
      : 'QUOTATION_REJECTED';

    await recordAuditLogAsync(
      {
        actorRole: 'CLIENT',
        actorId: params.companyId,
        actorLabel: params.actorLabel,
        action: isAccepted
          ? 'QUOTATION_CLIENT_ACCEPT'
          : 'QUOTATION_CLIENT_REJECT',
        targetType: 'company',
        targetId: params.companyId,
        details: {
          quotationId: Number(existing.id),
          reference: existing.reference,
          previousStatus: existing.status,
          decision: params.decision,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    await createNotificationAsync(
      {
        recipientRole: 'ADMIN',
        companyId: Number(existing.company_id),
        notificationType,
        eventKey: `QUOTATION:${Number(existing.id)}:${notificationType}:ADMIN:DECISION`,
        severity: isAccepted ? 'INFO' : 'WARNING',
        title: `Devis ${existing.reference} ${isAccepted ? 'accepté' : 'refusé'} par ${existing.company_name}`,
        message: `Le client ${existing.company_name} a ${isAccepted ? 'accepté' : 'refusé'} le devis ${existing.reference} (${Number(existing.total_ttc).toFixed(2)} MAD TTC).`,
      },
      tx
    );

    await createNotificationAsync(
      {
        recipientRole: 'CLIENT',
        companyId: Number(existing.company_id),
        notificationType,
        eventKey: `QUOTATION:${Number(existing.id)}:${notificationType}:CLIENT:DECISION`,
        severity: 'INFO',
        title: `Décision enregistrée : Devis ${existing.reference}`,
        message: `Vous avez ${isAccepted ? 'accepté' : 'refusé'} le devis ${existing.reference}. Votre cabinet en a été notifié.`,
      },
      tx
    );

    return getClientQuotationByIdAsync(params.companyId, params.quotationId, tx);
  });
}

export async function duplicateQuotationAsync(params: {
  quotationId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<QuotationDto> {
  const source = await getAdminQuotationByIdAsync(params.quotationId);
  const settings = await getBusinessSettingsAsync();
  const today = getCasablancaToday();
  const validUntil = addDaysToIsoDate(today, settings.quotationValidityDays || 30);

  const created = await createQuotationAsync({
    companyId: source.companyId,
    issueDate: today,
    validUntil,
    status: 'Brouillon',
    discountPercent: source.discountPercent,
    additionalFees: source.additionalFees,
    additionalFeesTvaRate: source.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: source.additionalFeesIsTvaExempt,
    additionalFeesLabel: source.additionalFeesLabel,
    paymentTerms: source.paymentTerms,
    conditions: source.conditions,
    notes: source.notes,
    items: (source.items || []).map((it) => ({
      serviceId: it.serviceId,
      categoryName: it.categoryName,
      label: it.label,
      description: it.description,
      quantity: it.quantity,
      unitLabel: it.unitLabel,
      pricingMode: it.pricingMode,
      unitPrice: it.unitPrice,
      discountPercent: it.discountPercent,
      tvaRate: it.tvaRate,
      isTvaExempt: it.isTvaExempt,
    })),
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'QUOTATION_DUPLICATE',
    targetType: 'company',
    targetId: created.companyId,
    details: {
      sourceReference: source.reference,
      newReference: created.reference,
      quotationId: created.id,
    },
    ipAddress: params.ipAddress,
  });

  return created;
}

export async function deleteDraftQuotationAsync(params: {
  quotationId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ deletedId: number; reference: string }> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      reference: string;
      status: QuotationStatus;
    }>('SELECT id, company_id, reference, status FROM quotations WHERE id = ?', [
      params.quotationId,
    ]);

    if (!existing) {
      throw new QuotationServiceError('Devis introuvable.', 404);
    }

    if (existing.status !== 'Brouillon') {
      throw new QuotationServiceError(
        'Seuls les devis au statut Brouillon peuvent être supprimés.',
        409
      );
    }

    const linkedInvoice = await tx.queryOne<{ id: number; reference: string }>(
      'SELECT id, reference FROM invoices WHERE quotation_id = ? LIMIT 1',
      [params.quotationId]
    );

    if (linkedInvoice) {
      throw new QuotationServiceError(
        `Suppression impossible : ce devis est lié à la facture ${linkedInvoice.reference}.`,
        409
      );
    }

    await tx.execute('DELETE FROM quotation_items WHERE quotation_id = ?', [
      params.quotationId,
    ]);
    const deleteResult = await tx.execute(
      "DELETE FROM quotations WHERE id = ? AND status = 'Brouillon'",
      [params.quotationId]
    );

    if (deleteResult.rowCount !== 1) {
      throw new QuotationServiceError(
        'La suppression du devis a échoué : aucun enregistrement supprimé.',
        409
      );
    }

    const stillPresent = await tx.queryOne<{ id: number }>(
      'SELECT id FROM quotations WHERE id = ?',
      [params.quotationId]
    );
    if (stillPresent) {
      throw new QuotationServiceError(
        'La suppression du devis n’a pas pu être confirmée en base de données.',
        500
      );
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'QUOTATION_DELETE',
        targetType: 'company',
        targetId: Number(existing.company_id),
        details: {
          quotationId: Number(existing.id),
          reference: existing.reference,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return {
      deletedId: Number(existing.id),
      reference: existing.reference,
    };
  });
}
