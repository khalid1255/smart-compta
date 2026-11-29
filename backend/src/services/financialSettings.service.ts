import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';

export class FinanceServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'FinanceServiceError';
    this.statusCode = statusCode;
  }
}

export function centsToAmount(cents: number): number {
  return Math.round(cents) / 100;
}

export function amountToCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100);
}

export function assertFiniteRange(
  val: number,
  min: number,
  max: number,
  errorMessage: string
): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    throw new FinanceServiceError(errorMessage, 400);
  }
  return val;
}

export interface FinancialSettingsDto {
  invoicePrefix: string;
  invoiceNumberPadding: number;
  receiptPrefix: string;
  feeReportPrefix: string;
  statementPrefix: string;
  bankName: string | null;
  bankRib: string | null;
  bankIban: string | null;
  bankSwift: string | null;
  defaultPaymentTerms: string | null;
  defaultPdfFooter: string | null;
  showBankDetailsOnInvoice: boolean;
  showHeaderOnPdf: boolean;
  currencyDisplay: string;
  initialCashBalance: number;
  initialCashBalanceCents: number;
  allowOverpaymentWithConfirmation: boolean;
  updatedAt: string;
}

export interface ExpenseCategoryDto {
  id: number;
  name: string;
  isDefault: boolean;
  usageCount: number;
  createdAt: string;
}

interface FinancialSettingsRow {
  id: number;
  invoice_prefix: string;
  invoice_number_padding: number;
  receipt_prefix: string;
  fee_report_prefix: string;
  statement_prefix: string;
  bank_name: string | null;
  bank_rib: string | null;
  bank_iban: string | null;
  bank_swift: string | null;
  default_payment_terms: string | null;
  default_pdf_footer: string | null;
  show_bank_details_on_invoice: number;
  show_header_on_pdf: number;
  currency_display: string;
  initial_cash_balance_cents: number;
  allow_overpayment_with_confirmation: number;
  updated_at: string;
}

function cleanNullableText(val: string | null | undefined, maxLen = 500): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function sanitizePrefix(val: string | undefined, fallback: string, label: string): string {
  const cleaned = (val ?? fallback).trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,12}$/.test(cleaned)) {
    throw new FinanceServiceError(
      `${label} invalide (2 à 12 caractères alphanumériques, tirets ou underscores).`,
      400
    );
  }
  return cleaned;
}

function mapSettingsRow(row: FinancialSettingsRow): FinancialSettingsDto {
  return {
    invoicePrefix: row.invoice_prefix,
    invoiceNumberPadding: row.invoice_number_padding,
    receiptPrefix: row.receipt_prefix,
    feeReportPrefix: row.fee_report_prefix,
    statementPrefix: row.statement_prefix,
    bankName: row.bank_name,
    bankRib: row.bank_rib,
    bankIban: row.bank_iban,
    bankSwift: row.bank_swift,
    defaultPaymentTerms: row.default_payment_terms,
    defaultPdfFooter: row.default_pdf_footer,
    showBankDetailsOnInvoice: row.show_bank_details_on_invoice === 1,
    showHeaderOnPdf: row.show_header_on_pdf === 1,
    currencyDisplay: row.currency_display || 'MAD',
    initialCashBalance: centsToAmount(row.initial_cash_balance_cents),
    initialCashBalanceCents: row.initial_cash_balance_cents,
    allowOverpaymentWithConfirmation:
      row.allow_overpayment_with_confirmation === 1,
    updatedAt: row.updated_at,
  };
}

export function getFinancialSettings(): FinancialSettingsDto {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM financial_settings WHERE id = 1')
    .get() as FinancialSettingsRow | undefined;

  if (!row) {
    db.prepare('INSERT OR IGNORE INTO financial_settings (id) VALUES (1)').run();
    const fresh = db
      .prepare('SELECT * FROM financial_settings WHERE id = 1')
      .get() as FinancialSettingsRow;
    return mapSettingsRow(fresh);
  }
  return mapSettingsRow(row);
}

