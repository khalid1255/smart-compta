import type Database from 'better-sqlite3';
import { getAsyncDb, getDb } from '../database/connection.ts';
import { isUniqueConstraintError, sqlLowerLike } from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  amountToCents,
  assertFiniteRange,
  centsToAmount,
  FinanceServiceError,
  getFinancialSettings,
  getFinancialSettingsAsync,
} from './financialSettings.service.ts';
import {
  addInvoiceHistoryEntry,
  addInvoiceHistoryEntryAsync,
  computeInvoicePaymentStatus,
  computePaymentProgressPercent,
  type InvoicePaymentStatus,
  syncOverdueInvoices,
  syncOverdueInvoicesAsync,
} from './invoices.service.ts';

export type PaymentMethod =
  | 'Espèces'
  | 'Virement bancaire'
  | 'Chèque'
  | 'Versement'
  | 'Autre';

export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  'Espèces',
  'Virement bancaire',
  'Chèque',
  'Versement',
  'Autre',
];

export interface PaymentDto {
  id: number;
  receiptReference: string;
  invoiceId: number;
  invoiceReference: string;
  invoiceStatus: string;
  invoicePaymentStatus: InvoicePaymentStatus;
  invoiceTotalTtc: number;
  invoiceAmountPaid: number;
  invoiceRemainingBalance: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  amount: number;
  amountCents: number;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  paymentReference: string | null;
  observation: string | null;
  isVoided: boolean;
  voidReason: string | null;
  voidedAt: string | null;
  correctedAt: string | null;
  lastCorrectionReason: string | null;
  updatedAt: string | null;
  createdByAdminId: number | null;
  createdAt: string;
}

export interface PaymentHistoryDto {
  id: number;
  paymentId: number;
  invoiceId: number;
  companyId: number;
  action: 'CREATE' | 'UPDATE' | 'VOID';
  amount: number;
  amountCents: number;
  paymentDate: string;
  paymentMethod: string;
  paymentReference: string | null;
  reason: string | null;
  snapshot: Record<string, unknown> | null;
  actorId: number | null;
  actorLabel: string;
  createdAt: string;
}

export interface AdminPaymentClientSummaryDto {
  companyId: number;
  companyName: string;
  companyIf: string;
  invoicesCount: number;
  unpaidCount: number;
  partialCount: number;
  paidCount: number;
  overdueCount: number;
  totalInvoiced: number;
  totalCollected: number;
  outstandingBalance: number;
  paymentProgressPercent: number;
  activePaymentsCount: number;
  lastPaymentDate: string | null;
}

export interface AdminPaymentsOverviewDto {
  totals: {
    totalInvoiced: number;
    totalCollected: number;
    outstandingBalance: number;
    paymentProgressPercent: number;
    clientsCount: number;
    invoicesCount: number;
    unpaidInvoicesCount: number;
    partialInvoicesCount: number;
    paidInvoicesCount: number;
    activePaymentsCount: number;
    voidedPaymentsCount: number;
  };
  clients: AdminPaymentClientSummaryDto[];
}

export interface ClientPaymentItemDto {
  id: number;
  receiptReference: string;
  invoiceId: number;
  invoiceReference: string;
  invoiceStatus: string;
  invoicePaymentStatus: InvoicePaymentStatus;
  amount: number;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  paymentReference: string | null;
  createdAt: string;
}

export interface ClientPaymentOverviewDto {
  summary: {
    totalInvoiced: number;
    totalPaid: number;
    outstandingBalance: number;
    paymentProgressPercent: number;
    invoicesCount: number;
    unpaidInvoicesCount: number;
    partialInvoicesCount: number;
    paidInvoicesCount: number;
    overdueInvoicesCount: number;
    activePaymentsCount: number;
  };
  payments: ClientPaymentItemDto[];
}

interface PaymentRow {
  id: number;
  receipt_reference: string;
  invoice_id: number;
  invoice_reference: string;
  invoice_status: string;
  invoice_total_ttc_cents: number;
  invoice_amount_paid_cents: number;
  invoice_remaining_cents: number;
  company_id: number;
  company_name: string;
  if_number: string;
  amount_cents: number;
  payment_date: string;
  payment_method: PaymentMethod;
  payment_reference: string | null;
  observation: string | null;
  is_voided: number;
  void_reason: string | null;
  voided_at: string | null;
  corrected_at: string | null;
  last_correction_reason: string | null;
  updated_at: string | null;
  created_by_admin_id: number | null;
  created_at: string;
}

function validateIsoDate(value: string, label: string): string {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new FinanceServiceError(
      `${label} doit être au format AAAA-MM-JJ.`,
      400
    );
  }
  return trimmed;
}

function mapPaymentRow(row: PaymentRow): PaymentDto {
  const invoiceTotalTtcCents = Number(row.invoice_total_ttc_cents || 0);
  const invoiceAmountPaidCents = Number(row.invoice_amount_paid_cents || 0);
  const invoiceRemainingCents = Number(row.invoice_remaining_cents || 0);
  const amountCents = Number(row.amount_cents || 0);

  return {
    id: Number(row.id),
    receiptReference: row.receipt_reference,
    invoiceId: Number(row.invoice_id),
    invoiceReference: row.invoice_reference,
    invoiceStatus: row.invoice_status,
    invoicePaymentStatus: computeInvoicePaymentStatus(
      invoiceAmountPaidCents,
      invoiceTotalTtcCents,
      row.invoice_status
    ),
    invoiceTotalTtc: centsToAmount(invoiceTotalTtcCents),
    invoiceAmountPaid: centsToAmount(invoiceAmountPaidCents),
    invoiceRemainingBalance: centsToAmount(invoiceRemainingCents),
    companyId: Number(row.company_id),
    companyName: row.company_name,
    companyIf: row.if_number,
    amount: centsToAmount(amountCents),
    amountCents,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method,
    paymentReference: row.payment_reference,
    observation: row.observation,
    isVoided: Number(row.is_voided) === 1,
    voidReason: row.void_reason,
    voidedAt: row.voided_at,
    correctedAt: row.corrected_at,
    lastCorrectionReason: row.last_correction_reason,
    updatedAt: row.updated_at,
    createdByAdminId:
      row.created_by_admin_id !== null && row.created_by_admin_id !== undefined
        ? Number(row.created_by_admin_id)
        : null,
    createdAt: row.created_at,
  };
}

