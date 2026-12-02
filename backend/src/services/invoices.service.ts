import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  amountToCents,
  assertFiniteRange,
  centsToAmount,
  FinanceServiceError,
  getFinancialSettings,
} from './financialSettings.service.ts';
import { createNotification } from './notifications.service.ts';
import {
  QuotationServiceError,
  syncExpiredQuotations,
} from './quotations.service.ts';

function notifyClientInvoiceIssued(params: {
  invoiceId: number;
  companyId: number;
  reference: string;
  totalTtcCents: number;
  dueDate: string | null;
}): void {
  const amountText = `${centsToAmount(params.totalTtcCents).toFixed(2)} MAD`;
  const dueSuffix = params.dueDate ? ` Échéance : ${params.dueDate}.` : '';
  createNotification({
    recipientRole: 'CLIENT',
    companyId: params.companyId,
    notificationType: 'INVOICE_ISSUED',
    eventKey: `INVOICE:${params.invoiceId}:INVOICE_ISSUED:CLIENT`,
    severity: 'INFO',
    title: `Nouvelle facture : ${params.reference}`,
    message: `La facture ${params.reference} d’un montant de ${amountText} a été émise.${dueSuffix}`,
  });
}

export type InvoiceStatus =
  | 'Brouillon'
  | 'Émise'
  | 'Envoyée'
  | 'Partiellement payée'
  | 'Payée'
  | 'En retard'
  | 'Annulée';

export const INVOICE_STATUSES: readonly InvoiceStatus[] = [
  'Brouillon',
  'Émise',
  'Envoyée',
  'Partiellement payée',
  'Payée',
  'En retard',
  'Annulée',
];

export interface InvoiceClientSnapshot {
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

export interface InvoiceItemInput {
  feeId?: number | null;
  label: string;
  description?: string | null;
  quantity: number;
  unitLabel?: string | null;
  unitPrice: number;
  discountPercent?: number;
  tvaRate?: number;
  isTvaExempt?: boolean;
}

export interface InvoiceItemDto {
  id: number;
  invoiceId: number;
  feeId: number | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  unitPrice: number;
  unitPriceCents: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHtBeforeDiscount: number;
  lineDiscountAmount: number;
  lineHt: number;
  lineHtCents: number;
  lineTvaAmount: number;
  lineTvaCents: number;
  lineTtc: number;
  lineTtcCents: number;
  sortOrder: number;
}

export interface InvoiceHistoryDto {
  id: number;
  invoiceId: number;
  action: string;
  summary: string;
  details: Record<string, unknown> | null;
  actorId: number | null;
  actorLabel: string;
  createdAt: string;
}

export type InvoicePaymentStatus =
  | 'Non payée'
  | 'Partiellement payée'
  | 'Payée';

export function computeInvoicePaymentStatus(
  amountPaidCents: number,
  totalTtcCents: number,
  invoiceStatus?: string
): InvoicePaymentStatus {
  if (totalTtcCents <= 0) {
    return invoiceStatus === 'Payée' || amountPaidCents > 0
      ? 'Payée'
      : 'Non payée';
  }
  if (amountPaidCents >= totalTtcCents) {
    return 'Payée';
  }
  if (amountPaidCents > 0) {
    return 'Partiellement payée';
  }
  return 'Non payée';
}

export function computePaymentProgressPercent(
  amountPaidCents: number,
  totalTtcCents: number
): number {
  if (totalTtcCents <= 0) {
    return amountPaidCents > 0 ? 100 : 0;
  }
  if (amountPaidCents >= totalTtcCents) {
    return 100;
  }
  if (amountPaidCents <= 0) {
    return 0;
  }
  return Math.min(99, Math.max(1, Math.round((amountPaidCents / totalTtcCents) * 100)));
}

export interface InvoicePaymentSummaryDto {
  id: number;
  receiptReference: string;
  amount: number;
  amountCents: number;
  paymentDate: string;
  paymentMethod: string;
  paymentReference: string | null;
  observation?: string | null;
  isVoided?: boolean;
  correctedAt?: string | null;
  lastCorrectionReason?: string | null;
  createdAt: string;
}

export interface InvoiceDto {
  id: number;
  reference: string;
  quotationId: number | null;
  quotationReference: string | null;
  companyId: number;
  companyName: string;
  companyIf: string;
  status: InvoiceStatus;
  paymentStatus: InvoicePaymentStatus;
  paymentProgressPercent: number;
  issueDate: string;
  dueDate: string | null;
  discountPercent: number;
  discountAmount: number;
  discountAmountCents: number;
  subtotalHt: number;
  subtotalHtCents: number;
  taxableBase: number;
  taxableBaseCents: number;
  additionalFees: number;
  additionalFeesCents: number;
  additionalFeesTvaRate: number;
  additionalFeesIsTvaExempt: boolean;
  additionalFeesLabel: string | null;
  tvaAmount: number;
  tvaAmountCents: number;
  totalTtc: number;
  totalTtcCents: number;
  amountPaid: number;
  amountPaidCents: number;
  remainingBalance: number;
  remainingCents: number;
  paymentTerms: string | null;
  observations: string | null;
  internalNotes?: string | null;
  clientSnapshot: InvoiceClientSnapshot;
  cancellationReason: string | null;
  cancelledAt: string | null;
  createdByAdminId: number | null;
  createdAt: string;
  updatedAt: string;
  items?: InvoiceItemDto[];
  payments?: InvoicePaymentSummaryDto[];
  history?: InvoiceHistoryDto[];
}

export interface ClientInvoiceDto {
  id: number;
  reference: string;
  companyId: number;
  companyName: string;
  companyIf: string;
  status: InvoiceStatus;
  paymentStatus: InvoicePaymentStatus;
  paymentProgressPercent: number;
  issueDate: string;
  dueDate: string | null;
  discountPercent: number;
  discountAmount: number;
  subtotalHt: number;
  taxableBase: number;
  additionalFees: number;
  additionalFeesTvaRate: number;
  additionalFeesIsTvaExempt: boolean;
  additionalFeesLabel: string | null;
  tvaAmount: number;
  totalTtc: number;
  amountPaid: number;
  remainingBalance: number;
  paymentTerms: string | null;
  observations: string | null;
  clientSnapshot: InvoiceClientSnapshot;
  items?: InvoiceItemDto[];
  payments?: InvoicePaymentSummaryDto[];
}

interface ComputedInvoiceLine {
  feeId: number | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  unitPriceCents: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHtBeforeDiscountCents: number;
  lineDiscountCents: number;
  lineTaxableHtCents: number;
  lineTvaCents: number;
  lineTtcCents: number;
  sortOrder: number;
}

interface ComputedInvoiceTotals {
  lines: ComputedInvoiceLine[];
  globalDiscountPercent: number;
  subtotalHtCents: number;
  totalDiscountCents: number;
  taxableBaseCents: number;
  additionalFeesCents: number;
  additionalFeesTvaRate: number;
  additionalFeesIsTvaExempt: boolean;
  totalTvaCents: number;
  totalTtcCents: number;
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

export function calculateInvoiceTotals(params: {
  items: InvoiceItemInput[];
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
}): ComputedInvoiceTotals {
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new FinanceServiceError(
      'La facture doit contenir au moins une ligne.',
      400
    );
  }

