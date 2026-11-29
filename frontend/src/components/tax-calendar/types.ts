export interface CompanyOption {
  id: number;
  companyName: string;
  ifNumber: string;
}

export type DeadlineStatus =
  | 'À venir'
  | 'À traiter'
  | 'En cours'
  | 'Déclarée'
  | 'Payée'
  | 'En retard'
  | 'Annulée';

export interface TargetCompanyRef {
  id: number;
  companyName: string;
  ifNumber: string;
}

export interface TaxDeadlineItem {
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
  status: DeadlineStatus;
  sourceType: 'OFFICIAL' | 'CUSTOM';
  createdAt: string;
  updatedAt: string;
}

export interface TaxCalendarTemplate {
  id: number;
  title: string;
  taxCategory: string;
  description: string | null;
  frequency: 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'CUSTOM';
  customIntervalDays: number | null;
  dueDay: number;
  startDate: string;
  endDate: string | null;
  scopeType: 'GLOBAL' | 'MULTI_COMPANY' | 'SINGLE_COMPANY';
  companyId: number | null;
  companyName: string | null;
  targetCompanyIds: number[];
  responsiblePerson: string | null;
  defaultStatus: 'À venir' | 'À traiter';
  isActive: boolean;
  generatedCount: number;
  createdAt: string;
  updatedAt: string;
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

export interface TaxReminderSetting {
  id: number;
  ruleKey: string;
  label: string;
  enabled: boolean;
  offsetDays: number;
  categories: string[];
  companyIds: number[];
  channelInternal: boolean;
  channelEmailPrepared: boolean;
  channelWhatsappPrepared: boolean;
  updatedAt: string;
}

export interface TaxReminderLog {
  id: number;
  deadlineId: number;
  deadlineTitle: string | null;
  deadlineCategory: string | null;
  deadlineStatus: string | null;
  companyName: string | null;
  ruleKey: string;
  triggerDate: string;
  dueDateSnapshot: string;
  channel: string;
  dispatchStatus: 'DELIVERED' | 'SKIPPED_NOT_CONFIGURED' | 'FAILED';
  isTreated: boolean;
  treatedAt: string | null;
  message: string;
  createdAt: string;
}

export interface AdminNotification {
  id: number;
  recipientRole: 'ADMIN' | 'CLIENT';
  companyId: number | null;
  companyName: string | null;
  deadlineId: number | null;
  deadlineTitle: string | null;
  deadlineDueDate: string | null;
  deadlineStatus: string | null;
  reminderLogId: number | null;
  taxCategory: string | null;
  severity: 'INFO' | 'WARNING' | 'URGENT';
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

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

export const DEADLINE_STATUSES: DeadlineStatus[] = [
  'À venir',
  'À traiter',
  'En cours',
  'Déclarée',
  'Payée',
  'En retard',
  'Annulée',
];

export const FREQUENCY_LABELS: Record<
  TaxCalendarTemplate['frequency'],
  string
> = {
  MONTHLY: 'Mensuelle',
  QUARTERLY: 'Trimestrielle',
  ANNUAL: 'Annuelle',
  CUSTOM: 'Personnalisée',
};