export function updateFinancialSettings(input: {
  invoicePrefix?: string;
  invoiceNumberPadding?: number;
  receiptPrefix?: string;
  feeReportPrefix?: string;
  statementPrefix?: string;
  bankName?: string | null;
  bankRib?: string | null;
  bankIban?: string | null;
  bankSwift?: string | null;
  defaultPaymentTerms?: string | null;
  defaultPdfFooter?: string | null;
  showBankDetailsOnInvoice?: boolean;
  showHeaderOnPdf?: boolean;
  currencyDisplay?: string;
  initialCashBalance?: number;
  allowOverpaymentWithConfirmation?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): FinancialSettingsDto {
  const db = getDb();
  const current = getFinancialSettings();

  const invoicePrefix =
    input.invoicePrefix !== undefined
      ? sanitizePrefix(input.invoicePrefix, current.invoicePrefix, 'Le préfixe de facturation')
      : current.invoicePrefix;
  const receiptPrefix =
    input.receiptPrefix !== undefined
      ? sanitizePrefix(input.receiptPrefix, current.receiptPrefix, 'Le préfixe de reçu')
      : current.receiptPrefix;
  const feeReportPrefix =
    input.feeReportPrefix !== undefined
      ? sanitizePrefix(input.feeReportPrefix, current.feeReportPrefix, 'Le préfixe d’état des honoraires')
      : current.feeReportPrefix;
  const statementPrefix =
    input.statementPrefix !== undefined
      ? sanitizePrefix(input.statementPrefix, current.statementPrefix, 'Le préfixe de relevé client')
      : current.statementPrefix;

  const invoiceNumberPadding =
    input.invoiceNumberPadding !== undefined
      ? Math.round(
          assertFiniteRange(
            Number(input.invoiceNumberPadding),
            3,
            8,
            'Le format de numérotation doit être compris entre 3 et 8 chiffres.'
          )
        )
      : current.invoiceNumberPadding;

  const initialCashBalanceCents =
    input.initialCashBalance !== undefined
      ? amountToCents(
          assertFiniteRange(
            Number(input.initialCashBalance),
            -1_000_000_000,
            1_000_000_000,
            'Le solde initial de trésorerie est invalide.'
          )
        )
      : current.initialCashBalanceCents;

  const currencyDisplay =
    input.currencyDisplay !== undefined
      ? (input.currencyDisplay.trim() || 'MAD').slice(0, 10)
      : current.currencyDisplay;

  db.transaction(() => {
    db.prepare(
      `UPDATE financial_settings SET
        invoice_prefix = ?,
        invoice_number_padding = ?,
        receipt_prefix = ?,
        fee_report_prefix = ?,
        statement_prefix = ?,
        bank_name = ?,
        bank_rib = ?,
        bank_iban = ?,
        bank_swift = ?,
        default_payment_terms = ?,
        default_pdf_footer = ?,
        show_bank_details_on_invoice = ?,
        show_header_on_pdf = ?,
        currency_display = ?,
        initial_cash_balance_cents = ?,
        allow_overpayment_with_confirmation = ?,
        updated_at = datetime('now')
       WHERE id = 1`
    ).run(
      invoicePrefix,
      invoiceNumberPadding,
      receiptPrefix,
      feeReportPrefix,
      statementPrefix,
      input.bankName !== undefined ? cleanNullableText(input.bankName, 160) : current.bankName,
      input.bankRib !== undefined ? cleanNullableText(input.bankRib, 80) : current.bankRib,
      input.bankIban !== undefined ? cleanNullableText(input.bankIban, 80) : current.bankIban,
      input.bankSwift !== undefined ? cleanNullableText(input.bankSwift, 40) : current.bankSwift,
      input.defaultPaymentTerms !== undefined
        ? cleanNullableText(input.defaultPaymentTerms, 1000)
        : current.defaultPaymentTerms,
      input.defaultPdfFooter !== undefined
        ? cleanNullableText(input.defaultPdfFooter, 1000)
        : current.defaultPdfFooter,
      (input.showBankDetailsOnInvoice ?? current.showBankDetailsOnInvoice) ? 1 : 0,
      (input.showHeaderOnPdf ?? current.showHeaderOnPdf) ? 1 : 0,
      currencyDisplay,
      initialCashBalanceCents,
      (input.allowOverpaymentWithConfirmation ?? current.allowOverpaymentWithConfirmation)
        ? 1
        : 0
    );

    if (
      input.initialCashBalance !== undefined &&
      initialCashBalanceCents !== current.initialCashBalanceCents
    ) {
      recordAuditLog({
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'CASH_INITIAL_BALANCE_UPDATE',
        targetType: 'FINANCIAL_SETTINGS',
        targetId: 1,
        details: {
          previousCents: current.initialCashBalanceCents,
          newCents: initialCashBalanceCents,
        },
        ipAddress: input.ipAddress,
      });
    }

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'FIN_SETTINGS_UPDATE',
      targetType: 'FINANCIAL_SETTINGS',
      targetId: 1,
      details: {
        invoicePrefix,
        receiptPrefix,
        currencyDisplay,
      },
      ipAddress: input.ipAddress,
    });
  })();

  return getFinancialSettings();
}

