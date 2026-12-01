import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';
import { getCompanyDetails, type AdminCompanyRecord } from './clients.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  amountToCents,
  assertFiniteRange,
  centsToAmount,
  FinanceServiceError,
  getFinancialSettings,
} from './financialSettings.service.ts';
import {
  addInvoiceHistoryEntry,
  listClientInvoices,
  syncOverdueInvoices,
  type ClientInvoiceDto,
} from './invoices.service.ts';
import { createNotification } from './notifications.service.ts';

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
  invoiceTotalTtc: number;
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
  createdByAdminId: number | null;
  createdAt: string;
}

interface PaymentRow {
  id: number;
  receipt_reference: string;
  invoice_id: number;
  invoice_reference: string;
  invoice_status: string;
  invoice_total_ttc_cents: number;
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
  return {
    id: row.id,
    receiptReference: row.receipt_reference,
    invoiceId: row.invoice_id,
    invoiceReference: row.invoice_reference,
    invoiceStatus: row.invoice_status,
    invoiceTotalTtc: centsToAmount(row.invoice_total_ttc_cents),
    invoiceRemainingBalance: centsToAmount(row.invoice_remaining_cents),
    companyId: row.company_id,
    companyName: row.company_name,
    companyIf: row.if_number,
    amount: centsToAmount(row.amount_cents),
    amountCents: row.amount_cents,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method,
    paymentReference: row.payment_reference,
    observation: row.observation,
    isVoided: row.is_voided === 1,
    voidReason: row.void_reason,
    voidedAt: row.voided_at,
    createdByAdminId: row.created_by_admin_id,
    createdAt: row.created_at,
  };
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

export function listAdminPayments(params: {
  companyId?: number;
  invoiceId?: number;
  paymentMethod?: string;
  dateFrom?: string;
  dateTo?: string;
  includeVoided?: boolean;
  search?: string;
}): PaymentDto[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (!params.includeVoided) {
    conditions.push('p.is_voided = 0');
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
      '(p.receipt_reference LIKE ? OR i.reference LIKE ? OR c.company_name LIKE ? OR COALESCE(p.payment_reference, \'\') LIKE ?)'
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT
        p.*,
        i.reference AS invoice_reference,
        i.status AS invoice_status,
        i.total_ttc_cents AS invoice_total_ttc_cents,
        i.remaining_cents AS invoice_remaining_cents,
        c.company_name,
        c.if_number
       FROM payments p
       INNER JOIN invoices i ON i.id = p.invoice_id
       INNER JOIN companies c ON c.id = p.company_id
       ${whereClause}
       ORDER BY p.payment_date DESC, p.id DESC`
    )
    .all(...queryParams) as PaymentRow[];

  return rows.map(mapPaymentRow);
}

export function getAdminPaymentById(paymentId: number): PaymentDto {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
        p.*,
        i.reference AS invoice_reference,
        i.status AS invoice_status,
        i.total_ttc_cents AS invoice_total_ttc_cents,
        i.remaining_cents AS invoice_remaining_cents,
        c.company_name,
        c.if_number
       FROM payments p
       INNER JOIN invoices i ON i.id = p.invoice_id
       INNER JOIN companies c ON c.id = p.company_id
       WHERE p.id = ?`
    )
    .get(paymentId) as PaymentRow | undefined;
  if (!row) {
    throw new FinanceServiceError('Paiement introuvable.', 404);
  }
  return mapPaymentRow(row);
}

export function getClientPaymentById(
  companyId: number,
  paymentId: number
): PaymentDto {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
        p.*,
        i.reference AS invoice_reference,
        i.status AS invoice_status,
        i.total_ttc_cents AS invoice_total_ttc_cents,
        i.remaining_cents AS invoice_remaining_cents,
        c.company_name,
        c.if_number
       FROM payments p
       INNER JOIN invoices i ON i.id = p.invoice_id
       INNER JOIN companies c ON c.id = p.company_id
       WHERE p.id = ? AND p.company_id = ? AND p.is_voided = 0 AND i.status != 'Brouillon'`
    )
    .get(paymentId, companyId) as PaymentRow | undefined;

  if (!row) {
    throw new FinanceServiceError('Reçu de paiement introuvable.', 404);
  }
  return mapPaymentRow(row);
}

export function listClientPayments(companyId: number): PaymentDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
        p.*,
        i.reference AS invoice_reference,
        i.status AS invoice_status,
        i.total_ttc_cents AS invoice_total_ttc_cents,
        i.remaining_cents AS invoice_remaining_cents,
        c.company_name,
        c.if_number
       FROM payments p
       INNER JOIN invoices i ON i.id = p.invoice_id
       INNER JOIN companies c ON c.id = p.company_id
       WHERE p.company_id = ? AND p.is_voided = 0 AND i.status != 'Brouillon'
       ORDER BY p.payment_date DESC, p.id DESC`
    )
    .all(companyId) as PaymentRow[];