  const globalDiscountPercent =
    Math.round(
      assertFiniteRange(
        Number(params.discountPercent ?? 0),
        0,
        100,
        'La remise globale doit être comprise entre 0 % et 100 %.'
      ) * 100
    ) / 100;

  const additionalFeesCents = amountToCents(
    assertFiniteRange(
      Number(params.additionalFees ?? 0),
      0,
      100_000_000,
      'Les frais additionnels doivent être un montant positif ou nul.'
    )
  );

  const additionalFeesIsTvaExempt = Boolean(params.additionalFeesIsTvaExempt);
  const additionalFeesTvaRate = additionalFeesIsTvaExempt
    ? 0
    : Math.round(
        assertFiniteRange(
          Number(params.additionalFeesTvaRate ?? 20),
          0,
          100,
          'Le taux de TVA des frais additionnels doit être compris entre 0 % et 100 %.'
        ) * 100
      ) / 100;

  const preliminary = params.items.map((item, idx) => {
    const label = (item.label || '').trim();
    if (label.length < 2 || label.length > 220) {
      throw new FinanceServiceError(
        `Ligne ${idx + 1} : le libellé doit contenir entre 2 et 220 caractères.`,
        400
      );
    }

    const quantity =
      Math.round(
        assertFiniteRange(
          Number(item.quantity),
          0.01,
          1_000_000,
          `Ligne ${idx + 1} : la quantité doit être strictement positive.`
        ) * 100
      ) / 100;

    const unitPriceCents = amountToCents(
      assertFiniteRange(
        Number(item.unitPrice),
        0,
        100_000_000,
        `Ligne ${idx + 1} : le prix unitaire doit être positif ou nul.`
      )
    );

    const lineDiscountPercent =
      Math.round(
        assertFiniteRange(
          Number(item.discountPercent ?? 0),
          0,
          100,
          `Ligne ${idx + 1} : la remise doit être comprise entre 0 % et 100 %.`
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
            `Ligne ${idx + 1} : le taux de TVA doit être compris entre 0 % et 100 %.`
          ) * 100
        ) / 100;

    const lineGrossCents = Math.round(quantity * unitPriceCents);
    const lineDiscountCents = Math.round(
      (lineGrossCents * lineDiscountPercent) / 100
    );
    const afterLineDiscountCents = lineGrossCents - lineDiscountCents;

    return {
      feeId: item.feeId && item.feeId > 0 ? item.feeId : null,
      label,
      description: item.description?.trim() || null,
      quantity,
      unitLabel: item.unitLabel?.trim() || 'Forfait',
      unitPriceCents,
      discountPercent: lineDiscountPercent,
      tvaRate,
      isTvaExempt,
      lineHtBeforeDiscountCents: lineGrossCents,
      lineDiscountCents,
      afterLineDiscountCents,
      sortOrder: idx + 1,
    };
  });

  const grossLinesCents = preliminary.reduce(
    (s, l) => s + l.lineHtBeforeDiscountCents,
    0
  );
  const netAfterLineDiscountsCents = preliminary.reduce(
    (s, l) => s + l.afterLineDiscountCents,
    0
  );
  const lineDiscountSumCents = preliminary.reduce(
    (s, l) => s + l.lineDiscountCents,
    0
  );

  const globalDiscountCents = Math.round(
    (netAfterLineDiscountsCents * globalDiscountPercent) / 100
  );

  let allocatedGlobalDiscount = 0;
  const computedLines: ComputedInvoiceLine[] = preliminary.map((line, index) => {
    let lineGlobalShare = 0;
    if (netAfterLineDiscountsCents > 0 && globalDiscountCents > 0) {
      if (index === preliminary.length - 1) {
        lineGlobalShare = globalDiscountCents - allocatedGlobalDiscount;
      } else {
        lineGlobalShare = Math.round(
          (line.afterLineDiscountCents / netAfterLineDiscountsCents) *
            globalDiscountCents
        );
        allocatedGlobalDiscount += lineGlobalShare;
      }
    }

    const lineTaxableHtCents = Math.max(
      0,
      line.afterLineDiscountCents - lineGlobalShare
    );
    const lineTvaCents = line.isTvaExempt
      ? 0
      : Math.round((lineTaxableHtCents * line.tvaRate) / 100);
    const lineTtcCents = lineTaxableHtCents + lineTvaCents;

    return {
      feeId: line.feeId,
      label: line.label,
      description: line.description,
      quantity: line.quantity,
      unitLabel: line.unitLabel,
      unitPriceCents: line.unitPriceCents,
      discountPercent: line.discountPercent,
      tvaRate: line.tvaRate,
      isTvaExempt: line.isTvaExempt,
      lineHtBeforeDiscountCents: line.lineHtBeforeDiscountCents,
      lineDiscountCents: line.lineDiscountCents,
      lineTaxableHtCents,
      lineTvaCents,
      lineTtcCents,
      sortOrder: line.sortOrder,
    };
  });

  const additionalFeesTvaCents = additionalFeesIsTvaExempt
    ? 0
    : Math.round((additionalFeesCents * additionalFeesTvaRate) / 100);

  const linesTaxableSumCents = computedLines.reduce(
    (s, l) => s + l.lineTaxableHtCents,
    0
  );
  const linesTvaSumCents = computedLines.reduce(
    (s, l) => s + l.lineTvaCents,
    0
  );

  const taxableBaseCents = linesTaxableSumCents + additionalFeesCents;
  const totalTvaCents = linesTvaSumCents + additionalFeesTvaCents;
  const totalTtcCents = taxableBaseCents + totalTvaCents;