export function listExpenseCategories(): ExpenseCategoryDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
        ec.id,
        ec.name,
        ec.is_default,
        ec.created_at,
        COUNT(e.id) AS usage_count
       FROM expense_categories ec
       LEFT JOIN expenses e ON e.category_id = ec.id
       GROUP BY ec.id
       ORDER BY ec.is_default DESC, ec.name ASC`
    )
    .all() as Array<{
    id: number;
    name: string;
    is_default: number;
    created_at: string;
    usage_count: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    isDefault: r.is_default === 1,
    usageCount: Number(r.usage_count || 0),
    createdAt: r.created_at,
  }));
}

export function createExpenseCategory(input: {
  name: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ExpenseCategoryDto {
  const db = getDb();
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) {
    throw new FinanceServiceError(
      'Le nom de la catégorie doit contenir entre 2 et 80 caractères.',
      400
    );
  }

  const existing = db
    .prepare('SELECT id FROM expense_categories WHERE LOWER(name) = LOWER(?)')
    .get(name) as { id: number } | undefined;
  if (existing) {
    throw new FinanceServiceError('Cette catégorie de dépense existe déjà.', 409);
  }

  const info = db
    .prepare('INSERT INTO expense_categories (name, is_default) VALUES (?, 0)')
    .run(name);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    action: 'EXPENSE_CATEGORY_CREATE',
    targetType: 'EXPENSE_CATEGORY',
    targetId: Number(info.lastInsertRowid),
    details: { name },
    ipAddress: input.ipAddress,
  });

  return listExpenseCategories().find(
    (c) => c.id === Number(info.lastInsertRowid)
  )!;
}

export function renameExpenseCategory(input: {
  id: number;
  name: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ExpenseCategoryDto {
  const db = getDb();
  const current = db
    .prepare('SELECT id, name FROM expense_categories WHERE id = ?')
    .get(input.id) as { id: number; name: string } | undefined;
  if (!current) {
    throw new FinanceServiceError('Catégorie de dépense introuvable.', 404);
  }

  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) {
    throw new FinanceServiceError(
      'Le nom de la catégorie doit contenir entre 2 et 80 caractères.',
      400
    );
  }

  const duplicate = db
    .prepare('SELECT id FROM expense_categories WHERE LOWER(name) = LOWER(?) AND id != ?')
    .get(name, input.id) as { id: number } | undefined;
  if (duplicate) {
    throw new FinanceServiceError(
      'Une autre catégorie porte déjà ce nom.',
      409
    );
  }

  db.transaction(() => {
    db.prepare('UPDATE expense_categories SET name = ? WHERE id = ?').run(
      name,
      input.id
    );
    db.prepare('UPDATE expenses SET category_name = ? WHERE category_id = ?').run(
      name,
      input.id
    );

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'EXPENSE_CATEGORY_UPDATE',
      targetType: 'EXPENSE_CATEGORY',
      targetId: input.id,
      details: { previousName: current.name, newName: name },
      ipAddress: input.ipAddress,
    });
  })();

  return listExpenseCategories().find((c) => c.id === input.id)!;
}

export function deleteExpenseCategory(input: {
  id: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const current = db
    .prepare('SELECT id, name FROM expense_categories WHERE id = ?')
    .get(input.id) as { id: number; name: string } | undefined;
  if (!current) {
    throw new FinanceServiceError('Catégorie de dépense introuvable.', 404);
  }

  const usage = db
    .prepare('SELECT COUNT(*) AS cnt FROM expenses WHERE category_id = ?')
    .get(input.id) as { cnt: number };
  if (usage.cnt > 0) {
    throw new FinanceServiceError(
      'Impossible de supprimer une catégorie utilisée par des dépenses enregistrées.',
      409
    );
  }

  db.prepare('DELETE FROM expense_categories WHERE id = ?').run(input.id);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    action: 'EXPENSE_CATEGORY_DELETE',
    targetType: 'EXPENSE_CATEGORY',
    targetId: input.id,
    details: { name: current.name },
    ipAddress: input.ipAddress,
  });
}