  return rows.map(mapPaymentRow);
}

export interface ClientAccountStatementDto {
  company: Pick<
    AdminCompanyRecord,
    'id' | 'companyName' | 'legalForm' | 'ifNumber' | 'iceNumber' | 'city' | 'address' | 'email' | 'phone'
  >;
  generatedAt: string;
  summary: {
    totalInvoiced: number;
    totalPaid: number;
    totalRemaining: number;
    activeInvoicesCount: number;
    overdueInvoicesCount: number;
    paidInvoicesCount: number;
    unpaidOrPartialCount: number;
  };
  invoices: ClientInvoiceDto[];
  payments: PaymentDto[];
}

export function getClientAccountStatement(
  companyId: number
): ClientAccountStatementDto {
  const details = getCompanyDetails(companyId);
  if (!details) {
    throw new FinanceServiceError('Entreprise introuvable.', 404);
  }

  const invoices = listClientInvoices(companyId);
  const payments = listClientPayments(companyId);

  const activeInvoices = invoices.filter(
    (inv) => inv.status !== 'Brouillon' && inv.status !== 'Annulée'
  );
  const totalInvoicedCents = activeInvoices.reduce(
    (sum, inv) => sum + amountToCents(inv.totalTtc),
    0
  );
  const totalPaidCents = payments
    .filter((p) => !p.isVoided)
    .reduce((sum, p) => sum + p.amountCents, 0);
  const totalRemainingCents = activeInvoices.reduce(
    (sum, inv) => sum + amountToCents(inv.remainingBalance),
    0
  );

  const overdueInvoicesCount = activeInvoices.filter(
    (inv) => inv.status === 'En retard'
  ).length;
  const paidInvoicesCount = activeInvoices.filter(
    (inv) => inv.status === 'Payée'
  ).length;
  const unpaidOrPartialCount = activeInvoices.filter(
    (inv) => inv.remainingBalance > 0
  ).length;

  return {
    company: {
      id: details.company.id,
      companyName: details.company.companyName,
      legalForm: details.company.legalForm,
      ifNumber: details.company.ifNumber,
      iceNumber: details.company.iceNumber,
      city: details.company.city,
      address: details.company.address,
      email: details.company.email,
      phone: details.company.phone,
    },
    generatedAt: new Date().toISOString(),
    summary: {
      totalInvoiced: centsToAmount(totalInvoicedCents),
      totalPaid: centsToAmount(totalPaidCents),
      totalRemaining: centsToAmount(totalRemainingCents),
      activeInvoicesCount: activeInvoices.length,
      overdueInvoicesCount,
      paidInvoicesCount,
      unpaidOrPartialCount,
    },
    invoices,
    payments,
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

    // 3. Overpayment guard
    const currentRemainingCents = Math.max(
      0,
      invoice.total_ttc_cents - invoice.amount_paid_cents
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

    const newPaidCents = invoice.amount_paid_cents + amountCents;
    const newRemainingCents = Math.max(0, invoice.total_ttc_cents - newPaidCents);
    const newInvoiceStatus =
      newPaidCents >= invoice.total_ttc_cents ? 'Payée' : 'Partiellement payée';

    db.prepare(
      `UPDATE invoices SET
        amount_paid_cents = ?,
        remaining_cents = ?,
        status = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(newPaidCents, newRemainingCents, newInvoiceStatus, input.invoiceId);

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

    addInvoiceHistoryEntry({
      invoiceId: input.invoiceId,
      action: 'PAYMENT_RECORD',
      summary: `Paiement enregistré (${receiptReference}) : ${centsToAmount(amountCents)} MAD via ${input.paymentMethod}`,
      details: {
        paymentId: createdPaymentId,
        receiptReference,
        amountCents,
        newStatus: newInvoiceStatus,
        remainingCents: newRemainingCents,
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
    createNotification({
      recipientRole: 'CLIENT',
      companyId: invoice.company_id,
      eventType: 'PAYMENT_RECEIVED',
      entityType: 'PAYMENT',
      entityId: createdPaymentId,
      severity: 'INFO',
      title: `Paiement reçu : ${receiptReference}`,
      message: `Votre paiement de ${centsToAmount(amountCents).toFixed(2)} MAD pour la facture ${invoice.reference} (${input.paymentMethod}) a été enregistré. Solde restant : ${centsToAmount(newRemainingCents).toFixed(2)} MAD.`,
    });
  })();

  return getAdminPaymentById(createdPaymentId);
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
          is_voided: number;
        }
      | undefined;

    if (!payment) {
      throw new FinanceServiceError('Paiement introuvable.', 404);
    }
    if (payment.is_voided === 1) {
      throw new FinanceServiceError('Ce paiement est déjà annulé.', 400);
    }

    const invoice = db
      .prepare(
        'SELECT id, reference, total_ttc_cents, amount_paid_cents, due_date FROM invoices WHERE id = ?'
      )
      .get(payment.invoice_id) as {
      id: number;
      reference: string;
      total_ttc_cents: number;
      amount_paid_cents: number;
      due_date: string | null;
    };

    db.prepare(
      `UPDATE payments SET
        is_voided = 1,
        void_reason = ?,
        voided_at = datetime('now')
       WHERE id = ?`
    ).run(reason, input.paymentId);

    // Remove the linked treasury inflow entry for voided payment
    db.prepare(
      "DELETE FROM cash_movements WHERE source_type = 'PAYMENT' AND source_id = ?"
    ).run(input.paymentId);

    const newPaidCents = Math.max(
      0,
      invoice.amount_paid_cents - payment.amount_cents
    );
    const newRemainingCents = Math.max(0, invoice.total_ttc_cents - newPaidCents);
    const today = getCasablancaToday();
    let newStatus = 'Émise';
    if (newPaidCents >= invoice.total_ttc_cents && invoice.total_ttc_cents > 0) {
      newStatus = 'Payée';
    } else if (invoice.due_date && invoice.due_date < today) {
      newStatus = 'En retard';
    } else if (newPaidCents > 0) {
      newStatus = 'Partiellement payée';
    }

    db.prepare(
      `UPDATE invoices SET
        amount_paid_cents = ?,
        remaining_cents = ?,
        status = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(newPaidCents, newRemainingCents, newStatus, invoice.id);

    addInvoiceHistoryEntry({
      invoiceId: invoice.id,
      action: 'PAYMENT_VOID',
      summary: `Paiement ${payment.receipt_reference} annulé (${centsToAmount(payment.amount_cents)} MAD) : ${reason}`,
      details: {
        paymentId: payment.id,
        receiptReference: payment.receipt_reference,
        reason,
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
        invoiceId: invoice.id,
        reason,
      },
      ipAddress: input.ipAddress,
    });
  })();

  syncOverdueInvoices();
  return getAdminPaymentById(input.paymentId);
}