function addPaymentHistoryEntry(
  db: Database.Database,
  params: {
    paymentId: number;
    invoiceId: number;
    companyId: number;
    action: 'CREATE' | 'UPDATE' | 'VOID';
    amountCents: number;
    paymentDate: string;
    paymentMethod: string;
    paymentReference: string | null;
    reason: string | null;
    snapshot: Record<string, unknown> | null;
    actorId: number | null;
    actorLabel: string;
  }
): void {
  db.prepare(
    `INSERT INTO payment_history (
      payment_id, invoice_id, company_id, action, amount_cents,
      payment_date, payment_method, payment_reference, reason,
      snapshot_json, actor_id, actor_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.paymentId,
    params.invoiceId,
    params.companyId,
    params.action,
    params.amountCents,
    params.paymentDate,
    params.paymentMethod,
    params.paymentReference,
    params.reason,
    params.snapshot ? JSON.stringify(params.snapshot) : null,
    params.actorId,
    params.actorLabel
  );
}

function recalculateInvoiceFromPayments(
  db: Database.Database,
  invoiceId: number,
  mode: 'RECORD' | 'REBALANCE'
): { paidCents: number; remainingCents: number; status: string } {
  const invoice = db
    .prepare(
      'SELECT id, total_ttc_cents, status, due_date FROM invoices WHERE id = ?'
    )
    .get(invoiceId) as
    | {
        id: number;
        total_ttc_cents: number;
        status: string;
        due_date: string | null;
      }
    | undefined;

  if (!invoice) {
    throw new FinanceServiceError('Facture introuvable.', 404);
  }

  const sumRow = db
    .prepare(
      'SELECT COALESCE(SUM(amount_cents), 0) AS total_paid_cents FROM payments WHERE invoice_id = ? AND is_voided = 0'
    )
    .get(invoiceId) as { total_paid_cents: number };

  const paidCents = Math.max(0, sumRow.total_paid_cents);
  const remainingCents = Math.max(0, invoice.total_ttc_cents - paidCents);

  let nextStatus = invoice.status;
  if (invoice.status !== 'Brouillon' && invoice.status !== 'Annulée') {
    if (mode === 'RECORD') {
      nextStatus =
        paidCents >= invoice.total_ttc_cents && invoice.total_ttc_cents > 0
          ? 'Payée'
          : paidCents > 0
            ? 'Partiellement payée'
            : 'Émise';
    } else {
      const today = getCasablancaToday();
      if (paidCents >= invoice.total_ttc_cents && invoice.total_ttc_cents > 0) {
        nextStatus = 'Payée';
      } else if (invoice.due_date && invoice.due_date < today) {
        nextStatus = 'En retard';
      } else if (paidCents > 0) {
        nextStatus = 'Partiellement payée';
      } else if (invoice.status === 'Envoyée') {
        nextStatus = 'Envoyée';
      } else {
        nextStatus = 'Émise';
      }
    }
  }

  db.prepare(
    `UPDATE invoices SET
      amount_paid_cents = ?,
      remaining_cents = ?,
      status = ?,
      updated_at = datetime('now')
     WHERE id = ?`
  ).run(paidCents, remainingCents, nextStatus, invoiceId);

  return { paidCents, remainingCents, status: nextStatus };
}

function generateNextReceiptReference(paymentDate: string): string {
  const db = getDb();
  const settings = getFinancialSettings();
  const year = Number(paymentDate.slice(0, 4)) || new Date().getFullYear();

  db.prepare(
    'INSERT OR IGNORE INTO payment_sequences (year, last_number) VALUES (?, 0)'
  ).run(year);

  const row = db
    .prepare('SELECT last_number FROM payment_sequences WHERE year = ?')
    .get(year) as { last_number: number };
  const nextSeq = row.last_number + 1;

  db.prepare(
    'UPDATE payment_sequences SET last_number = ? WHERE year = ?'
  ).run(nextSeq, year);

  const padded = String(nextSeq).padStart(settings.invoiceNumberPadding, '0');
  return `${settings.receiptPrefix}-${year}-${padded}`;
}

const PAYMENT_SELECT_SQL = `
  SELECT
    p.*,
    i.reference AS invoice_reference,
    i.status AS invoice_status,
    i.total_ttc_cents AS invoice_total_ttc_cents,
    i.amount_paid_cents AS invoice_amount_paid_cents,
    i.remaining_cents AS invoice_remaining_cents,
    c.company_name,
    c.if_number
   FROM payments p
   INNER JOIN invoices i ON i.id = p.invoice_id
   INNER JOIN companies c ON c.id = p.company_id
`;

export function listAdminPayments(params: {
  companyId?: number;
  invoiceId?: number;
  paymentMethod?: string;
  paymentStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  includeVoided?: boolean;
  search?: string;
}): PaymentDto[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  const psRaw = (params.paymentStatus || '').trim();
  const psNorm = psRaw.toUpperCase();

  if (psNorm === 'VOIDED' || psRaw === 'Annulé') {
    conditions.push('p.is_voided = 1');
  } else if (!params.includeVoided) {
    conditions.push('p.is_voided = 0');
  }

  if (psRaw && psNorm !== 'ALL' && psNorm !== 'VOIDED' && psRaw !== 'Annulé') {
    if (psRaw === 'Non payée' || psNorm === 'UNPAID') {
      conditions.push("i.status != 'Annulée' AND i.amount_paid_cents = 0");
    } else if (psRaw === 'Partiellement payée' || psNorm === 'PARTIAL') {
      conditions.push(
        "i.status != 'Annulée' AND i.amount_paid_cents > 0 AND i.remaining_cents > 0"
      );
    } else if (psRaw === 'Payée' || psNorm === 'PAID') {
      conditions.push(
        "i.status != 'Annulée' AND i.total_ttc_cents > 0 AND i.amount_paid_cents >= i.total_ttc_cents"
      );
    }
  }

  if (params.companyId && params.companyId > 0) {
    conditions.push('p.company_id = ?');
    queryParams.push(params.companyId);
  }
  if (params.invoiceId && params.invoiceId > 0) {
    conditions.push('p.invoice_id = ?');
    queryParams.push(params.invoiceId);
  }
  if (
    params.paymentMethod &&
    params.paymentMethod !== 'ALL' &&
    PAYMENT_METHODS.includes(params.paymentMethod as PaymentMethod)
  ) {
    conditions.push('p.payment_method = ?');
    queryParams.push(params.paymentMethod);
  }
  if (params.dateFrom) {
    conditions.push('p.payment_date >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push('p.payment_date <= ?');
    queryParams.push(params.dateTo);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      "(p.receipt_reference LIKE ? OR i.reference LIKE ? OR c.company_name LIKE ? OR COALESCE(p.payment_reference, '') LIKE ?)"
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `${PAYMENT_SELECT_SQL}
       ${whereClause}
       ORDER BY p.payment_date DESC, p.id DESC`
    )
    .all(...queryParams) as PaymentRow[];

  return rows.map(mapPaymentRow);
}

export function getAdminPaymentById(paymentId: number): PaymentDto {
  const db = getDb();
  const row = db
    .prepare(`${PAYMENT_SELECT_SQL} WHERE p.id = ?`)
    .get(paymentId) as PaymentRow | undefined;
  if (!row) {
    throw new FinanceServiceError('Paiement introuvable.', 404);
  }
  return mapPaymentRow(row);
}

export function getPaymentHistory(paymentId: number): PaymentHistoryDto[] {
  const db = getDb();
  const exists = db
    .prepare('SELECT id FROM payments WHERE id = ?')
    .get(paymentId) as { id: number } | undefined;
  if (!exists) {
    throw new FinanceServiceError('Paiement introuvable.', 404);
  }

  const rows = db
    .prepare(
      `SELECT id, payment_id, invoice_id, company_id, action, amount_cents,
              payment_date, payment_method, payment_reference, reason,
              snapshot_json, actor_id, actor_label, created_at
       FROM payment_history
       WHERE payment_id = ?
       ORDER BY id DESC`
    )
    .all(paymentId) as Array<{
    id: number;
    payment_id: number;
    invoice_id: number;
    company_id: number;
    action: 'CREATE' | 'UPDATE' | 'VOID';
    amount_cents: number;
    payment_date: string;
    payment_method: string;
    payment_reference: string | null;
    reason: string | null;
    snapshot_json: string | null;
    actor_id: number | null;
    actor_label: string;
    created_at: string;
  }>;

  return rows.map((r) => {
    let snapshot: Record<string, unknown> | null = null;
    if (r.snapshot_json) {
      try {
        snapshot = JSON.parse(r.snapshot_json) as Record<string, unknown>;
      } catch {
        snapshot = null;
      }
    }
    return {
      id: r.id,
      paymentId: r.payment_id,
      invoiceId: r.invoice_id,
      companyId: r.company_id,
      action: r.action,
      amount: centsToAmount(r.amount_cents),
      amountCents: r.amount_cents,
      paymentDate: r.payment_date,
      paymentMethod: r.payment_method,
      paymentReference: r.payment_reference,
      reason: r.reason,
      snapshot,
      actorId: r.actor_id,
      actorLabel: r.actor_label,
      createdAt: r.created_at,
    };
  });
}

export function getAdminPaymentsOverview(params?: {
  companyId?: number;
  dateFrom?: string;
  dateTo?: string;
  paymentStatus?: string;
}): AdminPaymentsOverviewDto {
  syncOverdueInvoices();
  const db = getDb();

  const invConditions: string[] = ["i.status NOT IN ('Brouillon', 'Annulée')"];
  const invParams: unknown[] = [];

  if (params?.companyId && params.companyId > 0) {
    invConditions.push('i.company_id = ?');
    invParams.push(params.companyId);
  }
  if (params?.dateFrom) {
    invConditions.push('i.issue_date >= ?');
    invParams.push(params.dateFrom);
  }
  if (params?.dateTo) {
    invConditions.push('i.issue_date <= ?');
    invParams.push(params.dateTo);
  }

  const psRaw = (params?.paymentStatus || '').trim();
  const psNorm = psRaw.toUpperCase();
  if (psRaw === 'Non payée' || psNorm === 'UNPAID') {
    invConditions.push('i.amount_paid_cents = 0');
  } else if (psRaw === 'Partiellement payée' || psNorm === 'PARTIAL') {
    invConditions.push('i.amount_paid_cents > 0 AND i.remaining_cents > 0');
  } else if (psRaw === 'Payée' || psNorm === 'PAID') {
    invConditions.push('i.total_ttc_cents > 0 AND i.amount_paid_cents >= i.total_ttc_cents');
  }

  const invRows = db
    .prepare(
      `SELECT
        i.id,
        i.company_id,
        c.company_name,
        c.if_number,
        i.status,
        i.total_ttc_cents,
        i.amount_paid_cents,
        i.remaining_cents
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE ${invConditions.join(' AND ')}
       ORDER BY c.company_name ASC, i.id DESC`
    )
    .all(...invParams) as Array<{
    id: number;
    company_id: number;
    company_name: string;
    if_number: string;
    status: string;
    total_ttc_cents: number;
    amount_paid_cents: number;
    remaining_cents: number;
  }>;

  const payConditions: string[] = [];
  const payParams: unknown[] = [];
  if (params?.companyId && params.companyId > 0) {
    payConditions.push('p.company_id = ?');
    payParams.push(params.companyId);
  }
  if (params?.dateFrom) {
    payConditions.push('p.payment_date >= ?');
    payParams.push(params.dateFrom);
  }
  if (params?.dateTo) {
    payConditions.push('p.payment_date <= ?');
    payParams.push(params.dateTo);
  }
  const payWhere =
    payConditions.length > 0 ? `WHERE ${payConditions.join(' AND ')}` : '';

  const payStatsRows = db
    .prepare(
      `SELECT
        p.company_id,
        SUM(CASE WHEN p.is_voided = 0 THEN 1 ELSE 0 END) AS active_count,
        SUM(CASE WHEN p.is_voided = 1 THEN 1 ELSE 0 END) AS voided_count,
        MAX(CASE WHEN p.is_voided = 0 THEN p.payment_date ELSE NULL END) AS last_payment_date
       FROM payments p
       ${payWhere}
       GROUP BY p.company_id`
    )
    .all(...payParams) as Array<{
    company_id: number;
    active_count: number;
    voided_count: number;
    last_payment_date: string | null;
  }>;

  const payStatsByCompany = new Map<
    number,
    { activeCount: number; voidedCount: number; lastPaymentDate: string | null }
  >();
  let activePaymentsCount = 0;
  let voidedPaymentsCount = 0;
  for (const row of payStatsRows) {
    payStatsByCompany.set(row.company_id, {
      activeCount: Number(row.active_count || 0),
      voidedCount: Number(row.voided_count || 0),
      lastPaymentDate: row.last_payment_date || null,
    });
    activePaymentsCount += Number(row.active_count || 0);
    voidedPaymentsCount += Number(row.voided_count || 0);
  }

  let totalInvoicedCents = 0;
  let totalCollectedCents = 0;
  let outstandingCents = 0;
  let unpaidInvoicesCount = 0;
  let partialInvoicesCount = 0;
  let paidInvoicesCount = 0;

  const clientMap = new Map<
    number,
    {
      companyId: number;
      companyName: string;
      companyIf: string;
      invoicesCount: number;
      unpaidCount: number;
      partialCount: number;
      paidCount: number;
      overdueCount: number;
      invoicedCents: number;
      collectedCents: number;
      remainingCents: number;
    }
  >();

  for (const inv of invRows) {
    totalInvoicedCents += inv.total_ttc_cents;
    totalCollectedCents += inv.amount_paid_cents;
    outstandingCents += inv.remaining_cents;

    const pStatus = computeInvoicePaymentStatus(
      inv.amount_paid_cents,
      inv.total_ttc_cents,
      inv.status
    );
    if (pStatus === 'Non payée') unpaidInvoicesCount += 1;
    else if (pStatus === 'Partiellement payée') partialInvoicesCount += 1;
    else paidInvoicesCount += 1;

    let entry = clientMap.get(inv.company_id);
    if (!entry) {
      entry = {
        companyId: inv.company_id,
        companyName: inv.company_name,
        companyIf: inv.if_number,
        invoicesCount: 0,
        unpaidCount: 0,
        partialCount: 0,
        paidCount: 0,
        overdueCount: 0,
        invoicedCents: 0,
        collectedCents: 0,
        remainingCents: 0,
      };
      clientMap.set(inv.company_id, entry);
    }

    entry.invoicesCount += 1;
    if (pStatus === 'Non payée') entry.unpaidCount += 1;
    else if (pStatus === 'Partiellement payée') entry.partialCount += 1;
    else entry.paidCount += 1;
    if (inv.status === 'En retard') entry.overdueCount += 1;

    entry.invoicedCents += inv.total_ttc_cents;
    entry.collectedCents += inv.amount_paid_cents;
    entry.remainingCents += inv.remaining_cents;
  }

  const clients: AdminPaymentClientSummaryDto[] = Array.from(clientMap.values())
    .map((c) => {
      const stats = payStatsByCompany.get(c.companyId);
      return {
        companyId: c.companyId,
        companyName: c.companyName,
        companyIf: c.companyIf,
        invoicesCount: c.invoicesCount,
        unpaidCount: c.unpaidCount,
        partialCount: c.partialCount,
        paidCount: c.paidCount,
        overdueCount: c.overdueCount,
        totalInvoiced: centsToAmount(c.invoicedCents),
        totalCollected: centsToAmount(c.collectedCents),
        outstandingBalance: centsToAmount(c.remainingCents),
        paymentProgressPercent: computePaymentProgressPercent(
          c.collectedCents,
          c.invoicedCents
        ),
        activePaymentsCount: stats?.activeCount ?? 0,
        lastPaymentDate: stats?.lastPaymentDate ?? null,
      };
    })
    .sort((a, b) => b.outstandingBalance - a.outstandingBalance || a.companyName.localeCompare(b.companyName));

  return {
    totals: {
      totalInvoiced: centsToAmount(totalInvoicedCents),
      totalCollected: centsToAmount(totalCollectedCents),
      outstandingBalance: centsToAmount(outstandingCents),
      paymentProgressPercent: computePaymentProgressPercent(
        totalCollectedCents,
        totalInvoicedCents
      ),
      clientsCount: clients.length,
      invoicesCount: invRows.length,
      unpaidInvoicesCount,
      partialInvoicesCount,
      paidInvoicesCount,
      activePaymentsCount,
      voidedPaymentsCount,
    },
    clients,
  };
}

export function getClientPaymentsOverview(
  companyId: number
): ClientPaymentOverviewDto {
  syncOverdueInvoices();
  const db = getDb();

  const invRows = db
    .prepare(
      `SELECT id, status, total_ttc_cents, amount_paid_cents, remaining_cents
       FROM invoices
       WHERE company_id = ? AND status NOT IN ('Brouillon', 'Annulée')`
    )
    .all(companyId) as Array<{
    id: number;
    status: string;
    total_ttc_cents: number;
    amount_paid_cents: number;
    remaining_cents: number;
  }>;

  let totalInvoicedCents = 0;
  let totalPaidCents = 0;
  let outstandingCents = 0;
  let unpaidInvoicesCount = 0;
  let partialInvoicesCount = 0;
  let paidInvoicesCount = 0;
  let overdueInvoicesCount = 0;

  for (const inv of invRows) {
    totalInvoicedCents += inv.total_ttc_cents;
    totalPaidCents += inv.amount_paid_cents;
    outstandingCents += inv.remaining_cents;

    const pStatus = computeInvoicePaymentStatus(
      inv.amount_paid_cents,
      inv.total_ttc_cents,
      inv.status
    );
    if (pStatus === 'Non payée') unpaidInvoicesCount += 1;
    else if (pStatus === 'Partiellement payée') partialInvoicesCount += 1;
    else paidInvoicesCount += 1;

    if (inv.status === 'En retard') overdueInvoicesCount += 1;
  }

  const payRows = db
    .prepare(
      `SELECT
        p.id,
        p.receipt_reference,
        p.invoice_id,
        i.reference AS invoice_reference,
        i.status AS invoice_status,
        i.total_ttc_cents AS invoice_total_ttc_cents,
        i.amount_paid_cents AS invoice_amount_paid_cents,
        p.amount_cents,
        p.payment_date,
        p.payment_method,
        p.payment_reference,
        p.created_at
       FROM payments p
       INNER JOIN invoices i ON i.id = p.invoice_id
       WHERE p.company_id = ?
         AND p.is_voided = 0
         AND i.status NOT IN ('Brouillon', 'Annulée')
       ORDER BY p.payment_date DESC, p.id DESC`
    )
    .all(companyId) as Array<{
    id: number;
    receipt_reference: string;
    invoice_id: number;
    invoice_reference: string;
    invoice_status: string;
    invoice_total_ttc_cents: number;
    invoice_amount_paid_cents: number;
    amount_cents: number;
    payment_date: string;
    payment_method: PaymentMethod;
    payment_reference: string | null;
    created_at: string;
  }>;

  const payments: ClientPaymentItemDto[] = payRows.map((p) => ({
    id: p.id,
    receiptReference: p.receipt_reference,
    invoiceId: p.invoice_id,
    invoiceReference: p.invoice_reference,
    invoiceStatus: p.invoice_status,
    invoicePaymentStatus: computeInvoicePaymentStatus(
      p.invoice_amount_paid_cents,
      p.invoice_total_ttc_cents,
      p.invoice_status
    ),
    amount: centsToAmount(p.amount_cents),
    paymentDate: p.payment_date,
    paymentMethod: p.payment_method,
    paymentReference: p.payment_reference,
    createdAt: p.created_at,
  }));

  return {
    summary: {
      totalInvoiced: centsToAmount(totalInvoicedCents),
      totalPaid: centsToAmount(totalPaidCents),
      outstandingBalance: centsToAmount(outstandingCents),
      paymentProgressPercent: computePaymentProgressPercent(
        totalPaidCents,
        totalInvoicedCents
      ),
      invoicesCount: invRows.length,
      unpaidInvoicesCount,
      partialInvoicesCount,
      paidInvoicesCount,
      overdueInvoicesCount,
      activePaymentsCount: payments.length,
    },
    payments,
  };
}

export function getClientPaymentById(
  companyId: number,
  paymentId: number
): PaymentDto {
  const db = getDb();
  const row = db
    .prepare(
      `${PAYMENT_SELECT_SQL}
       WHERE p.id = ? AND p.company_id = ? AND p.is_voided = 0 AND i.status != 'Brouillon'`
    )
    .get(paymentId, companyId) as PaymentRow | undefined;

  if (!row) {
    throw new FinanceServiceError('Reçu de paiement introuvable.', 404);
  }

  // Strictly sanitize Admin-only fields before returning to Client Portal or Client Receipt PDF
  const mapped = mapPaymentRow(row);
  return {
    ...mapped,
    observation: null,
    voidReason: null,
    voidedAt: null,
    lastCorrectionReason: null,
    correctedAt: null,
    createdByAdminId: null,
  };
}

export function recordPayment(input: {
  invoiceId: number;
  amount: number;
  paymentDate?: string;
  paymentMethod: PaymentMethod;
  paymentReference?: string | null;
  observation?: string | null;
  idempotencyKey?: string | null;
  allowOverpaymentConfirmed?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): PaymentDto {
  const db = getDb();
  const settings = getFinancialSettings();

  if (!PAYMENT_METHODS.includes(input.paymentMethod)) {
    throw new FinanceServiceError('Mode de paiement invalide.', 400);
  }

  const amount = assertFiniteRange(
    Number(input.amount),
    0.01,
    100_000_000,
    'Le montant du paiement doit être strictement positif.'
  );
  const amountCents = amountToCents(amount);
  const paymentDate = input.paymentDate
    ? validateIsoDate(input.paymentDate, 'La date de paiement')
    : getCasablancaToday();
  const paymentReference = input.paymentReference?.trim() || null;
  const observation = input.observation?.trim() || null;
  const idempotencyKey = input.idempotencyKey?.trim() || null;

  let createdPaymentId = 0;

  db.transaction(() => {
    const invoice = db
      .prepare(
        `SELECT i.id, i.reference, i.company_id, i.status, i.total_ttc_cents,
                i.amount_paid_cents, i.remaining_cents, c.company_name
         FROM invoices i
         INNER JOIN companies c ON c.id = i.company_id
         WHERE i.id = ?`
      )
      .get(input.invoiceId) as
      | {
          id: number;
          reference: string;
          company_id: number;
          status: string;
          total_ttc_cents: number;
          amount_paid_cents: number;
          remaining_cents: number;
          company_name: string;
        }
      | undefined;

    if (!invoice) {
      throw new FinanceServiceError('Facture introuvable.', 404);
    }

    if (invoice.status === 'Brouillon') {
      throw new FinanceServiceError(
        'Impossible d’enregistrer un paiement sur une facture au statut Brouillon. Émettez d’abord la facture.',
        400
      );
    }
    if (invoice.status === 'Annulée') {
      throw new FinanceServiceError(
        'Impossible d’enregistrer un paiement sur une facture annulée.',
        400
      );
    }

    // 1. Check idempotency key duplicate
    if (idempotencyKey) {
      const existingKey = db
        .prepare('SELECT id FROM payments WHERE idempotency_key = ?')
        .get(idempotencyKey) as { id: number } | undefined;
      if (existingKey) {
        throw new FinanceServiceError(
          'Paiement en double détecté : cette opération a déjà été enregistrée.',
          409
        );
      }
    }

    // 2. Check exact accidental duplicate entry (same invoice, amount, date, method, reference)
    const duplicateSameEntry = db
      .prepare(
        `SELECT id, receipt_reference FROM payments
         WHERE invoice_id = ?
           AND is_voided = 0
           AND amount_cents = ?
           AND payment_date = ?
           AND payment_method = ?
           AND COALESCE(LOWER(TRIM(payment_reference)), '') = COALESCE(LOWER(TRIM(?)), '')`
      )
      .get(
        input.invoiceId,
        amountCents,
        paymentDate,
        input.paymentMethod,
        paymentReference || ''
      ) as { id: number; receipt_reference: string } | undefined;

    if (duplicateSameEntry) {
      throw new FinanceServiceError(
        `Un paiement identique (${duplicateSameEntry.receipt_reference}) a déjà été enregistré pour cette facture à cette date.`,
        409
      );
    }

    // 3. Overpayment guard based on actual active payments sum
    const activeSumRow = db
      .prepare(
        'SELECT COALESCE(SUM(amount_cents), 0) AS total_paid_cents FROM payments WHERE invoice_id = ? AND is_voided = 0'
      )
      .get(input.invoiceId) as { total_paid_cents: number };
    const currentRemainingCents = Math.max(
      0,
      invoice.total_ttc_cents - activeSumRow.total_paid_cents
    );

    if (amountCents > currentRemainingCents) {
      if (!settings.allowOverpaymentWithConfirmation) {
        throw new FinanceServiceError(
          `Le montant saisi (${centsToAmount(amountCents)} MAD) dépasse le reste à payer (${centsToAmount(currentRemainingCents)} MAD).`,
          400
        );
      }
      if (!input.allowOverpaymentConfirmed) {
        throw new FinanceServiceError(
          `Le montant saisi (${centsToAmount(amountCents)} MAD) dépasse le reste à payer (${centsToAmount(currentRemainingCents)} MAD). Confirmez le trop-perçu si cette opération est intentionnelle.`,
          400
        );
      }
    }

    const receiptReference = generateNextReceiptReference(paymentDate);
    const payInfo = db
      .prepare(
        `INSERT INTO payments (
          receipt_reference, invoice_id, company_id, amount_cents,
          payment_date, payment_method, payment_reference, observation,
          idempotency_key, created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        receiptReference,
        input.invoiceId,
        invoice.company_id,
        amountCents,
        paymentDate,
        input.paymentMethod,
        paymentReference,
        observation,
        idempotencyKey,
        input.actorId
      );

    createdPaymentId = Number(payInfo.lastInsertRowid);

    const recalculated = recalculateInvoiceFromPayments(
      db,
      input.invoiceId,
      'RECORD'
    );

    // Automatically post INFLOW in cabinet treasury
    db.prepare(
      `INSERT INTO cash_movements (
        movement_type, direction, source_type, source_id, company_id,
        amount_cents, movement_date, payment_method, reference, label, notes,
        created_by_admin_id
      ) VALUES ('INFLOW', 'IN', 'PAYMENT', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      createdPaymentId,
      invoice.company_id,
      amountCents,
      paymentDate,
      input.paymentMethod,
      receiptReference,
      `Encaissement facture ${invoice.reference} — ${invoice.company_name}`,
      paymentReference ? `Réf. : ${paymentReference}` : observation,
      input.actorId
    );

    addPaymentHistoryEntry(db, {
      paymentId: createdPaymentId,
      invoiceId: input.invoiceId,
      companyId: invoice.company_id,
      action: 'CREATE',
      amountCents,
      paymentDate,
      paymentMethod: input.paymentMethod,
      paymentReference,
      reason: null,
      snapshot: {
        receiptReference,
        amountCents,
        paymentDate,
        paymentMethod: input.paymentMethod,
        paymentReference,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    addInvoiceHistoryEntry({
      invoiceId: input.invoiceId,
      action: 'PAYMENT_RECORD',
      summary: `Paiement enregistré (${receiptReference}) : ${centsToAmount(amountCents)} MAD via ${input.paymentMethod}`,
      details: {
        paymentId: createdPaymentId,
        receiptReference,
        amountCents,
        newStatus: recalculated.status,
        remainingCents: recalculated.remainingCents,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'PAYMENT_RECORD',
      targetType: 'PAYMENT',
      targetId: createdPaymentId,
      details: {
        receiptReference,
        invoiceId: input.invoiceId,
        invoiceReference: invoice.reference,
        companyId: invoice.company_id,
        amountCents,
        paymentMethod: input.paymentMethod,
        overpaymentConfirmed: Boolean(input.allowOverpaymentConfirmed),
      },
      ipAddress: input.ipAddress,
    });
  })();

  return getAdminPaymentById(createdPaymentId);
}

export function updatePayment(input: {
  paymentId: number;
  amount?: number;
  paymentDate?: string;
  paymentMethod?: PaymentMethod;
  paymentReference?: string | null;
  observation?: string | null;
  editReason: string;
  allowOverpaymentConfirmed?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): PaymentDto {
  const db = getDb();
  const settings = getFinancialSettings();

  const editReason = (input.editReason || '').trim();
  if (editReason.length < 3) {
    throw new FinanceServiceError(
      'Le motif de correction du paiement est obligatoire (au moins 3 caractères).',
      400
    );
  }

  db.transaction(() => {
    const payment = db
      .prepare('SELECT * FROM payments WHERE id = ?')
      .get(input.paymentId) as
      | {
          id: number;
          receipt_reference: string;
          invoice_id: number;
          company_id: number;
          amount_cents: number;
          payment_date: string;
          payment_method: PaymentMethod;
          payment_reference: string | null;
          observation: string | null;
          is_voided: number;
        }
      | undefined;

    if (!payment) {
      throw new FinanceServiceError('Paiement introuvable.', 404);
    }
    if (payment.is_voided === 1) {
      throw new FinanceServiceError(
        'Un paiement annulé ne peut plus être modifié.',
        400
      );
    }

    const invoice = db
      .prepare(
        `SELECT i.id, i.reference, i.status, i.total_ttc_cents, c.company_name
         FROM invoices i
         INNER JOIN companies c ON c.id = i.company_id
         WHERE i.id = ?`
      )
      .get(payment.invoice_id) as {
      id: number;
      reference: string;
      status: string;
      total_ttc_cents: number;
      company_name: string;
    };

    if (invoice.status === 'Annulée' || invoice.status === 'Brouillon') {
      throw new FinanceServiceError(
        'Impossible de modifier un paiement rattaché à une facture brouillon ou annulée.',
        400
      );
    }

    const nextMethod = input.paymentMethod ?? payment.payment_method;
    if (!PAYMENT_METHODS.includes(nextMethod)) {
      throw new FinanceServiceError('Mode de paiement invalide.', 400);
    }

    const nextAmountCents =
      input.amount !== undefined
        ? amountToCents(
            assertFiniteRange(
              Number(input.amount),
              0.01,
              100_000_000,
              'Le montant du paiement doit être strictement positif.'
            )
          )
        : payment.amount_cents;

    const nextPaymentDate =
      input.paymentDate !== undefined
        ? validateIsoDate(input.paymentDate, 'La date de paiement')
        : payment.payment_date;

    const nextPaymentReference =
      input.paymentReference !== undefined
        ? input.paymentReference?.trim() || null
        : payment.payment_reference;

    const nextObservation =
      input.observation !== undefined
        ? input.observation?.trim() || null
        : payment.observation;

    // Duplicate entry guard excluding this payment id
    const duplicateOther = db
      .prepare(
        `SELECT id, receipt_reference FROM payments
         WHERE invoice_id = ?
           AND id != ?
           AND is_voided = 0
           AND amount_cents = ?
           AND payment_date = ?
           AND payment_method = ?
           AND COALESCE(LOWER(TRIM(payment_reference)), '') = COALESCE(LOWER(TRIM(?)), '')`
      )
      .get(
        payment.invoice_id,
        payment.id,
        nextAmountCents,
        nextPaymentDate,
        nextMethod,
        nextPaymentReference || ''
      ) as { id: number; receipt_reference: string } | undefined;

    if (duplicateOther) {
      throw new FinanceServiceError(
        `Un paiement identique (${duplicateOther.receipt_reference}) existe déjà sur cette facture.`,
        409
      );
    }

    // Overpayment guard excluding current payment's previous amount
    const otherPaidRow = db
      .prepare(
        'SELECT COALESCE(SUM(amount_cents), 0) AS other_paid_cents FROM payments WHERE invoice_id = ? AND is_voided = 0 AND id != ?'
      )
      .get(payment.invoice_id, payment.id) as { other_paid_cents: number };

    const remainingBeforeThisCents = Math.max(
      0,
      invoice.total_ttc_cents - otherPaidRow.other_paid_cents
    );

    if (nextAmountCents > remainingBeforeThisCents) {
      if (!settings.allowOverpaymentWithConfirmation) {
        throw new FinanceServiceError(
          `Le montant corrigé (${centsToAmount(nextAmountCents)} MAD) dépasse le solde restant (${centsToAmount(remainingBeforeThisCents)} MAD).`,
          400
        );
      }
      if (!input.allowOverpaymentConfirmed) {
        throw new FinanceServiceError(
          `Le montant corrigé (${centsToAmount(nextAmountCents)} MAD) dépasse le solde restant (${centsToAmount(remainingBeforeThisCents)} MAD). Confirmez le trop-perçu si cette opération est intentionnelle.`,
          400
        );
      }
    }

    db.prepare(
      `UPDATE payments SET
        amount_cents = ?,
        payment_date = ?,
        payment_method = ?,
        payment_reference = ?,
        observation = ?,
        updated_at = datetime('now'),
        corrected_at = datetime('now'),
        last_correction_reason = ?
       WHERE id = ?`
    ).run(
      nextAmountCents,
      nextPaymentDate,
      nextMethod,
      nextPaymentReference,
      nextObservation,
      editReason,
      payment.id
    );

    // Sync treasury cash movement row for this payment
    db.prepare(
      `UPDATE cash_movements SET
        amount_cents = ?,
        movement_date = ?,
        payment_method = ?,
        notes = ?
       WHERE source_type = 'PAYMENT' AND source_id = ?`
    ).run(
      nextAmountCents,
      nextPaymentDate,
      nextMethod,
      nextPaymentReference ? `Réf. : ${nextPaymentReference}` : nextObservation,
      payment.id
    );

    const recalculated = recalculateInvoiceFromPayments(
      db,
      payment.invoice_id,
      'REBALANCE'
    );

    addPaymentHistoryEntry(db, {
      paymentId: payment.id,
      invoiceId: payment.invoice_id,
      companyId: payment.company_id,
      action: 'UPDATE',
      amountCents: nextAmountCents,
      paymentDate: nextPaymentDate,
      paymentMethod: nextMethod,
      paymentReference: nextPaymentReference,
      reason: editReason,
      snapshot: {
        previous: {
          amountCents: payment.amount_cents,
          paymentDate: payment.payment_date,
          paymentMethod: payment.payment_method,
          paymentReference: payment.payment_reference,
          observation: payment.observation,
        },
        next: {
          amountCents: nextAmountCents,
          paymentDate: nextPaymentDate,
          paymentMethod: nextMethod,
          paymentReference: nextPaymentReference,
          observation: nextObservation,
        },
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    addInvoiceHistoryEntry({
      invoiceId: payment.invoice_id,
      action: 'PAYMENT_UPDATE',
      summary: `Paiement ${payment.receipt_reference} corrigé (${centsToAmount(payment.amount_cents)} → ${centsToAmount(nextAmountCents)} MAD) : ${editReason}`,
      details: {
        paymentId: payment.id,
        receiptReference: payment.receipt_reference,
        previousAmountCents: payment.amount_cents,
        newAmountCents: nextAmountCents,
        newStatus: recalculated.status,
        remainingCents: recalculated.remainingCents,
        reason: editReason,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'PAYMENT_UPDATE',
      targetType: 'PAYMENT',
      targetId: payment.id,
      details: {
        receiptReference: payment.receipt_reference,
        invoiceId: payment.invoice_id,
        invoiceReference: invoice.reference,
        previousAmountCents: payment.amount_cents,
        newAmountCents: nextAmountCents,
        reason: editReason,
      },
      ipAddress: input.ipAddress,
    });
  })();

  syncOverdueInvoices();
  return getAdminPaymentById(input.paymentId);
}

export function voidPayment(input: {
  paymentId: number;
  reason: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): PaymentDto {
  const db = getDb();
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new FinanceServiceError(
      'Le motif d’annulation du paiement est obligatoire (au moins 3 caractères).',
      400
    );
  }

  db.transaction(() => {
    const payment = db
      .prepare('SELECT * FROM payments WHERE id = ?')
      .get(input.paymentId) as
      | {
          id: number;
          receipt_reference: string;
          invoice_id: number;
          company_id: number;
          amount_cents: number;
          payment_date: string;
          payment_method: string;
          payment_reference: string | null;
          is_voided: number;
        }
      | undefined;

    if (!payment) {
      throw new FinanceServiceError('Paiement introuvable.', 404);
    }
    if (payment.is_voided === 1) {
      throw new FinanceServiceError('Ce paiement est déjà annulé.', 400);
    }

    db.prepare(
      `UPDATE payments SET
        is_voided = 1,
        void_reason = ?,
        voided_at = datetime('now'),
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(reason, input.paymentId);

    // Remove the linked treasury inflow entry for voided payment
    db.prepare(
      "DELETE FROM cash_movements WHERE source_type = 'PAYMENT' AND source_id = ?"
    ).run(input.paymentId);

    const recalculated = recalculateInvoiceFromPayments(
      db,
      payment.invoice_id,
      'REBALANCE'
    );

    addPaymentHistoryEntry(db, {
      paymentId: payment.id,
      invoiceId: payment.invoice_id,
      companyId: payment.company_id,
      action: 'VOID',
      amountCents: payment.amount_cents,
      paymentDate: payment.payment_date,
      paymentMethod: payment.payment_method,
      paymentReference: payment.payment_reference,
      reason,
      snapshot: {
        receiptReference: payment.receipt_reference,
        voidReason: reason,
        invoiceStatusAfter: recalculated.status,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    addInvoiceHistoryEntry({
      invoiceId: payment.invoice_id,
      action: 'PAYMENT_VOID',
      summary: `Paiement ${payment.receipt_reference} annulé (${centsToAmount(payment.amount_cents)} MAD) : ${reason}`,
      details: {
        paymentId: payment.id,
        receiptReference: payment.receipt_reference,
        reason,
        newStatus: recalculated.status,
        remainingCents: recalculated.remainingCents,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'PAYMENT_VOID',
      targetType: 'PAYMENT',
      targetId: payment.id,
      details: {
        receiptReference: payment.receipt_reference,
        invoiceId: payment.invoice_id,
        reason,
      },
      ipAddress: input.ipAddress,
    });
  })();

  syncOverdueInvoices();
  return getAdminPaymentById(input.paymentId);
}

async function addPaymentHistoryEntryAsync(
  executor: DbQueryable,
  params: {
    paymentId: number;
    invoiceId: number;
    companyId: number;
    action: 'CREATE' | 'UPDATE' | 'VOID';
    amountCents: number;
    paymentDate: string;
    paymentMethod: string;
    paymentReference: string | null;
    reason: string | null;
    snapshot: Record<string, unknown> | null;
    actorId: number | null;
    actorLabel: string;
  }
): Promise<void> {
  await executor.execute(
    `INSERT INTO payment_history (
      payment_id, invoice_id, company_id, action, amount_cents,
      payment_date, payment_method, payment_reference, reason,
      snapshot_json, actor_id, actor_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.paymentId,
      params.invoiceId,
      params.companyId,
      params.action,
      params.amountCents,
      params.paymentDate,
      params.paymentMethod,
      params.paymentReference,
      params.reason,
      params.snapshot ? JSON.stringify(params.snapshot) : null,
      params.actorId,
      params.actorLabel,
    ]
  );
}

async function recalculateInvoiceFromPaymentsAsync(
  executor: DbQueryable,
  invoiceId: number,
  mode: 'RECORD' | 'REBALANCE'
): Promise<{ paidCents: number; remainingCents: number; status: string }> {
  const invoice = await executor.queryOne<{
    id: number;
    total_ttc_cents: number | string;
    status: string;
    due_date: string | null;
  }>('SELECT id, total_ttc_cents, status, due_date FROM invoices WHERE id = ?', [
    invoiceId,
  ]);

  if (!invoice) {
    throw new FinanceServiceError('Facture introuvable.', 404);
  }

  const totalTtcCents = Number(invoice.total_ttc_cents || 0);
  const sumRow = await executor.queryOne<{ total_paid_cents: number | string }>(
    'SELECT COALESCE(SUM(amount_cents), 0) AS total_paid_cents FROM payments WHERE invoice_id = ? AND is_voided = 0',
    [invoiceId]
  );

  const paidCents = Math.max(0, Number(sumRow?.total_paid_cents || 0));
  const remainingCents = Math.max(0, totalTtcCents - paidCents);

  let nextStatus = invoice.status;
  if (invoice.status !== 'Brouillon' && invoice.status !== 'Annulée') {
    if (mode === 'RECORD') {
      nextStatus =
        paidCents >= totalTtcCents && totalTtcCents > 0
          ? 'Payée'
          : paidCents > 0
            ? 'Partiellement payée'
            : 'Émise';
    } else {
      const today = getCasablancaToday();
      if (paidCents >= totalTtcCents && totalTtcCents > 0) {
        nextStatus = 'Payée';
      } else if (invoice.due_date && invoice.due_date < today) {
        nextStatus = 'En retard';
      } else if (paidCents > 0) {
        nextStatus = 'Partiellement payée';
      } else if (invoice.status === 'Envoyée') {
        nextStatus = 'Envoyée';
      } else {
        nextStatus = 'Émise';
      }
    }
  }

  await executor.execute(
    `UPDATE invoices SET
      amount_paid_cents = ?,
      remaining_cents = ?,
      status = ?,
      updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [paidCents, remainingCents, nextStatus, invoiceId]
  );

  return { paidCents, remainingCents, status: nextStatus };
}

async function generateNextReceiptReferenceAsync(
  paymentDate: string,
  tx: DbQueryable
): Promise<string> {
  const settings = await getFinancialSettingsAsync(tx);
  const year = Number(paymentDate.slice(0, 4)) || new Date().getFullYear();

  await tx.execute(
    'INSERT INTO payment_sequences (year, last_number) VALUES (?, 0) ON CONFLICT (year) DO NOTHING',
    [year]
  );

  const updated = await tx.queryOne<{ last_number: number | string }>(
    'UPDATE payment_sequences SET last_number = last_number + 1 WHERE year = ? RETURNING last_number',
    [year]
  );
  const nextSeq = Number(updated?.last_number || 1);
  const padded = String(nextSeq).padStart(settings.invoiceNumberPadding, '0');
  return `${settings.receiptPrefix}-${year}-${padded}`;
}

export async function listAdminPaymentsAsync(params: {
  companyId?: number;
  invoiceId?: number;
  paymentMethod?: string;
  paymentStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  includeVoided?: boolean;
  search?: string;
}): Promise<PaymentDto[]> {
  const db = await getAsyncDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  const psRaw = (params.paymentStatus || '').trim();
  const psNorm = psRaw.toUpperCase();

  if (psNorm === 'VOIDED' || psRaw === 'Annulé') {
    conditions.push('p.is_voided = 1');
  } else if (!params.includeVoided) {
    conditions.push('p.is_voided = 0');
  }

  if (psRaw && psNorm !== 'ALL' && psNorm !== 'VOIDED' && psRaw !== 'Annulé') {
    if (psRaw === 'Non payée' || psNorm === 'UNPAID') {
      conditions.push("i.status != 'Annulée' AND i.amount_paid_cents = 0");
    } else if (psRaw === 'Partiellement payée' || psNorm === 'PARTIAL') {
      conditions.push(
        "i.status != 'Annulée' AND i.amount_paid_cents > 0 AND i.remaining_cents > 0"
      );
    } else if (psRaw === 'Payée' || psNorm === 'PAID') {
      conditions.push(
        "i.status != 'Annulée' AND i.total_ttc_cents > 0 AND i.amount_paid_cents >= i.total_ttc_cents"
      );
    }
  }

  if (params.companyId && params.companyId > 0) {
    conditions.push('p.company_id = ?');
    queryParams.push(params.companyId);
  }
  if (params.invoiceId && params.invoiceId > 0) {
    conditions.push('p.invoice_id = ?');
    queryParams.push(params.invoiceId);
  }
  if (
    params.paymentMethod &&
    params.paymentMethod !== 'ALL' &&
    PAYMENT_METHODS.includes(params.paymentMethod as PaymentMethod)
  ) {
    conditions.push('p.payment_method = ?');
    queryParams.push(params.paymentMethod);
  }
  if (params.dateFrom) {
    conditions.push('p.payment_date >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push('p.payment_date <= ?');
    queryParams.push(params.dateTo);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      `(${sqlLowerLike('p.receipt_reference')} OR ${sqlLowerLike('i.reference')} OR ${sqlLowerLike('c.company_name')} OR ${sqlLowerLike("COALESCE(p.payment_reference, '')")})`
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await db.queryAll<PaymentRow>(
    `${PAYMENT_SELECT_SQL}
     ${whereClause}
     ORDER BY p.payment_date DESC, p.id DESC`,
    queryParams
  );

  return rows.map(mapPaymentRow);
}

export async function getAdminPaymentByIdAsync(
  paymentId: number,
  queryable?: DbQueryable
): Promise<PaymentDto> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const row = await executor.queryOne<PaymentRow>(
    `${PAYMENT_SELECT_SQL} WHERE p.id = ?`,
    [paymentId]
  );
  if (!row) {
    throw new FinanceServiceError('Paiement introuvable.', 404);
  }
  return mapPaymentRow(row);
}

export async function getPaymentHistoryAsync(
  paymentId: number
): Promise<PaymentHistoryDto[]> {
  const db = await getAsyncDb();
  const exists = await db.queryOne<{ id: number }>(
    'SELECT id FROM payments WHERE id = ?',
    [paymentId]
  );
  if (!exists) {
    throw new FinanceServiceError('Paiement introuvable.', 404);
  }

  const rows = await db.queryAll<{
    id: number;
    payment_id: number;
    invoice_id: number;
    company_id: number;
    action: 'CREATE' | 'UPDATE' | 'VOID';
    amount_cents: number | string;
    payment_date: string;
    payment_method: string;
    payment_reference: string | null;
    reason: string | null;
    snapshot_json: string | null;
    actor_id: number | null;
    actor_label: string;
    created_at: string;
  }>(
    `SELECT id, payment_id, invoice_id, company_id, action, amount_cents,
            payment_date, payment_method, payment_reference, reason,
            snapshot_json, actor_id, actor_label, created_at
     FROM payment_history
     WHERE payment_id = ?
     ORDER BY id DESC`,
    [paymentId]
  );

  return rows.map((r) => {
    let snapshot: Record<string, unknown> | null = null;
    if (r.snapshot_json) {
      try {
        snapshot = JSON.parse(r.snapshot_json) as Record<string, unknown>;
      } catch {
        snapshot = null;
      }
    }
    const amountCents = Number(r.amount_cents || 0);
    return {
      id: Number(r.id),
      paymentId: Number(r.payment_id),
      invoiceId: Number(r.invoice_id),
      companyId: Number(r.company_id),
      action: r.action,
      amount: centsToAmount(amountCents),
      amountCents,
      paymentDate: r.payment_date,
      paymentMethod: r.payment_method,
      paymentReference: r.payment_reference,
      reason: r.reason,
      snapshot,
      actorId:
        r.actor_id !== null && r.actor_id !== undefined ? Number(r.actor_id) : null,
      actorLabel: r.actor_label,
      createdAt: r.created_at,
    };
  });
}

export async function getAdminPaymentsOverviewAsync(params?: {
  companyId?: number;
  dateFrom?: string;
  dateTo?: string;
  paymentStatus?: string;
}): Promise<AdminPaymentsOverviewDto> {
  await syncOverdueInvoicesAsync();
  const db = await getAsyncDb();

  const invConditions: string[] = ["i.status NOT IN ('Brouillon', 'Annulée')"];
  const invParams: unknown[] = [];

  if (params?.companyId && params.companyId > 0) {
    invConditions.push('i.company_id = ?');
    invParams.push(params.companyId);
  }
  if (params?.dateFrom) {
    invConditions.push('i.issue_date >= ?');
    invParams.push(params.dateFrom);
  }
  if (params?.dateTo) {
    invConditions.push('i.issue_date <= ?');
    invParams.push(params.dateTo);
  }

  const psRaw = (params?.paymentStatus || '').trim();
  const psNorm = psRaw.toUpperCase();
  if (psRaw === 'Non payée' || psNorm === 'UNPAID') {
    invConditions.push('i.amount_paid_cents = 0');
  } else if (psRaw === 'Partiellement payée' || psNorm === 'PARTIAL') {
    invConditions.push('i.amount_paid_cents > 0 AND i.remaining_cents > 0');
  } else if (psRaw === 'Payée' || psNorm === 'PAID') {
    invConditions.push('i.total_ttc_cents > 0 AND i.amount_paid_cents >= i.total_ttc_cents');
  }

  const invRows = await db.queryAll<{
    id: number;
    company_id: number;
    company_name: string;
    if_number: string;
    status: string;
    total_ttc_cents: number | string;
    amount_paid_cents: number | string;
    remaining_cents: number | string;
  }>(
    `SELECT
      i.id,
      i.company_id,
      c.company_name,
      c.if_number,
      i.status,
      i.total_ttc_cents,
      i.amount_paid_cents,
      i.remaining_cents
     FROM invoices i
     INNER JOIN companies c ON c.id = i.company_id
     WHERE ${invConditions.join(' AND ')}
     ORDER BY c.company_name ASC, i.id DESC`,
    invParams
  );

  const payConditions: string[] = [];
  const payParams: unknown[] = [];
  if (params?.companyId && params.companyId > 0) {
    payConditions.push('p.company_id = ?');
    payParams.push(params.companyId);
  }
  if (params?.dateFrom) {
    payConditions.push('p.payment_date >= ?');
    payParams.push(params.dateFrom);
  }
  if (params?.dateTo) {
    payConditions.push('p.payment_date <= ?');
    payParams.push(params.dateTo);
  }
  const payWhere =
    payConditions.length > 0 ? `WHERE ${payConditions.join(' AND ')}` : '';

  const payStatsRows = await db.queryAll<{
    company_id: number;
    active_count: number | string;
    voided_count: number | string;
    last_payment_date: string | null;
  }>(
    `SELECT
      p.company_id,
      SUM(CASE WHEN p.is_voided = 0 THEN 1 ELSE 0 END) AS active_count,
      SUM(CASE WHEN p.is_voided = 1 THEN 1 ELSE 0 END) AS voided_count,
      MAX(CASE WHEN p.is_voided = 0 THEN p.payment_date ELSE NULL END) AS last_payment_date
     FROM payments p
     ${payWhere}
     GROUP BY p.company_id`,
    payParams
  );

  const payStatsByCompany = new Map<
    number,
    { activeCount: number; voidedCount: number; lastPaymentDate: string | null }
  >();
  let activePaymentsCount = 0;
  let voidedPaymentsCount = 0;
  for (const row of payStatsRows) {
    const activeCount = Number(row.active_count || 0);
    const voidedCount = Number(row.voided_count || 0);
    payStatsByCompany.set(Number(row.company_id), {
      activeCount,
      voidedCount,
      lastPaymentDate: row.last_payment_date || null,
    });
    activePaymentsCount += activeCount;
    voidedPaymentsCount += voidedCount;
  }

  let totalInvoicedCents = 0;
  let totalCollectedCents = 0;
  let outstandingCents = 0;
  let unpaidInvoicesCount = 0;
  let partialInvoicesCount = 0;
  let paidInvoicesCount = 0;

  const clientMap = new Map<
    number,
    {
      companyId: number;
      companyName: string;
      companyIf: string;
      invoicesCount: number;
      unpaidCount: number;
      partialCount: number;
      paidCount: number;
      overdueCount: number;
      invoicedCents: number;
      collectedCents: number;
      remainingCents: number;
    }
  >();

  for (const inv of invRows) {
    const companyId = Number(inv.company_id);
    const ttcCents = Number(inv.total_ttc_cents || 0);
    const paidCents = Number(inv.amount_paid_cents || 0);
    const remCents = Number(inv.remaining_cents || 0);

    totalInvoicedCents += ttcCents;
    totalCollectedCents += paidCents;
    outstandingCents += remCents;

    const pStatus = computeInvoicePaymentStatus(paidCents, ttcCents, inv.status);
    if (pStatus === 'Non payée') unpaidInvoicesCount += 1;
    else if (pStatus === 'Partiellement payée') partialInvoicesCount += 1;
    else paidInvoicesCount += 1;

    let entry = clientMap.get(companyId);
    if (!entry) {
      entry = {
        companyId,
        companyName: inv.company_name,
        companyIf: inv.if_number,
        invoicesCount: 0,
        unpaidCount: 0,
        partialCount: 0,
        paidCount: 0,
        overdueCount: 0,
        invoicedCents: 0,
        collectedCents: 0,
        remainingCents: 0,
      };
      clientMap.set(companyId, entry);
    }

    entry.invoicesCount += 1;
    if (pStatus === 'Non payée') entry.unpaidCount += 1;
    else if (pStatus === 'Partiellement payée') entry.partialCount += 1;
    else entry.paidCount += 1;
    if (inv.status === 'En retard') entry.overdueCount += 1;

    entry.invoicedCents += ttcCents;
    entry.collectedCents += paidCents;
    entry.remainingCents += remCents;
  }

  const clients: AdminPaymentClientSummaryDto[] = Array.from(clientMap.values())
    .map((c) => {
      const stats = payStatsByCompany.get(c.companyId);
      return {
        companyId: c.companyId,
        companyName: c.companyName,
        companyIf: c.companyIf,
        invoicesCount: c.invoicesCount,
        unpaidCount: c.unpaidCount,
        partialCount: c.partialCount,
        paidCount: c.paidCount,
        overdueCount: c.overdueCount,
        totalInvoiced: centsToAmount(c.invoicedCents),
        totalCollected: centsToAmount(c.collectedCents),
        outstandingBalance: centsToAmount(c.remainingCents),
        paymentProgressPercent: computePaymentProgressPercent(
          c.collectedCents,
          c.invoicedCents
        ),
        activePaymentsCount: stats?.activeCount ?? 0,
        lastPaymentDate: stats?.lastPaymentDate ?? null,
      };
    })
    .sort(
      (a, b) =>
        b.outstandingBalance - a.outstandingBalance ||
        a.companyName.localeCompare(b.companyName)
    );

  return {
    totals: {
      totalInvoiced: centsToAmount(totalInvoicedCents),
      totalCollected: centsToAmount(totalCollectedCents),
      outstandingBalance: centsToAmount(outstandingCents),
      paymentProgressPercent: computePaymentProgressPercent(
        totalCollectedCents,
        totalInvoicedCents
      ),
      clientsCount: clients.length,
      invoicesCount: invRows.length,
      unpaidInvoicesCount,
      partialInvoicesCount,
      paidInvoicesCount,
      activePaymentsCount,
      voidedPaymentsCount,
    },
    clients,
  };
}

export async function getClientPaymentsOverviewAsync(
  companyId: number
): Promise<ClientPaymentOverviewDto> {
  await syncOverdueInvoicesAsync();
  const db = await getAsyncDb();

  const invRows = await db.queryAll<{
    id: number;
    status: string;
    total_ttc_cents: number | string;
    amount_paid_cents: number | string;
    remaining_cents: number | string;
  }>(
    `SELECT id, status, total_ttc_cents, amount_paid_cents, remaining_cents
     FROM invoices
     WHERE company_id = ? AND status NOT IN ('Brouillon', 'Annulée')`,
    [companyId]
  );

  let totalInvoicedCents = 0;
  let totalPaidCents = 0;
  let outstandingCents = 0;
  let unpaidInvoicesCount = 0;
  let partialInvoicesCount = 0;
  let paidInvoicesCount = 0;
  let overdueInvoicesCount = 0;

  for (const inv of invRows) {
    const ttcCents = Number(inv.total_ttc_cents || 0);
    const paidCents = Number(inv.amount_paid_cents || 0);
    const remCents = Number(inv.remaining_cents || 0);

    totalInvoicedCents += ttcCents;
    totalPaidCents += paidCents;
    outstandingCents += remCents;

    const pStatus = computeInvoicePaymentStatus(paidCents, ttcCents, inv.status);
    if (pStatus === 'Non payée') unpaidInvoicesCount += 1;
    else if (pStatus === 'Partiellement payée') partialInvoicesCount += 1;
    else paidInvoicesCount += 1;

    if (inv.status === 'En retard') overdueInvoicesCount += 1;
  }

  const payRows = await db.queryAll<{
    id: number;
    receipt_reference: string;
    invoice_id: number;
    invoice_reference: string;
    invoice_status: string;
    invoice_total_ttc_cents: number | string;
    invoice_amount_paid_cents: number | string;
    amount_cents: number | string;
    payment_date: string;
    payment_method: PaymentMethod;
    payment_reference: string | null;
    created_at: string;
  }>(
    `SELECT
      p.id,
      p.receipt_reference,
      p.invoice_id,
      i.reference AS invoice_reference,
      i.status AS invoice_status,
      i.total_ttc_cents AS invoice_total_ttc_cents,
      i.amount_paid_cents AS invoice_amount_paid_cents,
      p.amount_cents,
      p.payment_date,
      p.payment_method,
      p.payment_reference,
      p.created_at
     FROM payments p
     INNER JOIN invoices i ON i.id = p.invoice_id
     WHERE p.company_id = ?
       AND p.is_voided = 0
       AND i.status NOT IN ('Brouillon', 'Annulée')
     ORDER BY p.payment_date DESC, p.id DESC`,
    [companyId]
  );

  const payments: ClientPaymentItemDto[] = payRows.map((p) => ({
    id: Number(p.id),
    receiptReference: p.receipt_reference,
    invoiceId: Number(p.invoice_id),
    invoiceReference: p.invoice_reference,
    invoiceStatus: p.invoice_status,
    invoicePaymentStatus: computeInvoicePaymentStatus(
      Number(p.invoice_amount_paid_cents || 0),
      Number(p.invoice_total_ttc_cents || 0),
      p.invoice_status
    ),
    amount: centsToAmount(Number(p.amount_cents || 0)),
    paymentDate: p.payment_date,
    paymentMethod: p.payment_method,
    paymentReference: p.payment_reference,
    createdAt: p.created_at,
  }));

  return {
    summary: {
      totalInvoiced: centsToAmount(totalInvoicedCents),
      totalPaid: centsToAmount(totalPaidCents),
      outstandingBalance: centsToAmount(outstandingCents),
      paymentProgressPercent: computePaymentProgressPercent(
        totalPaidCents,
        totalInvoicedCents
      ),
      invoicesCount: invRows.length,
      unpaidInvoicesCount,
      partialInvoicesCount,
      paidInvoicesCount,
      overdueInvoicesCount,
      activePaymentsCount: payments.length,
    },
    payments,
  };
}

export async function getClientPaymentByIdAsync(
  companyId: number,
  paymentId: number
): Promise<PaymentDto> {
  const db = await getAsyncDb();
  const row = await db.queryOne<PaymentRow>(
    `${PAYMENT_SELECT_SQL}
     WHERE p.id = ? AND p.company_id = ? AND p.is_voided = 0 AND i.status != 'Brouillon'`,
    [paymentId, companyId]
  );

  if (!row) {
    throw new FinanceServiceError('Reçu de paiement introuvable.', 404);
  }

  const mapped = mapPaymentRow(row);
  return {
    ...mapped,
    observation: null,
    voidReason: null,
    voidedAt: null,
    lastCorrectionReason: null,
    correctedAt: null,
    createdByAdminId: null,
  };
}

export async function recordPaymentAsync(input: {
  invoiceId: number;
  amount: number;
  paymentDate?: string;
  paymentMethod: PaymentMethod;
  paymentReference?: string | null;
  observation?: string | null;
  idempotencyKey?: string | null;
  allowOverpaymentConfirmed?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<PaymentDto> {
  if (!PAYMENT_METHODS.includes(input.paymentMethod)) {
    throw new FinanceServiceError('Mode de paiement invalide.', 400);
  }

  const amount = assertFiniteRange(
    Number(input.amount),
    0.01,
    100_000_000,
    'Le montant du paiement doit être strictement positif.'
  );
  const amountCents = amountToCents(amount);
  const paymentDate = input.paymentDate
    ? validateIsoDate(input.paymentDate, 'La date de paiement')
    : getCasablancaToday();
  const paymentReference = input.paymentReference?.trim() || null;
  const observation = input.observation?.trim() || null;
  const idempotencyKey = input.idempotencyKey?.trim() || null;

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const settings = await getFinancialSettingsAsync(tx);

    const invoice = await tx.queryOne<{
      id: number;
      reference: string;
      company_id: number;
      status: string;
      total_ttc_cents: number | string;
      amount_paid_cents: number | string;
      remaining_cents: number | string;
      company_name: string;
    }>(
      `SELECT i.id, i.reference, i.company_id, i.status, i.total_ttc_cents,
              i.amount_paid_cents, i.remaining_cents, c.company_name
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.id = ?`,
      [input.invoiceId]
    );

    if (!invoice) {
      throw new FinanceServiceError('Facture introuvable.', 404);
    }

    const companyId = Number(invoice.company_id);
    const totalTtcCents = Number(invoice.total_ttc_cents || 0);

    if (invoice.status === 'Brouillon') {
      throw new FinanceServiceError(
        'Impossible d’enregistrer un paiement sur une facture au statut Brouillon. Émettez d’abord la facture.',
        400
      );
    }
    if (invoice.status === 'Annulée') {
      throw new FinanceServiceError(
        'Impossible d’enregistrer un paiement sur une facture annulée.',
        400
      );
    }

    if (idempotencyKey) {
      const existingKey = await tx.queryOne<{ id: number }>(
        'SELECT id FROM payments WHERE idempotency_key = ?',
        [idempotencyKey]
      );
      if (existingKey) {
        throw new FinanceServiceError(
          'Paiement en double détecté : cette opération a déjà été enregistrée.',
          409
        );
      }
    }

    const duplicateSameEntry = await tx.queryOne<{
      id: number;
      receipt_reference: string;
    }>(
      `SELECT id, receipt_reference FROM payments
       WHERE invoice_id = ?
         AND is_voided = 0
         AND amount_cents = ?
         AND payment_date = ?
         AND payment_method = ?
         AND COALESCE(LOWER(TRIM(payment_reference)), '') = COALESCE(LOWER(TRIM(?)), '')`,
      [
        input.invoiceId,
        amountCents,
        paymentDate,
        input.paymentMethod,
        paymentReference || '',
      ]
    );

    if (duplicateSameEntry) {
      throw new FinanceServiceError(
        `Un paiement identique (${duplicateSameEntry.receipt_reference}) a déjà été enregistré pour cette facture à cette date.`,
        409
      );
    }

    const activeSumRow = await tx.queryOne<{
      total_paid_cents: number | string;
    }>(
      'SELECT COALESCE(SUM(amount_cents), 0) AS total_paid_cents FROM payments WHERE invoice_id = ? AND is_voided = 0',
      [input.invoiceId]
    );
    const currentRemainingCents = Math.max(
      0,
      totalTtcCents - Number(activeSumRow?.total_paid_cents || 0)
    );

    if (amountCents > currentRemainingCents) {
      if (!settings.allowOverpaymentWithConfirmation) {
        throw new FinanceServiceError(
          `Le montant saisi (${centsToAmount(amountCents)} MAD) dépasse le reste à payer (${centsToAmount(currentRemainingCents)} MAD).`,
          400
        );
      }
      if (!input.allowOverpaymentConfirmed) {
        throw new FinanceServiceError(
          `Le montant saisi (${centsToAmount(amountCents)} MAD) dépasse le reste à payer (${centsToAmount(currentRemainingCents)} MAD). Confirmez le trop-perçu si cette opération est intentionnelle.`,
          400
        );
      }
    }

    const receiptReference = await generateNextReceiptReferenceAsync(paymentDate, tx);
    let createdPaymentId: number | null = null;
    try {
      const payRes = await tx.execute(
        `INSERT INTO payments (
          receipt_reference, invoice_id, company_id, amount_cents,
          payment_date, payment_method, payment_reference, observation,
          idempotency_key, created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING id`,
        [
          receiptReference,
          input.invoiceId,
          companyId,
          amountCents,
          paymentDate,
          input.paymentMethod,
          paymentReference,
          observation,
          idempotencyKey,
          input.actorId,
        ]
      );
      createdPaymentId = payRes.lastInsertId ?? null;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new FinanceServiceError(
          'Paiement en double détecté : cette opération a déjà été enregistrée.',
          409
        );
      }
      throw err;
    }

    if (!createdPaymentId) {
      throw new FinanceServiceError(
        'Impossible d’enregistrer le paiement.',
        500
      );
    }

    const recalculated = await recalculateInvoiceFromPaymentsAsync(
      tx,
      input.invoiceId,
      'RECORD'
    );

    await tx.execute(
      `INSERT INTO cash_movements (
        movement_type, direction, source_type, source_id, company_id,
        amount_cents, movement_date, payment_method, reference, label, notes,
        created_by_admin_id
      ) VALUES ('INFLOW', 'IN', 'PAYMENT', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        createdPaymentId,
        companyId,
        amountCents,
        paymentDate,
        input.paymentMethod,
        receiptReference,
        `Encaissement facture ${invoice.reference} — ${invoice.company_name}`,
        paymentReference ? `Réf. : ${paymentReference}` : observation,
        input.actorId,
      ]
    );

    await addPaymentHistoryEntryAsync(tx, {
      paymentId: createdPaymentId,
      invoiceId: input.invoiceId,
      companyId,
      action: 'CREATE',
      amountCents,
      paymentDate,
      paymentMethod: input.paymentMethod,
      paymentReference,
      reason: null,
      snapshot: {
        receiptReference,
        amountCents,
        paymentDate,
        paymentMethod: input.paymentMethod,
        paymentReference,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    await addInvoiceHistoryEntryAsync(
      {
        invoiceId: input.invoiceId,
        action: 'PAYMENT_RECORD',
        summary: `Paiement enregistré (${receiptReference}) : ${centsToAmount(amountCents)} MAD via ${input.paymentMethod}`,
        details: {
          paymentId: createdPaymentId,
          receiptReference,
          amountCents,
          newStatus: recalculated.status,
          remainingCents: recalculated.remainingCents,
        },
        actorId: input.actorId,
        actorLabel: input.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'PAYMENT_RECORD',
        targetType: 'PAYMENT',
        targetId: createdPaymentId,
        details: {
          receiptReference,
          invoiceId: input.invoiceId,
          invoiceReference: invoice.reference,
          companyId,
          amountCents,
          paymentMethod: input.paymentMethod,
          overpaymentConfirmed: Boolean(input.allowOverpaymentConfirmed),
        },
        ipAddress: input.ipAddress,
      },
      tx
    );

    return getAdminPaymentByIdAsync(createdPaymentId, tx);
  });
}

export async function updatePaymentAsync(input: {
  paymentId: number;
  amount?: number;
  paymentDate?: string;
  paymentMethod?: PaymentMethod;
  paymentReference?: string | null;
  observation?: string | null;
  editReason: string;
  allowOverpaymentConfirmed?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<PaymentDto> {
  const editReason = (input.editReason || '').trim();
  if (editReason.length < 3) {
    throw new FinanceServiceError(
      'Le motif de correction du paiement est obligatoire (au moins 3 caractères).',
      400
    );
  }

  const db = await getAsyncDb();
  await db.transaction(async (tx) => {
    const settings = await getFinancialSettingsAsync(tx);
    const payment = await tx.queryOne<{
      id: number;
      receipt_reference: string;
      invoice_id: number;
      company_id: number;
      amount_cents: number | string;
      payment_date: string;
      payment_method: PaymentMethod;
      payment_reference: string | null;
      observation: string | null;
      is_voided: number;
    }>('SELECT * FROM payments WHERE id = ?', [input.paymentId]);

    if (!payment) {
      throw new FinanceServiceError('Paiement introuvable.', 404);
    }
    if (Number(payment.is_voided) === 1) {
      throw new FinanceServiceError(
        'Un paiement annulé ne peut plus être modifié.',
        400
      );
    }

    const paymentIdNum = Number(payment.id);
    const invoiceIdNum = Number(payment.invoice_id);
    const companyIdNum = Number(payment.company_id);
    const previousAmountCents = Number(payment.amount_cents || 0);

    const invoice = await tx.queryOne<{
      id: number;
      reference: string;
      status: string;
      total_ttc_cents: number | string;
      company_name: string;
    }>(
      `SELECT i.id, i.reference, i.status, i.total_ttc_cents, c.company_name
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.id = ?`,
      [invoiceIdNum]
    );

    if (!invoice) {
      throw new FinanceServiceError('Facture introuvable.', 404);
    }

    if (invoice.status === 'Annulée' || invoice.status === 'Brouillon') {
      throw new FinanceServiceError(
        'Impossible de modifier un paiement rattaché à une facture brouillon ou annulée.',
        400
      );
    }

    const nextMethod = input.paymentMethod ?? payment.payment_method;
    if (!PAYMENT_METHODS.includes(nextMethod)) {
      throw new FinanceServiceError('Mode de paiement invalide.', 400);
    }

    const nextAmountCents =
      input.amount !== undefined
        ? amountToCents(
            assertFiniteRange(
              Number(input.amount),
              0.01,
              100_000_000,
              'Le montant du paiement doit être strictement positif.'
            )
          )
        : previousAmountCents;

    const nextPaymentDate =
      input.paymentDate !== undefined
        ? validateIsoDate(input.paymentDate, 'La date de paiement')
        : payment.payment_date;

    const nextPaymentReference =
      input.paymentReference !== undefined
        ? input.paymentReference?.trim() || null
        : payment.payment_reference;

    const nextObservation =
      input.observation !== undefined
        ? input.observation?.trim() || null
        : payment.observation;

    const duplicateOther = await tx.queryOne<{
      id: number;
      receipt_reference: string;
    }>(
      `SELECT id, receipt_reference FROM payments
       WHERE invoice_id = ?
         AND id != ?
         AND is_voided = 0
         AND amount_cents = ?
         AND payment_date = ?
         AND payment_method = ?
         AND COALESCE(LOWER(TRIM(payment_reference)), '') = COALESCE(LOWER(TRIM(?)), '')`,
      [
        invoiceIdNum,
        paymentIdNum,
        nextAmountCents,
        nextPaymentDate,
        nextMethod,
        nextPaymentReference || '',
      ]
    );

    if (duplicateOther) {
      throw new FinanceServiceError(
        `Un paiement identique (${duplicateOther.receipt_reference}) existe déjà sur cette facture.`,
        409
      );
    }

    const otherPaidRow = await tx.queryOne<{
      other_paid_cents: number | string;
    }>(
      'SELECT COALESCE(SUM(amount_cents), 0) AS other_paid_cents FROM payments WHERE invoice_id = ? AND is_voided = 0 AND id != ?',
      [invoiceIdNum, paymentIdNum]
    );

    const remainingBeforeThisCents = Math.max(
      0,
      Number(invoice.total_ttc_cents || 0) -
        Number(otherPaidRow?.other_paid_cents || 0)
    );

    if (nextAmountCents > remainingBeforeThisCents) {
      if (!settings.allowOverpaymentWithConfirmation) {
        throw new FinanceServiceError(
          `Le montant corrigé (${centsToAmount(nextAmountCents)} MAD) dépasse le solde restant (${centsToAmount(remainingBeforeThisCents)} MAD).`,
          400
        );
      }
      if (!input.allowOverpaymentConfirmed) {
        throw new FinanceServiceError(
          `Le montant corrigé (${centsToAmount(nextAmountCents)} MAD) dépasse le solde restant (${centsToAmount(remainingBeforeThisCents)} MAD). Confirmez le trop-perçu si cette opération est intentionnelle.`,
          400
        );
      }
    }

    await tx.execute(
      `UPDATE payments SET
        amount_cents = ?,
        payment_date = ?,
        payment_method = ?,
        payment_reference = ?,
        observation = ?,
        updated_at = CURRENT_TIMESTAMP,
        corrected_at = CURRENT_TIMESTAMP,
        last_correction_reason = ?
       WHERE id = ?`,
      [
        nextAmountCents,
        nextPaymentDate,
        nextMethod,
        nextPaymentReference,
        nextObservation,
        editReason,
        paymentIdNum,
      ]
    );

    await tx.execute(
      `UPDATE cash_movements SET
        amount_cents = ?,
        movement_date = ?,
        payment_method = ?,
        notes = ?
       WHERE source_type = 'PAYMENT' AND source_id = ?`,
      [
        nextAmountCents,
        nextPaymentDate,
        nextMethod,
        nextPaymentReference ? `Réf. : ${nextPaymentReference}` : nextObservation,
        paymentIdNum,
      ]
    );

    const recalculated = await recalculateInvoiceFromPaymentsAsync(
      tx,
      invoiceIdNum,
      'REBALANCE'
    );

    await addPaymentHistoryEntryAsync(tx, {
      paymentId: paymentIdNum,
      invoiceId: invoiceIdNum,
      companyId: companyIdNum,
      action: 'UPDATE',
      amountCents: nextAmountCents,
      paymentDate: nextPaymentDate,
      paymentMethod: nextMethod,
      paymentReference: nextPaymentReference,
      reason: editReason,
      snapshot: {
        previous: {
          amountCents: previousAmountCents,
          paymentDate: payment.payment_date,
          paymentMethod: payment.payment_method,
          paymentReference: payment.payment_reference,
          observation: payment.observation,
        },
        next: {
          amountCents: nextAmountCents,
          paymentDate: nextPaymentDate,
          paymentMethod: nextMethod,
          paymentReference: nextPaymentReference,
          observation: nextObservation,
        },
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    await addInvoiceHistoryEntryAsync(
      {
        invoiceId: invoiceIdNum,
        action: 'PAYMENT_UPDATE',
        summary: `Paiement ${payment.receipt_reference} corrigé (${centsToAmount(previousAmountCents)} → ${centsToAmount(nextAmountCents)} MAD) : ${editReason}`,
        details: {
          paymentId: paymentIdNum,
          receiptReference: payment.receipt_reference,
          previousAmountCents,
          newAmountCents: nextAmountCents,
          newStatus: recalculated.status,
          remainingCents: recalculated.remainingCents,
          reason: editReason,
        },
        actorId: input.actorId,
        actorLabel: input.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'PAYMENT_UPDATE',
        targetType: 'PAYMENT',
        targetId: paymentIdNum,
        details: {
          receiptReference: payment.receipt_reference,
          invoiceId: invoiceIdNum,
          invoiceReference: invoice.reference,
          previousAmountCents,
          newAmountCents: nextAmountCents,
          reason: editReason,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );
  });

  await syncOverdueInvoicesAsync();
  return getAdminPaymentByIdAsync(input.paymentId);
}

export async function voidPaymentAsync(input: {
  paymentId: number;
  reason: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<PaymentDto> {
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new FinanceServiceError(
      'Le motif d’annulation du paiement est obligatoire (au moins 3 caractères).',
      400
    );
  }

  const db = await getAsyncDb();
  await db.transaction(async (tx) => {
    const payment = await tx.queryOne<{
      id: number;
      receipt_reference: string;
      invoice_id: number;
      company_id: number;
      amount_cents: number | string;
      payment_date: string;
      payment_method: string;
      payment_reference: string | null;
      is_voided: number;
    }>('SELECT * FROM payments WHERE id = ?', [input.paymentId]);

    if (!payment) {
      throw new FinanceServiceError('Paiement introuvable.', 404);
    }
    if (Number(payment.is_voided) === 1) {
      throw new FinanceServiceError('Ce paiement est déjà annulé.', 400);
    }

    const paymentIdNum = Number(payment.id);
    const invoiceIdNum = Number(payment.invoice_id);
    const companyIdNum = Number(payment.company_id);
    const amountCents = Number(payment.amount_cents || 0);

    await tx.execute(
      `UPDATE payments SET
        is_voided = 1,
        void_reason = ?,
        voided_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [reason, paymentIdNum]
    );

    await tx.execute(
      "DELETE FROM cash_movements WHERE source_type = 'PAYMENT' AND source_id = ?",
      [paymentIdNum]
    );

    const recalculated = await recalculateInvoiceFromPaymentsAsync(
      tx,
      invoiceIdNum,
      'REBALANCE'
    );

    await addPaymentHistoryEntryAsync(tx, {
      paymentId: paymentIdNum,
      invoiceId: invoiceIdNum,
      companyId: companyIdNum,
      action: 'VOID',
      amountCents,
      paymentDate: payment.payment_date,
      paymentMethod: payment.payment_method,
      paymentReference: payment.payment_reference,
      reason,
      snapshot: {
        receiptReference: payment.receipt_reference,
        voidReason: reason,
        invoiceStatusAfter: recalculated.status,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    await addInvoiceHistoryEntryAsync(
      {
        invoiceId: invoiceIdNum,
        action: 'PAYMENT_VOID',
        summary: `Paiement ${payment.receipt_reference} annulé (${centsToAmount(amountCents)} MAD) : ${reason}`,
        details: {
          paymentId: paymentIdNum,
          receiptReference: payment.receipt_reference,
          reason,
          newStatus: recalculated.status,
          remainingCents: recalculated.remainingCents,
        },
        actorId: input.actorId,
        actorLabel: input.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'PAYMENT_VOID',
        targetType: 'PAYMENT',
        targetId: paymentIdNum,
        details: {
          receiptReference: payment.receipt_reference,
          invoiceId: invoiceIdNum,
          reason,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );
  });

  await syncOverdueInvoicesAsync();
  return getAdminPaymentByIdAsync(input.paymentId);
}
