export type DocumentLifecycleStatus =
  | 'Envoyé'
  | 'Reçu'
  | 'En cours de traitement'
  | 'Validé'
  | 'Refusé'
  | 'Document à corriger';

export type DocumentRequestStatus =
  | 'En attente'
  | 'Document transmis'
  | 'En vérification'
  | 'Accepté'
  | 'Refusé'
  | 'En retard'
  | 'Annulé';

export type DocumentFolderType =
  | 'COMPANY_ROOT'
  | 'YEAR'
  | 'MONTH'
  | 'CATEGORY'
  | 'CUSTOM';

export interface GedCategoryDto {
  id: number;
  parentId: number | null;
  name: string;
  description: string | null;
  sortOrder: number;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentFolderDto {
  id: number;
  companyId: number;
  parentId: number | null;
  name: string;
  folderType: DocumentFolderType;
  year: number | null;
  month: number | null;
  categoryName: string | null;
  isSystem: boolean;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentItemDto {
  id: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  title: string;
  category: string;
  description: string | null;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  uploadedByAdminId: number | null;
  folderId: number | null;
  folderPath: string | null;
  year: number | null;
  month: number | null;
  accountingPeriod: string | null;
  taxDeadlineId: number | null;
  taxDeadlineTitle: string | null;
  invoiceId: number | null;
  invoiceReference: string | null;
  sourceOrigin: 'ADMIN' | 'CLIENT';
  documentStatus: DocumentLifecycleStatus;
  clientComment: string | null;
  internalNotes?: string | null;
  tags: string[];
  isArchived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentActivityLogDto {
  id: number;
  documentId: number;
  companyId: number;
  action: string;
  summary: string;
  details: Record<string, unknown> | null;
  actorRole: string;
  actorLabel: string;
  createdAt: string;
}

export interface DocumentSubmissionHistoryDto {
  id: number;
  submissionId: number;
  previousStatus: string | null;
  newStatus: string;
  comment: string | null;
  actorRole: string;
  actorLabel: string;
  createdAt: string;
}

export interface DocumentSubmissionDto {
  id: number;
  documentId: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  requestId: number | null;
  requestTitle: string | null;
  submissionBatchKey: string | null;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  folderPath: string | null;
  category: string;
  periodLabel: string | null;
  clientDescription: string | null;
  status: DocumentLifecycleStatus;
  adminComment: string | null;
  internalNotes?: string | null;
  reviewedByAdminId: number | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  history: DocumentSubmissionHistoryDto[];
}

export interface DocumentRequestDto {
  id: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  companyEmail: string | null;
  companyPhone: string | null;
  title: string;
  description: string | null;
  category: string;
  periodLabel: string | null;
  dueDate: string | null;
  adminComment: string | null;
  internalNotes?: string | null;
  status: DocumentRequestStatus;
  satisfiedAt: string | null;
  cancelledAt: string | null;
  submissionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ManualReminderPayloadDto {
  emailSubject: string;
  emailBody: string;
  whatsappText: string;
  externalDeliveryConfigured: false;
}

export interface CompanyGedSummaryDto {
  companyId: number;
  companyName: string;
  ifNumber: string;
  totalDocuments: number;
  clientSubmittedCount: number;
  pendingVerificationCount: number;
  validatedCount: number;
  toCorrectCount: number;
  pendingRequestsCount: number;
  overdueRequestsCount: number;
  lastTransmissionAt: string | null;
  byCategory: Array<{ category: string; count: number }>;
  byYear: Array<{ year: number; count: number }>;
}

export interface DocumentTrackingDashboardDto {
  kpis: {
    totalDocuments: number;
    receivedTodayCount: number;
    pendingVerificationCount: number;
    validatedCount: number;
    refusedCount: number;
    toCorrectCount: number;
    pendingRequestsCount: number;
    overdueRequestsCount: number;
    archivedCount: number;
  };
  recentDocuments: DocumentItemDto[];
  recentSubmissions: DocumentSubmissionDto[];
  companySummaries: CompanyGedSummaryDto[];
}

export interface ClientNotificationDto {
  id: number;
  recipientRole: 'ADMIN' | 'CLIENT';
  companyId: number | null;
  documentId: number | null;
  submissionId: number | null;
  requestId: number | null;
  notificationType: string;
  severity: 'INFO' | 'WARNING' | 'URGENT';
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface CompanyOption {
  id: number;
  companyName: string;
  ifNumber: string;
}
