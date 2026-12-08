import { getAsyncDb, getDb } from '../database/connection.ts';
import { sqlDateOnlyExpr, sqlLowerLike } from '../database/sqlHelpers.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import {
  listCompanies,
  listCompaniesAsync,
  type AdminCompanyRecord,
} from './clients.service.ts';
import {
  listExpenses,
  listExpensesAsync,
  type ExpenseDto,
} from './expenses.service.ts';
import {
  listAdminInvoices,
  listAdminInvoicesAsync,
  syncOverdueInvoices,
  syncOverdueInvoicesAsync,
  type InvoiceDto,
} from './invoices.service.ts';
import {
  listAdminPayments,
  listAdminPaymentsAsync,
  type PaymentDto,
} from './payments.service.ts';
import {
  listAdminQuotations,
  listAdminQuotationsAsync,
  type QuotationDto,
} from './quotations.service.ts';
import {
  getTreasuryOverview,
  getTreasuryOverviewAsync,
  type TreasuryOverviewDto,
} from './treasury.service.ts';

export type CsvExportResource =
  | 'clients'
  | 'quotations'
  | 'invoices'
  | 'payments'
  | 'expenses'
  | 'cash-movements'
  | 'audit-logs';

const FORMULA_LEADING_RAW = /^[=+\-@\t\r]/;
const FORMULA_LEADING_TRIMMED = /^[\x00-\x20]*[=+\-@]/;

