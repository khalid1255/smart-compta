export const LEGAL_DOCUMENT_CATEGORIES = [
  'Statuts et modifications',
  'Registre de commerce (RC)',
  'ICE – Taxe professionnelle',
  'PV et AGE',
  'Contrats et baux',
  "Pièces d'identité des associés",
  'Autres documents juridiques',
] as const;

export type LegalDocumentCategory = (typeof LEGAL_DOCUMENT_CATEGORIES)[number];

export interface GoogleDriveStatusDto {
  oauthConfigured: boolean;
  encryptionConfigured: boolean;
  missingEnvVars: string[];
  expectedRedirectUri: string | null;
  connected: boolean;
  status: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  googleEmail: string | null;
  googleDisplayName: string | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
  categories?: readonly LegalDocumentCategory[];
}

export interface LegalDocumentDto {
  id: number;
  companyId: number | null;
  companyName: string | null;
  companyIf: string | null;
  driveFileId: string;
  driveParentId: string | null;
  driveSubfolderName: string | null;
  driveName: string;
  title: string;
  legalCategory: LegalDocumentCategory;
  mimeType: string;
  fileSize: number | null;
  driveModifiedTime: string | null;
  driveWebViewLink: string | null;
  matchStatus: 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED' | 'MANUAL';
  matchConfidence: string;
  matchedCompanyRaw: string | null;
  candidateCompanyIds: number[];
  visibleToClient: boolean;
  adminNotes: string | null;
  isDeletedOnDrive: boolean;
  isArchived: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyLegalAliasDto {
  id: number;
  companyId: number;
  aliasText: string;
  createdAt: string;
}

export interface CompanyLegalDossierResponse {
  company: {
    id: number;
    companyName: string;
    ifNumber: string;
    rcNumber: string | null;
    iceNumber: string | null;
  };
  categories: readonly LegalDocumentCategory[];
  documents: LegalDocumentDto[];
  groupedByCategory: Record<LegalDocumentCategory, LegalDocumentDto[]>;
  aliases: CompanyLegalAliasDto[];
  stats: {
    total: number;
    byCategory: Record<LegalDocumentCategory, number>;
  };
}

export interface LegalSyncRunDto {
  id: number;
  triggeredByLabel: string;
  rootFolderId: string;
  filesScanned: number;
  matchedCount: number;
  ambiguousCount: number;
  unmatchedCount: number;
  missingCount: number;
  status: string;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AdminLegalDocumentsOverviewResponse {
  items: LegalDocumentDto[];
  counts: {
    total: number;
    matched: number;
    ambiguous: number;
    unmatched: number;
  };
  recentRuns: LegalSyncRunDto[];
  categories: readonly LegalDocumentCategory[];
}

export interface ClientLegalDocumentDto {
  id: number;
  companyId: number;
  title: string;
  filename: string;
  legalCategory: LegalDocumentCategory;
  mimeType: string;
  fileSize: number | null;
  modifiedAt: string | null;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClientLegalDossierResponse {
  categories: readonly LegalDocumentCategory[];
  documents: ClientLegalDocumentDto[];
  groupedByCategory: Record<LegalDocumentCategory, ClientLegalDocumentDto[]>;
  stats: {
    total: number;
    byCategory: Record<LegalDocumentCategory, number>;
  };
}
