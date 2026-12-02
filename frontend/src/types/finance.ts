export interface FinancialCompanyOption {
  id: number;
  companyName: string;
  ifNumber: string;
  legalForm: string;
  status: string;
  isArchived?: boolean;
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

export interface ClientFeeDto {
  id: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  label: string;
  description: string | null;
  billingFrequency: 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'PONCTUEL' | 'CUSTOM';
  amountHt: number;
  tvaRate: number;
  isTvaExempt: boolean;
  amountTtc: number;
  startDate: string;
  endDate: string | null;
  internalNotes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClientFeeHistoryDto {
  id: number;
  feeId: number;
  action: string;
  snapshot: Record<string, unknown>;
  changedByLabel: string;
  createdAt: string;
}

export interface InvoiceItemDto {
  id?: number;
  feeId?: number | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  unitPrice: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHt?: number;
  lineTtc?: number;
}

export type InvoicePaymentStatus =
  | 'Non payée'
  | 'Partiellement payée'
  | 'Payée';

export interface InvoiceDto {
  id: number;
  reference: string;
  quotationId?: number | null;
  quotationReference?: string | null;
  companyId: number;
  companyName: string;
  companyIf: string;
  status:
    | 'Brouillon'
    | 'Émise'
    | 'Envoyée'
    | 'Partiellement payée'
    | 'Payée'
    | 'En retard'
    | 'Annulée';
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
  internalNotes?: string | null;
  cancellationReason: string | null;
  items?: InvoiceItemDto[];
  payments?: Array<{
    id: number;
    receiptReference: string;
    amount: number;
    paymentDate: string;
    paymentMethod: string;
    paymentReference: string | null;
    observation?: string | null;
    isVoided?: boolean;
    correctedAt?: string | null;
    lastCorrectionReason?: string | null;
  }>;
  history?: Array<{
    id: number;
    action: string;
    summary: string;
    actorLabel: string;
    createdAt: string;
  }>;
}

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
  paymentDate: string;
  paymentMethod:
    | 'Espèces'
    | 'Virement bancaire'
    | 'Chèque'
    | 'Versement'
    | 'Autre';
  paymentReference: string | null;
  observation: string | null;
  isVoided: boolean;
  voidReason: string | null;
  voidedAt: string | null;
  correctedAt: string | null;
  lastCorrectionReason: string | null;
  updatedAt: string | null;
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
  payments: Array<{
    id: number;
    receiptReference: string;
    invoiceId: number;
    invoiceReference: string;
    invoiceStatus: string;
    invoicePaymentStatus: InvoicePaymentStatus;
    amount: number;
    paymentDate: string;
    paymentMethod: string;
    paymentReference: string | null;
    createdAt: string;
  }>;
}

export interface ExpenseDto {
  id: number;
  categoryId: number;
  categoryName: string;
  description: string;
  supplier: string | null;
  reference: string | null;
  amount: number;
  expenseDate: string;
  paymentStatus: 'PAYÉE' | 'NON PAYÉE';
  paymentDate: string | null;
  paymentMethod: string | null;
  attachmentOriginalFilename: string | null;
  attachmentMimeType: string | null;
  attachmentSize: number | null;
  hasAttachment: boolean;
  notes: string | null;
}

export interface FinancialDashboardDto {
  period: {
    preset: string;
    dateFrom: string | null;
    dateTo: string | null;
  };
  kpis: {
    collectedRevenue: number;
    invoicedTotal: number;
    paymentsReceivedTotal: number;
    clientReceivables: number;
    totalExpenses: number;
    paidExpenses: number;
    unpaidExpenses: number;
    simplifiedResult: number;
    unpaidInvoicesCount: number;
    partiallyPaidInvoicesCount: number;
    overdueClientsCount: number;
    overdueInvoicesCount: number;
    theoreticalCashBalance: number;
  };
  charts: {
    monthlySeries: Array<{
      month: string;
      label: string;
      collectedRevenue: number;
      invoicedTotal: number;
      expensesTotal: number;
    }>;
    expensesByCategory: Array<{
      categoryName: string;
      amount: number;
      sharePercent: number;
    }>;
    paymentsByClient: Array<{
      companyId: number;
      companyName: string;
      amount: number;
    }>;
  };
}

export interface ReminderOverviewDto {
  candidates: Array<{
    invoiceId: number;
    invoiceReference: string;
    companyId: number;
    companyName: string;
    companyIf: string;
    companyEmail: string | null;
    companyPhone: string | null;
    status: string;
    issueDate: string;
    dueDate: string | null;
    totalTtc: number;
    amountPaid: number;
    remainingBalance: number;
    urgency: 'OVERDUE' | 'DUE_SOON' | 'PARTIAL' | 'OPEN';
    daysOverdue: number;
    suggestedType: 'UPCOMING' | 'OVERDUE' | 'PARTIAL' | 'MANUAL';
    lastReminderAt: string | null;
    remindersCount: number;
  }>;
  companyBalances: Array<{
    companyId: number;
    companyName: string;
    companyIf: string;
    openInvoicesCount: number;
    overdueInvoicesCount: number;
    totalInvoicedTtc: number;
    totalPaid: number;
    remainingBalance: number;
  }>;
  history: Array<{
    id: number;
    invoiceId: number;
    invoiceReference: string;
    companyId: number;
    companyName: string;
    reminderType: string;
    channel: string;
    preparedText: string;
    status: 'PREPARED' | 'COMPLETED' | 'CANCELLED';
    completedAt: string | null;
    createdAt: string;
  }>;
  externalDeliveryConfigured: boolean;
  externalDeliveryNote: string;
}

export interface TreasuryOverviewDto {
  initialBalance: number;
  totalInflows: number;
  totalOutflows: number;
  theoreticalBalance: number;
  periodInflows: number;
  periodOutflows: number;
  periodNetChange: number;
  movements: Array<{
    id: number;
    movementType: 'INFLOW' | 'OUTFLOW' | 'CORRECTION';
    direction: 'IN' | 'OUT';
    sourceType: 'PAYMENT' | 'EXPENSE' | 'MANUAL_ADJUSTMENT';
    sourceId: number | null;
    companyId: number | null;
    companyName: string | null;
    amount: number;
    signedAmount: number;
    movementDate: string;
    paymentMethod: string | null;
    reference: string | null;
    label: string;
    notes: string | null;
    createdAt: string;
  }>;
}