  return {
    lines: computedLines,
    globalDiscountPercent,
    subtotalHtCents: grossLinesCents,
    totalDiscountCents: lineDiscountSumCents + globalDiscountCents,
    taxableBaseCents,
    additionalFeesCents,
    additionalFeesTvaRate,
    additionalFeesIsTvaExempt,
    totalTvaCents,
    totalTtcCents,
  };
}

function generateNextInvoiceReference(issueDate: string): string {
  const db = getDb();
  const settings = getFinancialSettings();
  const year = Number(issueDate.slice(0, 4)) || new Date().getFullYear();

  db.prepare(
    'INSERT OR IGNORE INTO invoice_sequences (year, last_number) VALUES (?, 0)'
  ).run(year);

  const row = db
    .prepare('SELECT last_number FROM invoice_sequences WHERE year = ?')
    .get(year) as { last_number: number };
  const nextSeq = row.last_number + 1;

  db.prepare(
    'UPDATE invoice_sequences SET last_number = ? WHERE year = ?'
  ).run(nextSeq, year);

  const padded = String(nextSeq).padStart(settings.invoiceNumberPadding, '0');
  return `${settings.invoicePrefix}-${year}-${padded}`;
}

function loadCompanySnapshot(companyId: number): {
  company: { id: number; company_name: string; is_archived: number };
  snapshot: InvoiceClientSnapshot;
} {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number,
              address, city, phone, email, is_archived
       FROM companies
       WHERE id = ?`
    )
    .get(companyId) as
    | {
        id: number;
        company_name: string;
        legal_form: string;
        if_number: string;
        ice_number: string | null;
        rc_number: string | null;
        address: string | null;
        city: string | null;
        phone: string | null;
        email: string | null;
        is_archived: number;
      }
    | undefined;

  if (!row) {
    throw new FinanceServiceError('Entreprise introuvable.', 404);
  }

  return {
    company: {
      id: row.id,
      company_name: row.company_name,
      is_archived: row.is_archived,
    },
    snapshot: {
      companyName: row.company_name,
      legalForm: row.legal_form,
      ifNumber: row.if_number,
      iceNumber: row.ice_number,
      rcNumber: row.rc_number,
      address: row.address,
      city: row.city,
      phone: row.phone,
      email: row.email,
    },
  };
}

interface InvoiceDbRow {
  id: number;
  reference: string;
  quotation_id: number | null;
  quotation_reference?: string | null;
  company_id: number;
  company_name: string;
  if_number: string;
  status: InvoiceStatus;
  issue_date: string;
  due_date: string | null;
  discount_percent: number;
  discount_amount_cents: number;
  subtotal_ht_cents: number;
  taxable_base_cents: number;
  additional_fees_cents: number;
  additional_fees_tva_rate: number;
  additional_fees_is_tva_exempt: number;
  additional_fees_label: string | null;
  tva_amount_cents: number;
  total_ttc_cents: number;
  amount_paid_cents: number;
  remaining_cents: number;
  payment_terms: string | null;
  observations: string | null;
  internal_notes: string | null;
  client_snapshot_json: string;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  created_by_admin_id: number | null;
  created_at: string;
  updated_at: string;
}

function parseClientSnapshot(jsonStr: string): InvoiceClientSnapshot {
  try {
    return JSON.parse(jsonStr) as InvoiceClientSnapshot;
  } catch {
    return {
      companyName: 'Client',
      legalForm: '',
      ifNumber: '',
      iceNumber: null,
      rcNumber: null,
      address: null,
      city: null,
      phone: null,
      email: null,
    };
  }
}

function mapInvoiceRow(row: InvoiceDbRow, includeInternal: boolean): InvoiceDto {
  const paymentStatus = computeInvoicePaymentStatus(
    row.amount_paid_cents,
    row.total_ttc_cents,
    row.status
  );
  const paymentProgressPercent = computePaymentProgressPercent(
    row.amount_paid_cents,
    row.total_ttc_cents
  );
  const dto: InvoiceDto = {
    id: row.id,
    reference: row.reference,
    quotationId: row.quotation_id ?? null,
    quotationReference: row.quotation_reference ?? null,
    companyId: row.company_id,
    companyName: row.company_name,
    companyIf: row.if_number,
    status: row.status,
    paymentStatus,
    paymentProgressPercent,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    discountPercent: row.discount_percent,
    discountAmount: centsToAmount(row.discount_amount_cents),
    discountAmountCents: row.discount_amount_cents,
    subtotalHt: centsToAmount(row.subtotal_ht_cents),
    subtotalHtCents: row.subtotal_ht_cents,
    taxableBase: centsToAmount(row.taxable_base_cents),
    taxableBaseCents: row.taxable_base_cents,
    additionalFees: centsToAmount(row.additional_fees_cents),
    additionalFeesCents: row.additional_fees_cents,
    additionalFeesTvaRate: row.additional_fees_tva_rate,
    additionalFeesIsTvaExempt: row.additional_fees_is_tva_exempt === 1,
    additionalFeesLabel: row.additional_fees_label,
    tvaAmount: centsToAmount(row.tva_amount_cents),
    tvaAmountCents: row.tva_amount_cents,
    totalTtc: centsToAmount(row.total_ttc_cents),
    totalTtcCents: row.total_ttc_cents,
    amountPaid: centsToAmount(row.amount_paid_cents),
    amountPaidCents: row.amount_paid_cents,
    remainingBalance: centsToAmount(row.remaining_cents),
    remainingCents: row.remaining_cents,
    paymentTerms: row.payment_terms,
    observations: row.observations,
    clientSnapshot: parseClientSnapshot(row.client_snapshot_json),
    cancellationReason: row.cancellation_reason,
    cancelledAt: row.cancelled_at,
    createdByAdminId: row.created_by_admin_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeInternal) {
    dto.internalNotes = row.internal_notes;
  }
  return dto;
}

function loadInvoiceItems(invoiceId: number): InvoiceItemDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order ASC, id ASC`
    )
    .all(invoiceId) as Array<{
    id: number;
    invoice_id: number;
    fee_id: number | null;
    label: string;
    description: string | null;
    quantity: number;
    unit_label: string;
    unit_price_cents: number;
    discount_percent: number;
    tva_rate: number;
    is_tva_exempt: number;
    line_ht_before_discount_cents: number;
    line_discount_cents: number;
    line_ht_cents: number;
    line_tva_cents: number;
    line_ttc_cents: number;
    sort_order: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    invoiceId: r.invoice_id,
    feeId: r.fee_id,
    label: r.label,
    description: r.description,
    quantity: r.quantity,
    unitLabel: r.unit_label,
    unitPrice: centsToAmount(r.unit_price_cents),
    unitPriceCents: r.unit_price_cents,
    discountPercent: r.discount_percent,
    tvaRate: r.tva_rate,
    isTvaExempt: r.is_tva_exempt === 1,
    lineHtBeforeDiscount: centsToAmount(r.line_ht_before_discount_cents),
    lineDiscountAmount: centsToAmount(r.line_discount_cents),
    lineHt: centsToAmount(r.line_ht_cents),
    lineHtCents: r.line_ht_cents,
    lineTvaAmount: centsToAmount(r.line_tva_cents),
    lineTvaCents: r.line_tva_cents,
    lineTtc: centsToAmount(r.line_ttc_cents),
    lineTtcCents: r.line_ttc_cents,
    sortOrder: r.sort_order,
  }));
}