/**
 * Neutralize spreadsheet formula injection and apply RFC 4180 CSV escaping.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  let text: string;
  if (typeof value === 'boolean') {
    text = value ? 'Oui' : 'Non';
  } else if (typeof value === 'number') {
    text = Number.isFinite(value) ? String(value) : '';
  } else {
    text = String(value);
  }

  if (
    FORMULA_LEADING_RAW.test(text) ||
    FORMULA_LEADING_TRIMMED.test(text)
  ) {
    text = `'${text}`;
  }

  const needsQuotes =
    text.includes(',') ||
    text.includes('"') ||
    text.includes('\n') ||
    text.includes('\r') ||
    text.includes(';') ||
    text.startsWith(' ') ||
    text.endsWith(' ');

  if (!needsQuotes) {
    return text;
  }

  return `"${text.replace(/"/g, '""')}"`;
}

export function buildCsvDocument(
  headers: string[],
  rows: Array<Array<unknown>>
): string {
  const lines: string[] = [
    headers.map((h) => sanitizeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(',')),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

function formatMadCsv(amount: number): string {
  return Number.isFinite(amount) ? amount.toFixed(2) : '0.00';
}

function recordExportAudit(params: {
  resource: CsvExportResource;
  rowCount: number;
  filters?: Record<string, unknown>;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CSV_EXPORT',
    targetType: params.resource,
    details: {
      resource: params.resource,
      rowCount: params.rowCount,
      filters: params.filters || {},
    },
    ipAddress: params.ipAddress,
  });
}

async function recordExportAuditAsync(params: {
  resource: CsvExportResource;
  rowCount: number;
  filters?: Record<string, unknown>;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CSV_EXPORT',
    targetType: params.resource,
    details: {
      resource: params.resource,
      rowCount: params.rowCount,
      filters: params.filters || {},
    },
    ipAddress: params.ipAddress,
  });
}

function fetchAllCompaniesForExport(filters: {
  status?: 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  legalForm?: string;
  search?: string;
}): AdminCompanyRecord[] {
  const allItems: AdminCompanyRecord[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const res = listCompanies({
      status: filters.status,
      legalForm: filters.legalForm,
      search: filters.search,
      page,
      pageSize: 50,
    });
    allItems.push(...res.items);
    totalPages = res.totalPages;
    page++;
  } while (page <= totalPages && page <= 200);
  return allItems;
}

async function fetchAllCompaniesForExportAsync(filters: {
  status?: 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  legalForm?: string;
  search?: string;
}): Promise<AdminCompanyRecord[]> {
  const allItems: AdminCompanyRecord[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const res = await listCompaniesAsync({
      status: filters.status,
      legalForm: filters.legalForm,
      search: filters.search,
      page,
      pageSize: 50,
    });
    allItems.push(...res.items);
    totalPages = res.totalPages;
    page++;
  } while (page <= totalPages && page <= 200);
  return allItems;
}

function fetchAllQuotationsForExport(filters: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
}): QuotationDto[] {
  const allItems: QuotationDto[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const res = listAdminQuotations({
      companyId: filters.companyId,
      status: filters.status,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      search: filters.search,
      page,
      pageSize: 50,
    });
    allItems.push(...res.items);
    totalPages = res.totalPages;
    page++;
  } while (page <= totalPages && page <= 200);
  return allItems;
}

async function fetchAllQuotationsForExportAsync(filters: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
}): Promise<QuotationDto[]> {
  const allItems: QuotationDto[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const res = await listAdminQuotationsAsync({
      companyId: filters.companyId,
      status: filters.status,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      search: filters.search,
      page,
      pageSize: 50,
    });
    allItems.push(...res.items);
    totalPages = res.totalPages;
    page++;
  } while (page <= totalPages && page <= 200);
  return allItems;
}

function buildClientsCsvPayload(items: AdminCompanyRecord[]): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'ID',
    'Raison sociale',
    'Forme juridique',
    'IF',
    'ICE',
    'RC',
    'CNSS',
    'Ville',
    'Adresse',
    'Téléphone',
    'Email',
    'Activité principale',
    'Régime fiscal',
    'Statut',
    'Archivé',
    "Code d'accès configuré",
    'Dernière connexion',
    'Créé le',
  ];

  const rows = items.map((c) => [
    c.id,
    c.companyName,
    c.legalForm,
    c.ifNumber,
    c.iceNumber || '',
    c.rcNumber || '',
    c.cnssNumber || '',
    c.city || '',
    c.address || '',
    c.phone || '',
    c.email || '',
    c.mainActivity || '',
    c.taxRegime || '',
    c.status === 'ACTIVE' ? 'Actif' : 'Suspendu',
    c.isArchived ? 'Oui' : 'Non',
    c.hasAccessCode ? 'Oui' : 'Non',
    c.lastLoginAt || '',
    c.createdAt,
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportClientsCsv(params: {
  status?: 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  legalForm?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  const items = fetchAllCompaniesForExport({
    status: params.status,
    legalForm: params.legalForm,
    search: params.search,
  });
  const payload = buildClientsCsvPayload(items);
  recordExportAudit({
    resource: 'clients',
    rowCount: payload.rowCount,
    filters: {
      status: params.status || 'ALL',
      legalForm: params.legalForm || 'ALL',
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportClientsCsvAsync(params: {
  status?: 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  legalForm?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  const items = await fetchAllCompaniesForExportAsync({
    status: params.status,
    legalForm: params.legalForm,
    search: params.search,
  });
  const payload = buildClientsCsvPayload(items);
  await recordExportAuditAsync({
    resource: 'clients',
    rowCount: payload.rowCount,
    filters: {
      status: params.status || 'ALL',
      legalForm: params.legalForm || 'ALL',
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

function buildQuotationsCsvPayload(items: QuotationDto[]): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'Référence',
    'Entreprise',
    'IF',
    'Statut',
    "Date d'émission",
    "Valide jusqu'au",
    'Sous-total HT (MAD)',
    'Remise globale (%)',
    'Remise (MAD)',
    'Base taxable (MAD)',
    'Frais additionnels (MAD)',
    'TVA (MAD)',
    'Total TTC (MAD)',
    'Facture liée',
    'Décision client',
    'Date décision',
    'Notes',
  ];

  const rows = items.map((q) => [
    q.reference,
    q.companyName,
    q.companyIf,
    q.status,
    q.issueDate,
    q.validUntil || '',
    formatMadCsv(q.subtotalHt),
    q.discountPercent,
    formatMadCsv(q.discountAmount),
    formatMadCsv(q.taxableBase),
    formatMadCsv(q.additionalFees),
    formatMadCsv(q.tvaAmount),
    formatMadCsv(q.totalTtc),
    q.linkedInvoice?.reference || '',
    q.decisionStatus || '',
    q.decisionAt || '',
    q.notes || '',
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportQuotationsCsv(params: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  const items = fetchAllQuotationsForExport({
    companyId: params.companyId,
    status: params.status,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    search: params.search,
  });
  const payload = buildQuotationsCsvPayload(items);
  recordExportAudit({
    resource: 'quotations',
    rowCount: payload.rowCount,
    filters: {
      companyId: params.companyId,
      status: params.status || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportQuotationsCsvAsync(params: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  const items = await fetchAllQuotationsForExportAsync({
    companyId: params.companyId,
    status: params.status,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    search: params.search,
  });
  const payload = buildQuotationsCsvPayload(items);
  await recordExportAuditAsync({
    resource: 'quotations',
    rowCount: payload.rowCount,
    filters: {
      companyId: params.companyId,
      status: params.status || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

function buildInvoicesCsvPayload(items: InvoiceDto[]): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'Référence',
    'Entreprise',
    'IF',
    'Devis source',
    'Statut',
    "Date d'émission",
    "Date d'échéance",
    'Sous-total HT (MAD)',
    'Remise (MAD)',
    'Base taxable (MAD)',
    'Frais additionnels (MAD)',
    'TVA (MAD)',
    'Total TTC (MAD)',
    'Montant payé (MAD)',
    'Reste à payer (MAD)',
    'Modalités de paiement',
    'Observations',
  ];

  const rows = items.map((inv) => [
    inv.reference,
    inv.companyName,
    inv.companyIf,
    inv.quotationReference || '',
    inv.status,
    inv.issueDate,
    inv.dueDate || '',
    formatMadCsv(inv.subtotalHt),
    formatMadCsv(inv.discountAmount),
    formatMadCsv(inv.taxableBase),
    formatMadCsv(inv.additionalFees),
    formatMadCsv(inv.tvaAmount),
    formatMadCsv(inv.totalTtc),
    formatMadCsv(inv.amountPaid),
    formatMadCsv(inv.remainingBalance),
    inv.paymentTerms || '',
    inv.observations || '',
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportInvoicesCsv(params: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  syncOverdueInvoices();
  const items = listAdminInvoices({
    companyId: params.companyId,
    status: params.status,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    search: params.search,
  });
  const payload = buildInvoicesCsvPayload(items);
  recordExportAudit({
    resource: 'invoices',
    rowCount: payload.rowCount,
    filters: {
      companyId: params.companyId,
      status: params.status || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportInvoicesCsvAsync(params: {
  companyId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  await syncOverdueInvoicesAsync();
  const items = await listAdminInvoicesAsync({
    companyId: params.companyId,
    status: params.status,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    search: params.search,
  });
  const payload = buildInvoicesCsvPayload(items);
  await recordExportAuditAsync({
    resource: 'invoices',
    rowCount: payload.rowCount,
    filters: {
      companyId: params.companyId,
      status: params.status || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

function buildPaymentsCsvPayload(items: PaymentDto[]): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'Référence reçu',
    'Facture',
    'Statut facture',
    'Entreprise',
    'IF',
    'Date de paiement',
    'Montant (MAD)',
    'Mode de paiement',
    'Référence paiement',
    'Statut reçu',
    'Motif annulation',
    'Observation',
    'Créé le',
  ];

  const rows = items.map((p) => [
    p.receiptReference,
    p.invoiceReference,
    p.invoiceStatus,
    p.companyName,
    p.companyIf,
    p.paymentDate,
    formatMadCsv(p.amount),
    p.paymentMethod,
    p.paymentReference || '',
    p.isVoided ? 'Annulé' : 'Valide',
    p.voidReason || '',
    p.observation || '',
    p.createdAt,
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportPaymentsCsv(params: {
  companyId?: number;
  invoiceId?: number;
  paymentMethod?: string;
  dateFrom?: string;
  dateTo?: string;
  includeVoided?: boolean;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  const items = listAdminPayments({
    companyId: params.companyId,
    invoiceId: params.invoiceId,
    paymentMethod: params.paymentMethod,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    includeVoided: params.includeVoided,
    search: params.search,
  });
  const payload = buildPaymentsCsvPayload(items);
  recordExportAudit({
    resource: 'payments',
    rowCount: payload.rowCount,
    filters: {
      companyId: params.companyId,
      paymentMethod: params.paymentMethod || 'ALL',
      includeVoided: Boolean(params.includeVoided),
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportPaymentsCsvAsync(params: {
  companyId?: number;
  invoiceId?: number;
  paymentMethod?: string;
  dateFrom?: string;
  dateTo?: string;
  includeVoided?: boolean;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  const items = await listAdminPaymentsAsync({
    companyId: params.companyId,
    invoiceId: params.invoiceId,
    paymentMethod: params.paymentMethod,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    includeVoided: params.includeVoided,
    search: params.search,
  });
  const payload = buildPaymentsCsvPayload(items);
  await recordExportAuditAsync({
    resource: 'payments',
    rowCount: payload.rowCount,
    filters: {
      companyId: params.companyId,
      paymentMethod: params.paymentMethod || 'ALL',
      includeVoided: Boolean(params.includeVoided),
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

function buildExpensesCsvPayload(items: ExpenseDto[]): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'ID',
    'Catégorie',
    'Description',
    'Fournisseur',
    'Référence',
    'Montant (MAD)',
    'Date dépense',
    'Statut paiement',
    'Date paiement',
    'Mode de paiement',
    'Pièce justificative',
    'Notes',
  ];

  const rows = items.map((e) => [
    e.id,
    e.categoryName,
    e.description,
    e.supplier || '',
    e.reference || '',
    formatMadCsv(e.amount),
    e.expenseDate,
    e.paymentStatus,
    e.paymentDate || '',
    e.paymentMethod || '',
    e.attachmentOriginalFilename || '',
    e.notes || '',
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportExpensesCsv(params: {
  categoryId?: number;
  paymentStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  const items = listExpenses({
    categoryId: params.categoryId,
    paymentStatus: params.paymentStatus,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    search: params.search,
  });
  const payload = buildExpensesCsvPayload(items);
  recordExportAudit({
    resource: 'expenses',
    rowCount: payload.rowCount,
    filters: {
      categoryId: params.categoryId,
      paymentStatus: params.paymentStatus || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportExpensesCsvAsync(params: {
  categoryId?: number;
  paymentStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  const items = await listExpensesAsync({
    categoryId: params.categoryId,
    paymentStatus: params.paymentStatus,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    search: params.search,
  });
  const payload = buildExpensesCsvPayload(items);
  await recordExportAuditAsync({
    resource: 'expenses',
    rowCount: payload.rowCount,
    filters: {
      categoryId: params.categoryId,
      paymentStatus: params.paymentStatus || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

function buildCashMovementsCsvPayload(overview: TreasuryOverviewDto): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'ID',
    'Date mouvement',
    'Type',
    'Sens',
    'Origine',
    'Entreprise',
    'Libellé',
    'Mode de paiement',
    'Référence',
    'Montant (MAD)',
    'Notes',
  ];

  const typeLabel = (t: string): string => {
    if (t === 'INFLOW') return 'Encaissement';
    if (t === 'OUTFLOW') return 'Décaissement';
    return 'Correction manuelle';
  };

  const sourceLabel = (s: string): string => {
    if (s === 'PAYMENT') return 'Paiement client';
    if (s === 'EXPENSE') return 'Dépense cabinet';
    return 'Ajustement manuel';
  };

  const rows = overview.movements.map((m) => [
    m.id,
    m.movementDate,
    typeLabel(m.movementType),
    m.direction === 'IN' ? 'Entrée' : 'Sortie',
    sourceLabel(m.sourceType),
    m.companyName || '',
    m.label,
    m.paymentMethod || '',
    m.reference || '',
    formatMadCsv(m.amount),
    m.notes || '',
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportCashMovementsCsv(params: {
  dateFrom?: string;
  dateTo?: string;
  direction?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  const overview = getTreasuryOverview({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    direction: params.direction,
    search: params.search,
  });
  const payload = buildCashMovementsCsvPayload(overview);
  recordExportAudit({
    resource: 'cash-movements',
    rowCount: payload.rowCount,
    filters: {
      direction: params.direction || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportCashMovementsCsvAsync(params: {
  dateFrom?: string;
  dateTo?: string;
  direction?: string;
  search?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  const overview = await getTreasuryOverviewAsync({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    direction: params.direction,
    search: params.search,
  });
  const payload = buildCashMovementsCsvPayload(overview);
  await recordExportAuditAsync({
    resource: 'cash-movements',
    rowCount: payload.rowCount,
    filters: {
      direction: params.direction || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

type AuditExportRow = {
  id: number;
  created_at: string;
  actor_role: string;
  actor_id: number | null;
  actor_label: string;
  action: string;
  target_type: string | null;
  target_id: number | null;
  ip_address: string | null;
  details_json: string | null;
};

function buildAuditLogsCsvPayload(rowsDb: AuditExportRow[]): {
  csv: string;
  rowCount: number;
} {
  const headers = [
    'ID',
    'Horodatage (UTC)',
    'Rôle',
    'ID acteur',
    'Acteur',
    'Code action',
    'Type cible',
    'ID cible',
    'Adresse IP',
    'Détails JSON',
  ];

  const rows = rowsDb.map((r) => [
    Number(r.id),
    r.created_at,
    r.actor_role,
    r.actor_id !== null && r.actor_id !== undefined ? Number(r.actor_id) : '',
    r.actor_label,
    r.action,
    r.target_type || '',
    r.target_id !== null && r.target_id !== undefined ? Number(r.target_id) : '',
    r.ip_address || '',
    r.details_json || '',
  ]);

  return { csv: buildCsvDocument(headers, rows), rowCount: rows.length };
}

export function exportAuditLogsCsv(params: {
  role?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { csv: string; rowCount: number } {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (
    params.role &&
    ['ADMIN', 'CLIENT', 'SYSTEM'].includes(params.role.toUpperCase())
  ) {
    conditions.push('actor_role = ?');
    queryParams.push(params.role.toUpperCase());
  }
  if (params.dateFrom) {
    conditions.push('date(created_at) >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push('date(created_at) <= ?');
    queryParams.push(params.dateTo);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      `(${sqlLowerLike('actor_label')} OR ${sqlLowerLike('action')} OR ${sqlLowerLike("COALESCE(target_type, '')")} OR ${sqlLowerLike("COALESCE(ip_address, '')")})`
    );
    queryParams.push(q, q, q, q);
  }

  const whereSql =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(
    Math.max(1, Math.floor(params.limit || 5000)),
    10000
  );
  queryParams.push(safeLimit);

  const rowsDb = db
    .prepare(
      `SELECT id, created_at, actor_role, actor_id, actor_label, action,
              target_type, target_id, ip_address, details_json
       FROM audit_logs
       ${whereSql}
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(...queryParams) as AuditExportRow[];

  const payload = buildAuditLogsCsvPayload(rowsDb);
  recordExportAudit({
    resource: 'audit-logs',
    rowCount: payload.rowCount,
    filters: {
      role: params.role || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}

export async function exportAuditLogsCsvAsync(params: {
  role?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ csv: string; rowCount: number }> {
  const db = await getAsyncDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (
    params.role &&
    ['ADMIN', 'CLIENT', 'SYSTEM'].includes(params.role.toUpperCase())
  ) {
    conditions.push('actor_role = ?');
    queryParams.push(params.role.toUpperCase());
  }
  if (params.dateFrom) {
    conditions.push(
      `${sqlDateOnlyExpr(db.engine, 'created_at')} >= ${sqlDateOnlyExpr(db.engine, '?')}`
    );
    queryParams.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push(
      `${sqlDateOnlyExpr(db.engine, 'created_at')} <= ${sqlDateOnlyExpr(db.engine, '?')}`
    );
    queryParams.push(params.dateTo);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      `(${sqlLowerLike('actor_label')} OR ${sqlLowerLike('action')} OR ${sqlLowerLike("COALESCE(target_type, '')")} OR ${sqlLowerLike("COALESCE(ip_address, '')")})`
    );
    queryParams.push(q, q, q, q);
  }

  const whereSql =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(
    Math.max(1, Math.floor(params.limit || 5000)),
    10000
  );
  queryParams.push(safeLimit);

  const rowsDb = await db.queryAll<AuditExportRow>(
    `SELECT id, created_at, actor_role, actor_id, actor_label, action,
            target_type, target_id, ip_address, details_json
     FROM audit_logs
     ${whereSql}
     ORDER BY id DESC
     LIMIT ?`,
    queryParams
  );

  const payload = buildAuditLogsCsvPayload(rowsDb);
  await recordExportAuditAsync({
    resource: 'audit-logs',
    rowCount: payload.rowCount,
    filters: {
      role: params.role || 'ALL',
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
  return payload;
}