function loadInvoicePayments(invoiceId: number): InvoicePaymentSummaryDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, receipt_reference, amount_cents, payment_date, payment_method,
              payment_reference, observation, is_voided, corrected_at,
              last_correction_reason, created_at
       FROM payments
       WHERE invoice_id = ?
       ORDER BY payment_date DESC, id DESC`
    )
    .all(invoiceId) as Array<{
    id: number;
    receipt_reference: string;
    amount_cents: number;
    payment_date: string;
    payment_method: string;
    payment_reference: string | null;
    observation: string | null;
    is_voided: number;
    corrected_at: string | null;
    last_correction_reason: string | null;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    receiptReference: r.receipt_reference,
    amount: centsToAmount(r.amount_cents),
    amountCents: r.amount_cents,
    paymentDate: r.payment_date,
    paymentMethod: r.payment_method,
    paymentReference: r.payment_reference,
    observation: r.observation,
    isVoided: r.is_voided === 1,
    correctedAt: r.corrected_at,
    lastCorrectionReason: r.last_correction_reason,
    createdAt: r.created_at,
  }));
}

function loadClientInvoicePaymentsMap(
  companyId: number,
  invoiceId?: number
): Map<number, InvoicePaymentSummaryDto[]> {
  const db = getDb();
  const sql = invoiceId
    ? `SELECT id, invoice_id, receipt_reference, amount_cents, payment_date,
              payment_method, payment_reference, created_at
       FROM payments
       WHERE company_id = ? AND invoice_id = ? AND is_voided = 0
       ORDER BY payment_date DESC, id DESC`
    : `SELECT id, invoice_id, receipt_reference, amount_cents, payment_date,
              payment_method, payment_reference, created_at
       FROM payments
       WHERE company_id = ? AND is_voided = 0
       ORDER BY payment_date DESC, id DESC`;

  const rows = (
    invoiceId
      ? db.prepare(sql).all(companyId, invoiceId)
      : db.prepare(sql).all(companyId)
  ) as Array<{
    id: number;
    invoice_id: number;
    receipt_reference: string;
    amount_cents: number;
    payment_date: string;
    payment_method: string;
    payment_reference: string | null;
    created_at: string;
  }>;

  const map = new Map<number, InvoicePaymentSummaryDto[]>();
  for (const r of rows) {
    const list = map.get(r.invoice_id) || [];
    list.push({
      id: r.id,
      receiptReference: r.receipt_reference,
      amount: centsToAmount(r.amount_cents),
      amountCents: r.amount_cents,
      paymentDate: r.payment_date,
      paymentMethod: r.payment_method,
      paymentReference: r.payment_reference,
      createdAt: r.created_at,
    });
    map.set(r.invoice_id, list);
  }
  return map;
}

function loadInvoiceHistory(invoiceId: number): InvoiceHistoryDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, invoice_id, action, summary, details_json, actor_id, actor_label, created_at
       FROM invoice_history
       WHERE invoice_id = ?
       ORDER BY id DESC`
    )
    .all(invoiceId) as Array<{
    id: number;
    invoice_id: number;
    action: string;
    summary: string;
    details_json: string | null;
    actor_id: number | null;
    actor_label: string;
    created_at: string;
  }>;

  return rows.map((r) => {
    let details: Record<string, unknown> | null = null;
    if (r.details_json) {
      try {
        details = JSON.parse(r.details_json) as Record<string, unknown>;
      } catch {
        details = null;
      }
    }
    return {
      id: r.id,
      invoiceId: r.invoice_id,
      action: r.action,
      summary: r.summary,
      details,
      actorId: r.actor_id,
      actorLabel: r.actor_label,
      createdAt: r.created_at,
    };
  });
}

export function addInvoiceHistoryEntry(params: {
  invoiceId: number;
  action: string;
  summary: string;
  details?: Record<string, unknown> | null;
  actorId: number | null;
  actorLabel: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO invoice_history (
      invoice_id, action, summary, details_json, actor_id, actor_label
    ) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.invoiceId,
    params.action,
    params.summary,
    params.details ? JSON.stringify(params.details) : null,
    params.actorId,
    params.actorLabel
  );
}

export function syncOverdueInvoices(referenceDate?: string): number {
  const db = getDb();
  const today = getCasablancaToday(referenceDate);
  const res = db
    .prepare(
      `UPDATE invoices
       SET status = 'En retard', updated_at = datetime('now')
       WHERE status IN ('Émise', 'Envoyée', 'Partiellement payée')
         AND due_date IS NOT NULL
         AND due_date < ?
         AND remaining_cents > 0`
    )
    .run(today);
  return res.changes;
}

export function listAdminInvoices(params: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  referenceDate?: string;
}): InvoiceDto[] {
  syncOverdueInvoices(params.referenceDate);
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (params.companyId && params.companyId > 0) {
    conditions.push('i.company_id = ?');
    queryParams.push(params.companyId);
  }
  if (
    params.status &&
    params.status !== 'ALL' &&
    INVOICE_STATUSES.includes(params.status as InvoiceStatus)
  ) {
    conditions.push('i.status = ?');
    queryParams.push(params.status);
  }
  if (params.dateFrom) {
    conditions.push('i.issue_date >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push('i.issue_date <= ?');
    queryParams.push(params.dateTo);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      '(i.reference LIKE ? OR c.company_name LIKE ? OR c.if_number LIKE ? OR COALESCE(i.observations, \'\') LIKE ?)'
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT i.*, c.company_name, c.if_number, q.reference AS quotation_reference
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       LEFT JOIN quotations q ON q.id = i.quotation_id
       ${whereClause}
       ORDER BY i.issue_date DESC, i.id DESC`
    )
    .all(...queryParams) as InvoiceDbRow[];

  return rows.map((r) => mapInvoiceRow(r, true));
}

export function getAdminInvoiceById(
  invoiceId: number,
  referenceDate?: string
): InvoiceDto {
  syncOverdueInvoices(referenceDate);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT i.*, c.company_name, c.if_number, q.reference AS quotation_reference
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       LEFT JOIN quotations q ON q.id = i.quotation_id
       WHERE i.id = ?`
    )
    .get(invoiceId) as InvoiceDbRow | undefined;

  if (!row) {
    throw new FinanceServiceError('Facture introuvable.', 404);
  }

  const dto = mapInvoiceRow(row, true);
  dto.items = loadInvoiceItems(invoiceId);
  dto.payments = loadInvoicePayments(invoiceId);
  dto.history = loadInvoiceHistory(invoiceId);
  return dto;
}

export function createInvoice(input: {
  companyId: number;
  status?: 'Brouillon' | 'Émise' | 'Envoyée';
  issueDate?: string;
  dueDate?: string | null;
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
  additionalFeesLabel?: string | null;
  paymentTerms?: string | null;
  observations?: string | null;
  internalNotes?: string | null;
  items: InvoiceItemInput[];
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): InvoiceDto {
  const db = getDb();
  const { company, snapshot } = loadCompanySnapshot(input.companyId);
  if (company.is_archived === 1) {
    throw new FinanceServiceError(
      'Impossible de créer une facture pour une entreprise archivée.',
      400
    );
  }

  const issueDate = input.issueDate
    ? validateIsoDate(input.issueDate, 'La date d’émission')
    : getCasablancaToday();
  const dueDate =
    input.dueDate && input.dueDate.trim()
      ? validateIsoDate(input.dueDate, 'La date d’échéance')
      : null;

  if (dueDate && dueDate < issueDate) {
    throw new FinanceServiceError(
      'La date d’échéance ne peut pas être antérieure à la date d’émission.',
      400
    );
  }

  const status = input.status ?? 'Émise';
  if (!['Brouillon', 'Émise', 'Envoyée'].includes(status)) {
    throw new FinanceServiceError('Statut initial de facture invalide.', 400);
  }

  const totals = calculateInvoiceTotals({
    items: input.items,
    discountPercent: input.discountPercent,
    additionalFees: input.additionalFees,
    additionalFeesTvaRate: input.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: input.additionalFeesIsTvaExempt,
  });

  const settings = getFinancialSettings();
  const paymentTerms =
    input.paymentTerms !== undefined
      ? input.paymentTerms?.trim() || null
      : settings.defaultPaymentTerms;

  let createdId = 0;

  db.transaction(() => {
    const reference = generateNextInvoiceReference(issueDate);
    const info = db
      .prepare(
        `INSERT INTO invoices (
          reference, company_id, status, issue_date, due_date,
          discount_percent, discount_amount_cents, subtotal_ht_cents, taxable_base_cents,
          additional_fees_cents, additional_fees_tva_rate, additional_fees_is_tva_exempt,
          additional_fees_label, tva_amount_cents, total_ttc_cents,
          amount_paid_cents, remaining_cents,
          payment_terms, observations, internal_notes, client_snapshot_json,
          created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        reference,
        input.companyId,
        status,
        issueDate,
        dueDate,
        totals.globalDiscountPercent,
        totals.totalDiscountCents,
        totals.subtotalHtCents,
        totals.taxableBaseCents,
        totals.additionalFeesCents,
        totals.additionalFeesTvaRate,
        totals.additionalFeesIsTvaExempt ? 1 : 0,
        input.additionalFeesLabel?.trim() || null,
        totals.totalTvaCents,
        totals.totalTtcCents,
        totals.totalTtcCents,
        paymentTerms,
        input.observations?.trim() || null,
        input.internalNotes?.trim() || null,
        JSON.stringify(snapshot),
        input.actorId
      );

    createdId = Number(info.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO invoice_items (
        invoice_id, fee_id, label, description, quantity, unit_label,
        unit_price_cents, discount_percent, tva_rate, is_tva_exempt,
        line_ht_before_discount_cents, line_discount_cents,
        line_ht_cents, line_tva_cents, line_ttc_cents, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const line of totals.lines) {
      insertItem.run(
        createdId,
        line.feeId,
        line.label,
        line.description,
        line.quantity,
        line.unitLabel,
        line.unitPriceCents,
        line.discountPercent,
        line.tvaRate,
        line.isTvaExempt ? 1 : 0,
        line.lineHtBeforeDiscountCents,
        line.lineDiscountCents,
        line.lineTaxableHtCents,
        line.lineTvaCents,
        line.lineTtcCents,
        line.sortOrder
      );
    }

    addInvoiceHistoryEntry({
      invoiceId: createdId,
      action: 'INVOICE_CREATE',
      summary: `Création de la facture ${reference} (${status})`,
      details: {
        totalTtcCents: totals.totalTtcCents,
        status,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'INVOICE_CREATE',
      targetType: 'INVOICE',
      targetId: createdId,
      details: {
        reference,
        companyId: input.companyId,
        status,
        totalTtcCents: totals.totalTtcCents,
      },
      ipAddress: input.ipAddress,
    });
    if (status === 'Émise' || status === 'Envoyée') {
      notifyClientInvoiceIssued({
        invoiceId: createdId,
        companyId: input.companyId,
        reference,
        totalTtcCents: totals.totalTtcCents,
        dueDate,
      });
    }
  })();

  return getAdminInvoiceById(createdId);
}

export function updateInvoice(input: {
  invoiceId: number;
  issueDate?: string;
  dueDate?: string | null;
  discountPercent?: number;
  additionalFees?: number;
  additionalFeesTvaRate?: number;
  additionalFeesIsTvaExempt?: boolean;
  additionalFeesLabel?: string | null;
  paymentTerms?: string | null;
  observations?: string | null;
  internalNotes?: string | null;
  items: InvoiceItemInput[];
  editReason?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): InvoiceDto {
  const db = getDb();
  const current = getAdminInvoiceById(input.invoiceId);

  if (current.status === 'Annulée') {
    throw new FinanceServiceError(
      'Une facture annulée ne peut plus être modifiée.',
      400
    );
  }
  if (current.status === 'Payée') {
    throw new FinanceServiceError(
      'Une facture intégralement payée ne peut pas être modifiée.',
      400
    );
  }

  const isIssuedEdit = current.status !== 'Brouillon';
  const editReason = (input.editReason || '').trim();
  if (isIssuedEdit && editReason.length < 3) {
    throw new FinanceServiceError(
      'Un motif de modification (au moins 3 caractères) est obligatoire pour modifier une facture déjà émise.',
      400
    );
  }

  const issueDate = input.issueDate
    ? validateIsoDate(input.issueDate, 'La date d’émission')
    : current.issueDate;
  const dueDate =
    input.dueDate !== undefined
      ? input.dueDate && input.dueDate.trim()
        ? validateIsoDate(input.dueDate, 'La date d’échéance')
        : null
      : current.dueDate;

  if (dueDate && dueDate < issueDate) {
    throw new FinanceServiceError(
      'La date d’échéance ne peut pas être antérieure à la date d’émission.',
      400
    );
  }

  const totals = calculateInvoiceTotals({
    items: input.items,
    discountPercent: input.discountPercent,
    additionalFees: input.additionalFees,
    additionalFeesTvaRate: input.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: input.additionalFeesIsTvaExempt,
  });

  if (totals.totalTtcCents < current.amountPaidCents) {
    throw new FinanceServiceError(
      `Le nouveau montant TTC (${centsToAmount(totals.totalTtcCents)} MAD) ne peut pas être inférieur au montant déjà payé (${current.amountPaid} MAD).`,
      400
    );
  }

  const remainingCents = Math.max(0, totals.totalTtcCents - current.amountPaidCents);
  let nextStatus: InvoiceStatus = current.status;
  if (current.amountPaidCents > 0) {
    nextStatus = remainingCents === 0 ? 'Payée' : 'Partiellement payée';
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE invoices SET
        issue_date = ?,
        due_date = ?,
        status = ?,
        discount_percent = ?,
        discount_amount_cents = ?,
        subtotal_ht_cents = ?,
        taxable_base_cents = ?,
        additional_fees_cents = ?,
        additional_fees_tva_rate = ?,
        additional_fees_is_tva_exempt = ?,
        additional_fees_label = ?,
        tva_amount_cents = ?,
        total_ttc_cents = ?,
        remaining_cents = ?,
        payment_terms = ?,
        observations = ?,
        internal_notes = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      issueDate,
      dueDate,
      nextStatus,
      totals.globalDiscountPercent,
      totals.totalDiscountCents,
      totals.subtotalHtCents,
      totals.taxableBaseCents,
      totals.additionalFeesCents,
      totals.additionalFeesTvaRate,
      totals.additionalFeesIsTvaExempt ? 1 : 0,
      input.additionalFeesLabel !== undefined
        ? input.additionalFeesLabel?.trim() || null
        : current.additionalFeesLabel,
      totals.totalTvaCents,
      totals.totalTtcCents,
      remainingCents,
      input.paymentTerms !== undefined
        ? input.paymentTerms?.trim() || null
        : current.paymentTerms,
      input.observations !== undefined
        ? input.observations?.trim() || null
        : current.observations,
      input.internalNotes !== undefined
        ? input.internalNotes?.trim() || null
        : current.internalNotes ?? null,
      input.invoiceId
    );

    db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(
      input.invoiceId
    );
    const insertItem = db.prepare(
      `INSERT INTO invoice_items (
        invoice_id, fee_id, label, description, quantity, unit_label,
        unit_price_cents, discount_percent, tva_rate, is_tva_exempt,
        line_ht_before_discount_cents, line_discount_cents,
        line_ht_cents, line_tva_cents, line_ttc_cents, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const line of totals.lines) {
      insertItem.run(
        input.invoiceId,
        line.feeId,
        line.label,
        line.description,
        line.quantity,
        line.unitLabel,
        line.unitPriceCents,
        line.discountPercent,
        line.tvaRate,
        line.isTvaExempt ? 1 : 0,
        line.lineHtBeforeDiscountCents,
        line.lineDiscountCents,
        line.lineTaxableHtCents,
        line.lineTvaCents,
        line.lineTtcCents,
        line.sortOrder
      );
    }

    addInvoiceHistoryEntry({
      invoiceId: input.invoiceId,
      action: isIssuedEdit ? 'INVOICE_ISSUED_UPDATE' : 'INVOICE_DRAFT_UPDATE',
      summary: isIssuedEdit
        ? `Modification contrôlée après émission : ${editReason}`
        : 'Mise à jour du brouillon de facture',
      details: {
        previousTotalTtcCents: current.totalTtcCents,
        newTotalTtcCents: totals.totalTtcCents,
        reason: editReason || null,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: isIssuedEdit ? 'INVOICE_ISSUED_UPDATE' : 'INVOICE_UPDATE',
      targetType: 'INVOICE',
      targetId: input.invoiceId,
      details: {
        reference: current.reference,
        previousTotalTtcCents: current.totalTtcCents,
        newTotalTtcCents: totals.totalTtcCents,
        reason: editReason || null,
      },
      ipAddress: input.ipAddress,
    });
  })();

  return getAdminInvoiceById(input.invoiceId);
}

export function changeInvoiceStatus(input: {
  invoiceId: number;
  status: 'Émise' | 'Envoyée';
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): InvoiceDto {
  const db = getDb();
  const current = getAdminInvoiceById(input.invoiceId);
  if (current.status === 'Annulée' || current.status === 'Payée') {
    throw new FinanceServiceError(
      `Impossible de changer le statut d’une facture ${current.status.toLowerCase()}.`,
      400
    );
  }
  if (!['Émise', 'Envoyée'].includes(input.status)) {
    throw new FinanceServiceError('Transition de statut invalide.', 400);
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE invoices SET status = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(input.status, input.invoiceId);

    addInvoiceHistoryEntry({
      invoiceId: input.invoiceId,
      action: 'INVOICE_STATUS_CHANGE',
      summary: `Statut modifié : ${current.status} → ${input.status}`,
      details: { previousStatus: current.status, newStatus: input.status },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'INVOICE_STATUS_CHANGE',
      targetType: 'INVOICE',
      targetId: input.invoiceId,
      details: {
        reference: current.reference,
        previousStatus: current.status,
        newStatus: input.status,
      },
      ipAddress: input.ipAddress,
    });
    if (current.status === 'Brouillon' && (input.status === 'Émise' || input.status === 'Envoyée')) {
      notifyClientInvoiceIssued({
        invoiceId: input.invoiceId,
        companyId: current.companyId,
        reference: current.reference,
        totalTtcCents: current.totalTtcCents,
        dueDate: current.dueDate,
      });
    }
  })();

  return getAdminInvoiceById(input.invoiceId);
}

export function duplicateInvoice(input: {
  invoiceId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): InvoiceDto {
  const source = getAdminInvoiceById(input.invoiceId);
  const items: InvoiceItemInput[] = (source.items || []).map((it) => ({
    feeId: it.feeId,
    label: it.label,
    description: it.description,
    quantity: it.quantity,
    unitLabel: it.unitLabel,
    unitPrice: it.unitPrice,
    discountPercent: it.discountPercent,
    tvaRate: it.tvaRate,
    isTvaExempt: it.isTvaExempt,
  }));

  const duplicated = createInvoice({
    companyId: source.companyId,
    status: 'Brouillon',
    issueDate: getCasablancaToday(),
    dueDate: null,
    discountPercent: source.discountPercent,
    additionalFees: source.additionalFees,
    additionalFeesTvaRate: source.additionalFeesTvaRate,
    additionalFeesIsTvaExempt: source.additionalFeesIsTvaExempt,
    additionalFeesLabel: source.additionalFeesLabel,
    paymentTerms: source.paymentTerms,
    observations: source.observations,
    internalNotes: source.internalNotes,
    items,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    ipAddress: input.ipAddress,
  });

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    action: 'INVOICE_DUPLICATE',
    targetType: 'INVOICE',
    targetId: duplicated.id,
    details: {
      sourceInvoiceId: source.id,
      sourceReference: source.reference,
      newReference: duplicated.reference,
    },
    ipAddress: input.ipAddress,
  });

  return duplicated;
}

export function cancelInvoice(input: {
  invoiceId: number;
  reason: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): InvoiceDto {
  const db = getDb();
  const current = getAdminInvoiceById(input.invoiceId);

  if (current.status === 'Annulée') {
    throw new FinanceServiceError('Cette facture est déjà annulée.', 400);
  }
  if (current.amountPaidCents > 0) {
    throw new FinanceServiceError(
      'Impossible d’annuler une facture ayant des paiements actifs enregistrés. Veuillez d’abord annuler les paiements associés.',
      400
    );
  }

  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new FinanceServiceError(
      'Le motif d’annulation est obligatoire (au moins 3 caractères).',
      400
    );
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE invoices SET
        status = 'Annulée',
        remaining_cents = 0,
        cancellation_reason = ?,
        cancelled_at = datetime('now'),
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(reason, input.invoiceId);

    addInvoiceHistoryEntry({
      invoiceId: input.invoiceId,
      action: 'INVOICE_CANCEL',
      summary: `Facture annulée : ${reason}`,
      details: { reason },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'INVOICE_CANCEL',
      targetType: 'INVOICE',
      targetId: input.invoiceId,
      details: { reference: current.reference, reason },
      ipAddress: input.ipAddress,
    });
  })();

  return getAdminInvoiceById(input.invoiceId);
}

export function convertQuotationToInvoice(input: {
  quotationId: number;
  status?: 'Brouillon' | 'Émise' | 'Envoyée';
  issueDate?: string;
  dueDate?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): InvoiceDto {
  syncExpiredQuotations();
  const db = getDb();

  const status = input.status ?? 'Émise';
  if (!['Brouillon', 'Émise', 'Envoyée'].includes(status)) {
    throw new FinanceServiceError('Statut initial de facture invalide.', 400);
  }

  const issueDate = input.issueDate
    ? validateIsoDate(input.issueDate, 'La date d’émission')
    : getCasablancaToday();
  const dueDate =
    input.dueDate && input.dueDate.trim()
      ? validateIsoDate(input.dueDate, 'La date d’échéance')
      : null;

  if (dueDate && dueDate < issueDate) {
    throw new FinanceServiceError(
      'La date d’échéance ne peut pas être antérieure à la date d’émission.',
      400
    );
  }

  const settings = getFinancialSettings();
  let createdInvoiceId = 0;

  db.transaction(() => {
    const quotation = db
      .prepare(
        `SELECT q.id, q.reference, q.company_id, q.status,
                q.discount_percent, q.additional_fees,
                q.additional_fees_tva_rate, q.additional_fees_is_tva_exempt,
                q.additional_fees_label, q.payment_terms, q.notes,
                q.client_snapshot_json
         FROM quotations q
         WHERE q.id = ?`
      )
      .get(input.quotationId) as
      | {
          id: number;
          reference: string;
          company_id: number;
          status: string;
          discount_percent: number;
          additional_fees: number;
          additional_fees_tva_rate: number;
          additional_fees_is_tva_exempt: number;
          additional_fees_label: string | null;
          payment_terms: string | null;
          notes: string | null;
          client_snapshot_json: string | null;
        }
      | undefined;

    if (!quotation) {
      throw new QuotationServiceError('Devis introuvable.', 404);
    }

    if (quotation.status !== 'Accepté') {
      throw new QuotationServiceError(
        `Seul un devis au statut « Accepté » peut être converti en facture (statut actuel : ${quotation.status}).`,
        409
      );
    }

    const existingInvoice = db
      .prepare(
        'SELECT id, reference, status FROM invoices WHERE quotation_id = ? LIMIT 1'
      )
      .get(quotation.id) as
      | { id: number; reference: string; status: string }
      | undefined;

    if (existingInvoice) {
      throw new QuotationServiceError(
        `Ce devis a déjà été converti en facture (${existingInvoice.reference}).`,
        409
      );
    }

    const { company, snapshot: liveSnapshot } = loadCompanySnapshot(
      quotation.company_id
    );
    if (company.is_archived === 1) {
      throw new FinanceServiceError(
        'Impossible de créer une facture pour une entreprise archivée.',
        400
      );
    }

    let snapshot: InvoiceClientSnapshot = liveSnapshot;
    if (quotation.client_snapshot_json) {
      try {
        const parsedSnap = JSON.parse(
          quotation.client_snapshot_json
        ) as Partial<InvoiceClientSnapshot>;
        if (parsedSnap && parsedSnap.companyName) {
          snapshot = {
            companyName: parsedSnap.companyName,
            legalForm: parsedSnap.legalForm ?? liveSnapshot.legalForm,
            ifNumber: parsedSnap.ifNumber ?? liveSnapshot.ifNumber,
            iceNumber: parsedSnap.iceNumber ?? liveSnapshot.iceNumber,
            rcNumber: parsedSnap.rcNumber ?? liveSnapshot.rcNumber,
            address: parsedSnap.address ?? liveSnapshot.address,
            city: parsedSnap.city ?? liveSnapshot.city,
            phone: parsedSnap.phone ?? liveSnapshot.phone,
            email: parsedSnap.email ?? liveSnapshot.email,
          };
        }
      } catch {
        snapshot = liveSnapshot;
      }
    }

    const qItems = db
      .prepare(
        `SELECT label, description, quantity, unit_label, unit_price,
                discount_percent, tva_rate, is_tva_exempt
         FROM quotation_items
         WHERE quotation_id = ?
         ORDER BY sort_order ASC, id ASC`
      )
      .all(quotation.id) as Array<{
      label: string;
      description: string | null;
      quantity: number;
      unit_label: string | null;
      unit_price: number;
      discount_percent: number;
      tva_rate: number;
      is_tva_exempt: number;
    }>;

    if (qItems.length === 0) {
      throw new QuotationServiceError(
        'Le devis ne contient aucune ligne de prestation à convertir.',
        400
      );
    }

    const itemInputs: InvoiceItemInput[] = qItems.map((it) => ({
      feeId: null,
      label: it.label,
      description: it.description,
      quantity: Number(it.quantity),
      unitLabel: it.unit_label || 'Forfait',
      unitPrice: Number(it.unit_price),
      discountPercent: Number(it.discount_percent ?? 0),
      tvaRate: Number(it.tva_rate ?? 20),
      isTvaExempt: it.is_tva_exempt === 1,
    }));

    const totals = calculateInvoiceTotals({
      items: itemInputs,
      discountPercent: Number(quotation.discount_percent ?? 0),
      additionalFees: Number(quotation.additional_fees ?? 0),
      additionalFeesTvaRate: Number(quotation.additional_fees_tva_rate ?? 20),
      additionalFeesIsTvaExempt: quotation.additional_fees_is_tva_exempt === 1,
    });

    const paymentTerms =
      quotation.payment_terms && quotation.payment_terms.trim().length > 0
        ? quotation.payment_terms.trim()
        : settings.defaultPaymentTerms;

    const observations = quotation.notes?.trim()
      ? `Devis ${quotation.reference} — ${quotation.notes.trim()}`.slice(0, 2000)
      : `Facture issue du devis ${quotation.reference}`;

    const invoiceReference = generateNextInvoiceReference(issueDate);

    const info = db
      .prepare(
        `INSERT INTO invoices (
          reference, quotation_id, company_id, status, issue_date, due_date,
          discount_percent, discount_amount_cents, subtotal_ht_cents, taxable_base_cents,
          additional_fees_cents, additional_fees_tva_rate, additional_fees_is_tva_exempt,
          additional_fees_label, tva_amount_cents, total_ttc_cents,
          amount_paid_cents, remaining_cents,
          payment_terms, observations, internal_notes, client_snapshot_json,
          created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        invoiceReference,
        quotation.id,
        quotation.company_id,
        status,
        issueDate,
        dueDate,
        totals.globalDiscountPercent,
        totals.totalDiscountCents,
        totals.subtotalHtCents,
        totals.taxableBaseCents,
        totals.additionalFeesCents,
        totals.additionalFeesTvaRate,
        totals.additionalFeesIsTvaExempt ? 1 : 0,
        quotation.additional_fees_label?.trim() || null,
        totals.totalTvaCents,
        totals.totalTtcCents,
        totals.totalTtcCents,
        paymentTerms,
        observations,
        JSON.stringify(snapshot),
        input.actorId
      );

    createdInvoiceId = Number(info.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO invoice_items (
        invoice_id, fee_id, label, description, quantity, unit_label,
        unit_price_cents, discount_percent, tva_rate, is_tva_exempt,
        line_ht_before_discount_cents, line_discount_cents,
        line_ht_cents, line_tva_cents, line_ttc_cents, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const line of totals.lines) {
      insertItem.run(
        createdInvoiceId,
        line.feeId,
        line.label,
        line.description,
        line.quantity,
        line.unitLabel,
        line.unitPriceCents,
        line.discountPercent,
        line.tvaRate,
        line.isTvaExempt ? 1 : 0,
        line.lineHtBeforeDiscountCents,
        line.lineDiscountCents,
        line.lineTaxableHtCents,
        line.lineTvaCents,
        line.lineTtcCents,
        line.sortOrder
      );
    }

    addInvoiceHistoryEntry({
      invoiceId: createdInvoiceId,
      action: 'INVOICE_CREATE_FROM_QUOTATION',
      summary: `Création de la facture ${invoiceReference} depuis le devis ${quotation.reference} (${status})`,
      details: {
        quotationId: quotation.id,
        quotationReference: quotation.reference,
        totalTtcCents: totals.totalTtcCents,
        status,
      },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'QUOTATION_CONVERT_TO_INVOICE',
      targetType: 'QUOTATION',
      targetId: quotation.id,
      details: {
        quotationId: quotation.id,
        quotationReference: quotation.reference,
        invoiceId: createdInvoiceId,
        invoiceReference,
        companyId: quotation.company_id,
        totalTtcCents: totals.totalTtcCents,
      },
      ipAddress: input.ipAddress,
    });
    if (status === 'Émise' || status === 'Envoyée') {
      notifyClientInvoiceIssued({
        invoiceId: createdInvoiceId,
        companyId: quotation.company_id,
        reference: invoiceReference,
        totalTtcCents: totals.totalTtcCents,
        dueDate,
      });
    }
  })();

  return getAdminInvoiceById(createdInvoiceId);
}

// ================= CLIENT ISOLATED READ-ONLY VIEWS =================

function toClientInvoiceDto(row: InvoiceDbRow): ClientInvoiceDto {
  return {
    id: row.id,
    reference: row.reference,
    companyId: row.company_id,
    companyName: row.company_name,
    companyIf: row.if_number,
    status: row.status,
    paymentStatus: computeInvoicePaymentStatus(
      row.amount_paid_cents,
      row.total_ttc_cents,
      row.status
    ),
    paymentProgressPercent: computePaymentProgressPercent(
      row.amount_paid_cents,
      row.total_ttc_cents
    ),
    issueDate: row.issue_date,
    dueDate: row.due_date,
    discountPercent: row.discount_percent,
    discountAmount: centsToAmount(row.discount_amount_cents),
    subtotalHt: centsToAmount(row.subtotal_ht_cents),
    taxableBase: centsToAmount(row.taxable_base_cents),
    additionalFees: centsToAmount(row.additional_fees_cents),
    additionalFeesTvaRate: row.additional_fees_tva_rate,
    additionalFeesIsTvaExempt: row.additional_fees_is_tva_exempt === 1,
    additionalFeesLabel: row.additional_fees_label,
    tvaAmount: centsToAmount(row.tva_amount_cents),
    totalTtc: centsToAmount(row.total_ttc_cents),
    amountPaid: centsToAmount(row.amount_paid_cents),
    remainingBalance: centsToAmount(row.remaining_cents),
    paymentTerms: row.payment_terms,
    observations: row.observations,
    clientSnapshot: parseClientSnapshot(row.client_snapshot_json),
  };
}

export function listClientInvoices(
  companyId: number,
  params?: { status?: string; paymentStatus?: string; search?: string }
): ClientInvoiceDto[] {
  syncOverdueInvoices();
  const db = getDb();
  const conditions: string[] = [
    'i.company_id = ?',
    "i.status != 'Brouillon'",
  ];
  const queryParams: unknown[] = [companyId];

  if (
    params?.status &&
    params.status !== 'ALL' &&
    params.status !== 'Brouillon' &&
    INVOICE_STATUSES.includes(params.status as InvoiceStatus)
  ) {
    conditions.push('i.status = ?');
    queryParams.push(params.status);
  }

  if (params?.paymentStatus && params.paymentStatus !== 'ALL') {
    const ps = params.paymentStatus.trim();
    if (ps === 'Non payée' || ps === 'UNPAID') {
      conditions.push("i.status != 'Annulée' AND i.amount_paid_cents = 0");
    } else if (ps === 'Partiellement payée' || ps === 'PARTIAL') {
      conditions.push(
        "i.status != 'Annulée' AND i.amount_paid_cents > 0 AND i.remaining_cents > 0"
      );
    } else if (ps === 'Payée' || ps === 'PAID') {
      conditions.push(
        "i.status != 'Annulée' AND i.total_ttc_cents > 0 AND i.amount_paid_cents >= i.total_ttc_cents"
      );
    }
  }

  if (params?.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      '(i.reference LIKE ? OR COALESCE(i.observations, \'\') LIKE ?)'
    );
    queryParams.push(q, q);
  }

  const rows = db
    .prepare(
      `SELECT i.*, c.company_name, c.if_number
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY i.issue_date DESC, i.id DESC`
    )
    .all(...queryParams) as InvoiceDbRow[];

  const paymentsMap = loadClientInvoicePaymentsMap(companyId);

  return rows.map((row) => {
    const dto = toClientInvoiceDto(row);
    dto.payments = paymentsMap.get(row.id) || [];
    return dto;
  });
}

export function getClientInvoiceById(
  companyId: number,
  invoiceId: number
): ClientInvoiceDto {
  syncOverdueInvoices();
  const db = getDb();
  const row = db
    .prepare(
      `SELECT i.*, c.company_name, c.if_number
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.id = ? AND i.company_id = ? AND i.status != 'Brouillon'`
    )
    .get(invoiceId, companyId) as InvoiceDbRow | undefined;

  if (!row) {
    throw new FinanceServiceError('Facture introuvable.', 404);
  }

  const dto = toClientInvoiceDto(row);
  dto.items = loadInvoiceItems(invoiceId);
  dto.payments = loadClientInvoicePaymentsMap(companyId, invoiceId).get(invoiceId) || [];
  return dto;
}
