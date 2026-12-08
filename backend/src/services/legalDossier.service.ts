import crypto from 'node:crypto';
import { getAppConfig } from '../config/env.ts';
import { getAsyncDb, getDb } from '../database/connection.ts';
import { LEGAL_DOCUMENT_CATEGORIES } from '../database/migrations/010_legal_dossier_google_drive.ts';
import { isUniqueConstraintError, sqlLowerLike } from '../database/sqlHelpers.ts';
import type { DbQueryable } from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import { validateAndInspectUpload } from './documents.service.ts';
import {
  getGoogleDriveStatus,
  getGoogleDriveStatusAsync,
  getValidDriveAccessToken,
  LegalDriveError,
} from './googleDriveAuth.service.ts';

export type LegalDocumentCategory = (typeof LEGAL_DOCUMENT_CATEGORIES)[number];

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  md5Checksum: string | null;
  modifiedTime: string | null;
  parents: string[];
  webViewLink: string | null;
}

export interface GoogleDriveApiTransport {
  getFolderMetadata(
    accessToken: string,
    folderId: string
  ): Promise<{ id: string; name: string; mimeType: string }>;
  listFolderChildren(
    accessToken: string,
    folderId: string
  ): Promise<DriveFileItem[]>;
  createFolder(
    accessToken: string,
    params: { name: string; parentId: string }
  ): Promise<{ id: string; name: string }>;
  uploadFile(
    accessToken: string,
    params: {
      name: string;
      mimeType: string;
      buffer: Buffer;
      parentId: string;
    }
  ): Promise<DriveFileItem>;
  downloadFile(
    accessToken: string,
    params: { fileId: string; mimeType: string }
  ): Promise<{ buffer: Buffer; mimeType: string; exportedPdf: boolean }>;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ID_REGEX = /^[a-zA-Z0-9_-]{4,128}$/;

function assertValidDriveId(id: string, label = 'Google Drive'): string {
  const trimmed = (id || '').trim();
  if (!DRIVE_ID_REGEX.test(trimmed)) {
    throw new LegalDriveError(`Identifiant ${label} invalide.`, 400);
  }
  return trimmed;
}

const defaultGoogleDriveApiTransport: GoogleDriveApiTransport = {
  async getFolderMetadata(accessToken, folderId) {
    const safeId = assertValidDriveId(folderId, 'du dossier Google Drive');
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(safeId)}`
    );
    url.searchParams.set('fields', 'id,name,mimeType,trashed');
    url.searchParams.set('supportsAllDrives', 'true');

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    if (!res.ok) {
      throw new LegalDriveError(
        res.status === 404
          ? 'Dossier Google Drive introuvable ou inaccessible avec ce compte.'
          : 'Impossible de vérifier le dossier partagé Google Drive.',
        res.status === 404 ? 404 : 502
      );
    }

    if (data.trashed === true) {
      throw new LegalDriveError(
        'Le dossier Google Drive sélectionné est dans la corbeille.',
        400
      );
    }
    if (data.mimeType !== FOLDER_MIME) {
      throw new LegalDriveError(
        "L'identifiant fourni ne correspond pas à un dossier Google Drive.",
        400
      );
    }

    return {
      id: String(data.id),
      name: String(data.name || 'Dossier juridique'),
      mimeType: String(data.mimeType),
    };
  },

  async listFolderChildren(accessToken, folderId) {
    const safeId = assertValidDriveId(folderId, 'du dossier Google Drive');
    const collected: DriveFileItem[] = [];
    let pageToken: string | undefined;

    do {
      const url = new URL('https://www.googleapis.com/drive/v3/files');
      url.searchParams.set(
        'q',
        `'${safeId}' in parents and trashed = false`
      );
      url.searchParams.set(
        'fields',
        'nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,parents,webViewLink)'
      );
      url.searchParams.set('pageSize', '1000');
      url.searchParams.set('supportsAllDrives', 'true');
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }

      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        nextPageToken?: string;
        files?: Array<Record<string, unknown>>;
        error?: { message?: string };
      };

      if (!res.ok) {
        throw new LegalDriveError(
          data.error?.message ||
            'Erreur lors de la lecture du dossier Google Drive.',
          res.status === 404 ? 404 : 502
        );
      }

      for (const f of data.files || []) {
        collected.push({
          id: String(f.id),
          name: String(f.name || 'Sans nom'),
          mimeType: String(f.mimeType || 'application/octet-stream'),
          size:
            f.size !== undefined && f.size !== null ? Number(f.size) : null,
          md5Checksum:
            typeof f.md5Checksum === 'string' ? f.md5Checksum : null,
          modifiedTime:
            typeof f.modifiedTime === 'string' ? f.modifiedTime : null,
          parents: Array.isArray(f.parents) ? f.parents.map(String) : [],
          webViewLink:
            typeof f.webViewLink === 'string' ? f.webViewLink : null,
        });
      }

      pageToken = data.nextPageToken;
    } while (pageToken);

    return collected;
  },

  async createFolder(accessToken, params) {
    const safeParent = assertValidDriveId(params.parentId, 'dossier parent');
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: params.name.trim(),
          mimeType: FOLDER_MIME,
          parents: [safeParent],
        }),
      }
    );

    const data = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!res.ok || typeof data.id !== 'string') {
      throw new LegalDriveError(
        'Impossible de créer le sous-dossier entreprise dans Google Drive.',
        502
      );
    }

    return {
      id: data.id,
      name: String(data.name || params.name),
    };
  },

  async uploadFile(accessToken, params) {
    const safeParent = assertValidDriveId(params.parentId, 'dossier cible');
    const boundary = `smartcompta_${crypto.randomBytes(12).toString('hex')}`;
    const metadataJson = JSON.stringify({
      name: params.name,
      parents: [safeParent],
    });

    const preamble = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n` +
        `--${boundary}\r\nContent-Type: ${params.mimeType}\r\n\r\n`,
      'utf8'
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const multipartBody = Buffer.concat([preamble, params.buffer, epilogue]);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,md5Checksum,modifiedTime,parents,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: new Uint8Array(multipartBody),
      }
    );

    const f = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof f.id !== 'string') {
      throw new LegalDriveError(
        "Échec du téléversement du document juridique vers Google Drive.",
        502
      );
    }

    return {
      id: f.id,
      name: String(f.name || params.name),
      mimeType: String(f.mimeType || params.mimeType),
      size:
        f.size !== undefined && f.size !== null
          ? Number(f.size)
          : params.buffer.length,
      md5Checksum: typeof f.md5Checksum === 'string' ? f.md5Checksum : null,
      modifiedTime: typeof f.modifiedTime === 'string' ? f.modifiedTime : null,
      parents: Array.isArray(f.parents) ? f.parents.map(String) : [safeParent],
      webViewLink: typeof f.webViewLink === 'string' ? f.webViewLink : null,
    };
  },

  async downloadFile(accessToken, params) {
    const safeId = assertValidDriveId(params.fileId, 'du fichier Google Drive');
    const isGoogleWorkspaceDoc = params.mimeType.startsWith(
      'application/vnd.google-apps.'
    );

    const url = isGoogleWorkspaceDoc
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(safeId)}/export?mimeType=application/pdf&supportsAllDrives=true`
      : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(safeId)}?alt=media&supportsAllDrives=true`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      throw new LegalDriveError(
        res.status === 404
          ? 'Ce fichier est introuvable sur Google Drive.'
          : 'Impossible de télécharger ce fichier depuis Google Drive.',
        res.status === 404 ? 404 : 502
      );
    }

    const arrayBuf = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      mimeType: isGoogleWorkspaceDoc ? 'application/pdf' : params.mimeType,
      exportedPdf: isGoogleWorkspaceDoc,
    };
  },
};

let activeDriveTransport: GoogleDriveApiTransport = defaultGoogleDriveApiTransport;

export function setGoogleDriveApiTransportForTests(
  transport: GoogleDriveApiTransport | null
): void {
  activeDriveTransport = transport || defaultGoogleDriveApiTransport;
}

// ================= NORMALIZATION & MATCHING =================

const LEGAL_FORM_TOKENS = new Set([
  'sarl',
  'sarlau',
  'au',
  'sas',
  'sasu',
  'sa',
  'snc',
  'scs',
  'sca',
  'gie',
  'ste',
  'societe',
  'ets',
  'entreprise',
  'auto',
  'entrepreneur',
]);

export function normalizeMatchString(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLegalForms(normalized: string): string {
  const tokens = normalized.split(' ').filter(Boolean);
  const filtered = tokens.filter((t) => !LEGAL_FORM_TOKENS.has(t));
  const candidate = filtered.join(' ').trim();
  return candidate.length >= 4 ? candidate : normalized;
}

function containsTokenPhrase(haystackNorm: string, phraseNorm: string): boolean {
  if (!haystackNorm || !phraseNorm) return false;
  return ` ${haystackNorm} `.includes(` ${phraseNorm} `);
}

const GENERIC_NON_DISTINCTIVE_TOKENS = new Set([
  ...LEGAL_FORM_TOKENS,
  'maroc',
  'morocco',
  'casablanca',
  'rabat',
  'tanger',
  'marrakech',
  'agadir',
  'meknes',
  'oujda',
  'kenitra',
  'group',
  'groupe',
  'holding',
  'services',
  'service',
  'conseil',
  'invest',
  'trading',
  'import',
  'export',
  'commercial',
  'commerce',
  'general',
  'generale',
  'international',
  'internationale',
  'immobilier',
  'immobiliere',
  'travaux',
  'statuts',
  'contrat',
  'baux',
  'bail',
  'attestation',
  'dossier',
  'juridique',
  'modele',
  'registre',
  'taxe',
  'professionnelle',
  'identite',
  'associe',
  'associes',
  'siege',
  'social',
]);

function extractDistinctiveTokens(coreNorm: string): string[] {
  return Array.from(
    new Set(
      coreNorm
        .split(' ')
        .filter(
          (t) =>
            t.length >= 4 &&
            !/^\d+$/.test(t) &&
            !GENERIC_NON_DISTINCTIVE_TOKENS.has(t)
        )
    )
  );
}

interface CompanyMatchCandidate {
  id: number;
  companyName: string;
  fullNorm: string;
  coreNorm: string;
  distinctiveTokens: string[];
  aliasesNorm: string[];
}

function mapCompanyCandidates(
  companies: Array<{ id: number; company_name: string }>,
  aliasesRows: Array<{ company_id: number; alias_text: string }>
): CompanyMatchCandidate[] {
  const aliasesByCompany = new Map<number, string[]>();
  for (const row of aliasesRows) {
    const norm = normalizeMatchString(row.alias_text);
    if (norm.length < 3) continue;
    const companyId = Number(row.company_id);
    const list = aliasesByCompany.get(companyId) || [];
    list.push(norm);
    aliasesByCompany.set(companyId, list);
  }

  return companies
    .map((c) => {
      const id = Number(c.id);
      const fullNorm = normalizeMatchString(c.company_name);
      const coreNorm = stripLegalForms(fullNorm);
      return {
        id,
        companyName: c.company_name,
        fullNorm,
        coreNorm,
        distinctiveTokens: extractDistinctiveTokens(coreNorm),
        aliasesNorm: aliasesByCompany.get(id) || [],
      };
    })
    .filter((c) => c.fullNorm.length >= 2);
}

async function buildCompanyCandidatesAsync(
  db: DbQueryable
): Promise<CompanyMatchCandidate[]> {
  const companies = await db.queryAll<{ id: number; company_name: string }>(
    `SELECT id, company_name FROM companies WHERE is_archived = 0 ORDER BY id ASC`
  );
  const aliasesRows = await db.queryAll<{
    company_id: number;
    alias_text: string;
  }>(`SELECT company_id, alias_text FROM company_legal_aliases`);
  return mapCompanyCandidates(companies, aliasesRows);
}

interface MatchOutcome {
  companyId: number | null;
  matchStatus: 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED';
  matchConfidence: 'EXACT_FOLDER' | 'EXACT_NAME' | 'ALIAS' | 'NONE';
  matchedCompanyRaw: string | null;
  candidateCompanyIds: number[];
}

function matchAgainstText(
  rawText: string,
  candidates: CompanyMatchCandidate[],
  sourceKind: 'FOLDER' | 'FILENAME'
): MatchOutcome {
  const norm = normalizeMatchString(rawText);
  if (!norm) {
    return {
      companyId: null,
      matchStatus: 'UNMATCHED',
      matchConfidence: 'NONE',
      matchedCompanyRaw: null,
      candidateCompanyIds: [],
    };
  }

  const hits: Array<{
    companyId: number;
    companyName: string;
    phrase: string;
    specificity: number;
    kind: 'EXACT' | 'CORE' | 'ALIAS';
  }> = [];

  for (const c of candidates) {
    if (
      norm === c.fullNorm ||
      (sourceKind === 'FILENAME' && containsTokenPhrase(norm, c.fullNorm)) ||
      (sourceKind === 'FOLDER' && containsTokenPhrase(norm, c.fullNorm))
    ) {
      hits.push({
        companyId: c.id,
        companyName: c.companyName,
        phrase: c.fullNorm,
        specificity: c.fullNorm.length + 100,
        kind: 'EXACT',
      });
      continue;
    }

    if (
      c.coreNorm.length >= 4 &&
      (norm === c.coreNorm || containsTokenPhrase(norm, c.coreNorm))
    ) {
      hits.push({
        companyId: c.id,
        companyName: c.companyName,
        phrase: c.coreNorm,
        specificity: c.coreNorm.length + 50,
        kind: 'CORE',
      });
      continue;
    }

    const matchedAlias = c.aliasesNorm.find(
      (a) => norm === a || containsTokenPhrase(norm, a)
    );
    if (matchedAlias) {
      hits.push({
        companyId: c.id,
        companyName: c.companyName,
        phrase: matchedAlias,
        specificity: matchedAlias.length,
        kind: 'ALIAS',
      });
    }
  }

  if (hits.length === 0) {
    const inputTokens = new Set(
      norm
        .split(' ')
        .filter(
          (t) =>
            t.length >= 4 &&
            !/^\d+$/.test(t) &&
            !GENERIC_NON_DISTINCTIVE_TOKENS.has(t)
        )
    );
    if (inputTokens.size > 0) {
      const companiesByToken = new Map<string, number[]>();
      for (const c of candidates) {
        for (const tok of c.distinctiveTokens) {
          if (inputTokens.has(tok)) {
            const list = companiesByToken.get(tok) || [];
            if (!list.includes(c.id)) list.push(c.id);
            companiesByToken.set(tok, list);
          }
        }
      }
      const ambiguousIds = new Set<number>();
      for (const ids of companiesByToken.values()) {
        if (ids.length >= 2) {
          for (const id of ids) ambiguousIds.add(id);
        }
      }
      if (ambiguousIds.size >= 2) {
        return {
          companyId: null,
          matchStatus: 'AMBIGUOUS',
          matchConfidence: 'NONE',
          matchedCompanyRaw: rawText,
          candidateCompanyIds: Array.from(ambiguousIds),
        };
      }
    }

    return {
      companyId: null,
      matchStatus: 'UNMATCHED',
      matchConfidence: 'NONE',
      matchedCompanyRaw: null,
      candidateCompanyIds: [],
    };
  }

  if (hits.length === 1) {
    const only = hits[0];
    return {
      companyId: only.companyId,
      matchStatus: 'MATCHED',
      matchConfidence:
        sourceKind === 'FOLDER'
          ? 'EXACT_FOLDER'
          : only.kind === 'ALIAS'
            ? 'ALIAS'
            : 'EXACT_NAME',
      matchedCompanyRaw: only.companyName,
      candidateCompanyIds: [only.companyId],
    };
  }

  const sorted = [...hits].sort((a, b) => b.specificity - a.specificity);
  const top = sorted[0];
  const othersNotSubsumed = sorted
    .slice(1)
    .filter((other) => !containsTokenPhrase(top.phrase, other.phrase));

  if (
    othersNotSubsumed.length === 0 &&
    top.phrase.length > sorted[1].phrase.length
  ) {
    return {
      companyId: top.companyId,
      matchStatus: 'MATCHED',
      matchConfidence:
        sourceKind === 'FOLDER'
          ? 'EXACT_FOLDER'
          : top.kind === 'ALIAS'
            ? 'ALIAS'
            : 'EXACT_NAME',
      matchedCompanyRaw: top.companyName,
      candidateCompanyIds: hits.map((h) => h.companyId),
    };
  }

  return {
    companyId: null,
    matchStatus: 'AMBIGUOUS',
    matchConfidence: 'NONE',
    matchedCompanyRaw: rawText,
    candidateCompanyIds: hits.map((h) => h.companyId),
  };
}

export function detectLegalCategory(
  fileName: string,
  subfolderPathNames: string[] = []
): LegalDocumentCategory {
  const combined = normalizeMatchString(
    [...subfolderPathNames, fileName].join(' ')
  );
  if (!combined) return 'Autres documents juridiques';

  if (
    /\bstatuts?\b|\bconstitution\b|\bmodification\b|\bcession de parts\b|\bgerance\b/.test(
      combined
    )
  ) {
    return 'Statuts et modifications';
  }
  if (
    /\bregistre de commerce\b|\bmodele j\b|\bmodele 7\b|\brc\b|\bimmatriculation\b/.test(
      combined
    )
  ) {
    return 'Registre de commerce (RC)';
  }
  if (
    /\bice\b|\btaxe professionnelle\b|\bpatente\b|\btp\b|\bidentifiant commun\b/.test(
      combined
    )
  ) {
    return 'ICE – Taxe professionnelle';
  }
  if (
    /\bpv\b|\bage\b|\bago\b|\bproces verbal\b|\bassemblee\b|\bresolution\b/.test(
      combined
    )
  ) {
    return 'PV et AGE';
  }
  if (
    /\bcontrat\b|\bbail\b|\bbaux\b|\bdomiciliation\b|\bavenant\b|\bconvention\b/.test(
      combined
    )
  ) {
    return 'Contrats et baux';
  }
  if (
    /\bcin\b|\bpasseport\b|\bcarte nationale\b|\bidentite\b|\bassocie\b|\bassocies\b/.test(
      combined
    )
  ) {
    return "Pièces d'identité des associés";
  }

  return 'Autres documents juridiques';
}

export function assertValidLegalCategory(
  category: string
): LegalDocumentCategory {
  if ((LEGAL_DOCUMENT_CATEGORIES as readonly string[]).includes(category)) {
    return category as LegalDocumentCategory;
  }
  throw new LegalDriveError(
    'Catégorie juridique invalide. Utilisez une des 7 catégories réglementaires.',
    400
  );
}

// ================= DTOs & QUERIES =================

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

function mapClientLegalDocRow(row: any): ClientLegalDocumentDto {
  return {
    id: Number(row.id),
    companyId: Number(row.company_id),
    title: row.title,
    filename: row.drive_name,
    legalCategory: row.legal_category as LegalDocumentCategory,
    mimeType: row.mime_type,
    fileSize:
      row.file_size !== null && row.file_size !== undefined
        ? Number(row.file_size)
        : null,
    modifiedAt: row.drive_modified_time ?? row.last_synced_at ?? null,
    lastSyncedAt: row.last_synced_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapLegalDocRow(row: any): LegalDocumentDto {
  let candidates: number[] = [];
  if (row.candidate_company_ids_json) {
    try {
      const parsed = JSON.parse(row.candidate_company_ids_json);
      if (Array.isArray(parsed)) {
        candidates = parsed.filter((n) => Number.isInteger(n));
      }
    } catch {
      candidates = [];
    }
  }
  return {
    id: Number(row.id),
    companyId:
      row.company_id !== null && row.company_id !== undefined
        ? Number(row.company_id)
        : null,
    companyName: row.company_name ?? null,
    companyIf: row.if_number ?? null,
    driveFileId: row.drive_file_id,
    driveParentId: row.drive_parent_id ?? null,
    driveSubfolderName: row.drive_subfolder_name ?? null,
    driveName: row.drive_name,
    title: row.title,
    legalCategory: row.legal_category as LegalDocumentCategory,
    mimeType: row.mime_type,
    fileSize:
      row.file_size !== null && row.file_size !== undefined
        ? Number(row.file_size)
        : null,
    driveModifiedTime: row.drive_modified_time ?? null,
    driveWebViewLink:
      typeof row.drive_web_view_link === 'string' &&
      /^https:\/\//i.test(row.drive_web_view_link.trim())
        ? row.drive_web_view_link.trim()
        : null,
    matchStatus: row.match_status,
    matchConfidence: row.match_confidence,
    matchedCompanyRaw: row.matched_company_raw ?? null,
    candidateCompanyIds: candidates,
    visibleToClient: Number(row.visible_to_client) === 1,
    adminNotes: row.admin_notes ?? null,
    isDeletedOnDrive: Number(row.is_deleted_on_drive) === 1,
    isArchived: Number(row.is_archived) === 1,
    lastSyncedAt: row.last_synced_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSyncRunRow(r: any): LegalSyncRunDto {
  return {
    id: Number(r.id),
    triggeredByLabel: r.triggered_by_label,
    rootFolderId: r.root_folder_id,
    filesScanned: Number(r.files_scanned ?? 0),
    matchedCount: Number(r.matched_count ?? 0),
    ambiguousCount: Number(r.ambiguous_count ?? 0),
    unmatchedCount: Number(r.unmatched_count ?? 0),
    missingCount: Number(r.missing_count ?? 0),
    status: r.status,
    errorMessage: r.error_message ?? null,
    startedAt: r.started_at,
    finishedAt: r.finished_at ?? null,
  };
}

function groupLegalDocsByCategory(documents: LegalDocumentDto[]): {
  groupedByCategory: Record<LegalDocumentCategory, LegalDocumentDto[]>;
  byCategory: Record<LegalDocumentCategory, number>;
} {
  const groupedByCategory = {} as Record<
    LegalDocumentCategory,
    LegalDocumentDto[]
  >;
  const byCategory = {} as Record<LegalDocumentCategory, number>;
  for (const cat of LEGAL_DOCUMENT_CATEGORIES) {
    groupedByCategory[cat] = [];
    byCategory[cat] = 0;
  }
  for (const doc of documents) {
    const cat = (LEGAL_DOCUMENT_CATEGORIES as readonly string[]).includes(
      doc.legalCategory
    )
      ? doc.legalCategory
      : 'Autres documents juridiques';
    groupedByCategory[cat].push(doc);
    byCategory[cat] += 1;
  }
  return { groupedByCategory, byCategory };
}

function groupClientLegalDocsByCategory(
  documents: ClientLegalDocumentDto[]
): {
  groupedByCategory: Record<LegalDocumentCategory, ClientLegalDocumentDto[]>;
  byCategory: Record<LegalDocumentCategory, number>;
} {
  const groupedByCategory = {} as Record<
    LegalDocumentCategory,
    ClientLegalDocumentDto[]
  >;
  const byCategory = {} as Record<LegalDocumentCategory, number>;
  for (const cat of LEGAL_DOCUMENT_CATEGORIES) {
    groupedByCategory[cat] = [];
    byCategory[cat] = 0;
  }
  for (const doc of documents) {
    const cat = (LEGAL_DOCUMENT_CATEGORIES as readonly string[]).includes(
      doc.legalCategory
    )
      ? doc.legalCategory
      : 'Autres documents juridiques';
    groupedByCategory[cat].push(doc);
    byCategory[cat] += 1;
  }
  return { groupedByCategory, byCategory };
}

// ================= CONFIG & SYNC =================

export async function saveGoogleDriveFolderConfig(params: {
  rootFolderId: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ rootFolderId: string; rootFolderName: string | null }> {
  const safeId = assertValidDriveId(
    params.rootFolderId,
    'du dossier Google Drive'
  );

  let folderName: string | null = null;
  const status = await getGoogleDriveStatusAsync();
  if (status.connected) {
    const accessToken = await getValidDriveAccessToken();
    const meta = await activeDriveTransport.getFolderMetadata(
      accessToken,
      safeId
    );
    folderName = meta.name;
  }

  const db = await getAsyncDb();
  await db.execute(
    `INSERT INTO google_drive_connections (
       id, root_folder_id, root_folder_name, status, updated_at
     ) VALUES (1, ?, ?, 'DISCONNECTED', CURRENT_TIMESTAMP)
     ON CONFLICT(id) DO UPDATE SET
       root_folder_id = excluded.root_folder_id,
       root_folder_name = COALESCE(excluded.root_folder_name, google_drive_connections.root_folder_name),
       updated_at = CURRENT_TIMESTAMP`,
    [safeId, folderName]
  );

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DRIVE_CONFIG_UPDATE',
    targetType: 'google_drive_connection',
    targetId: 1,
    details: { rootFolderId: safeId, rootFolderName: folderName },
    ipAddress: params.ipAddress,
  });

  return { rootFolderId: safeId, rootFolderName: folderName };
}

async function getEffectiveRootFolderIdAsync(db: DbQueryable): Promise<string> {
  const row = await db.queryOne<{ root_folder_id: string | null }>(
    'SELECT root_folder_id FROM google_drive_connections WHERE id = 1'
  );
  const folderId =
    row?.root_folder_id || getAppConfig().googleDriveLegalRootFolderId;
  if (!folderId) {
    throw new LegalDriveError(
      "Aucun dossier partagé Google Drive n'est configuré (GOOGLE_DRIVE_LEGAL_ROOT_FOLDER_ID).",
      400
    );
  }
  return assertValidDriveId(folderId, 'du dossier Google Drive');
}

interface ScannedDriveFile {
  file: DriveFileItem;
  subfolderNames: string[];
  immediateFolderName: string | null;
}

async function scanSharedDriveFolderRecursive(
  accessToken: string,
  rootFolderId: string
): Promise<ScannedDriveFile[]> {
  const collected: ScannedDriveFile[] = [];
  const visitedFolders = new Set<string>([rootFolderId]);

  const queue: Array<{ folderId: string; pathNames: string[]; depth: number }> = [
    { folderId: rootFolderId, pathNames: [], depth: 0 },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await activeDriveTransport.listFolderChildren(
      accessToken,
      current.folderId
    );

    for (const item of children) {
      if (item.mimeType === FOLDER_MIME) {
        if (!visitedFolders.has(item.id) && current.depth < 3) {
          visitedFolders.add(item.id);
          queue.push({
            folderId: item.id,
            pathNames: [...current.pathNames, item.name],
            depth: current.depth + 1,
          });
        }
      } else {
        collected.push({
          file: item,
          subfolderNames: current.pathNames,
          immediateFolderName:
            current.pathNames.length > 0
              ? current.pathNames[current.pathNames.length - 1]
              : null,
        });
      }
    }
  }

  return collected;
}

export async function syncLegalDossierFromDrive(params: {
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{
  run: LegalSyncRunDto;
  filesScanned: number;
  matchedCount: number;
  ambiguousCount: number;
  unmatchedCount: number;
  missingCount: number;
}> {
  const db = await getAsyncDb();
  const rootFolderId = await getEffectiveRootFolderIdAsync(db);
  const accessToken = await getValidDriveAccessToken();

  const runInsert = await db.execute(
    `INSERT INTO legal_sync_runs (triggered_by_admin_id, triggered_by_label, root_folder_id, status)
     VALUES (?, ?, ?, 'RUNNING')
     RETURNING id`,
    [params.actorId, params.actorLabel, rootFolderId]
  );
  const runId = runInsert.lastInsertId;
  if (!runId) {
    throw new LegalDriveError(
      'Impossible de démarrer le journal de synchronisation Google Drive.',
      500
    );
  }

  try {
    const folderMeta = await activeDriveTransport.getFolderMetadata(
      accessToken,
      rootFolderId
    );
    const scannedFiles = await scanSharedDriveFolderRecursive(
      accessToken,
      rootFolderId
    );
    const candidates = await buildCompanyCandidatesAsync(db);

    const existingRows = await db.queryAll<{
      id: number;
      drive_file_id: string;
      company_id: number | null;
      legal_category: string;
      match_status: string;
      title: string;
    }>(
      `SELECT id, drive_file_id, company_id, legal_category, match_status, title
       FROM legal_documents`
    );
    const existingByDriveId = new Map(
      existingRows.map((r) => [r.drive_file_id, r])
    );

    const seenDriveIds = new Set<string>();
    let matchedCount = 0;
    let ambiguousCount = 0;
    let unmatchedCount = 0;

    await db.transaction(async (tx) => {
      for (const entry of scannedFiles) {
        const { file, subfolderNames, immediateFolderName } = entry;
        seenDriveIds.add(file.id);

        const existing = existingByDriveId.get(file.id);

        let match: MatchOutcome = {
          companyId: null,
          matchStatus: 'UNMATCHED',
          matchConfidence: 'NONE',
          matchedCompanyRaw: null,
          candidateCompanyIds: [],
        };

        for (const subName of subfolderNames) {
          const folderMatch = matchAgainstText(subName, candidates, 'FOLDER');
          if (
            folderMatch.matchStatus === 'MATCHED' ||
            folderMatch.matchStatus === 'AMBIGUOUS'
          ) {
            match = folderMatch;
            break;
          }
        }

        if (match.matchStatus === 'UNMATCHED') {
          match = matchAgainstText(file.name, candidates, 'FILENAME');
        }

        const detectedCategory = detectLegalCategory(file.name, subfolderNames);
        const displayTitle =
          file.name.replace(/\.[^/.]+$/, '').trim() || file.name;

        if (existing) {
          const preserveManual = existing.match_status === 'MANUAL';
          const nextCompanyId = preserveManual
            ? existing.company_id !== null && existing.company_id !== undefined
              ? Number(existing.company_id)
              : null
            : match.companyId;
          const nextMatchStatus = preserveManual ? 'MANUAL' : match.matchStatus;
          const nextCategory = preserveManual
            ? existing.legal_category
            : detectedCategory;
          const nextTitle = preserveManual ? existing.title : displayTitle;
          const nextConfidence = preserveManual
            ? 'MANUAL'
            : match.matchConfidence;

          if (nextMatchStatus === 'MATCHED' || nextMatchStatus === 'MANUAL') {
            matchedCount++;
          } else if (nextMatchStatus === 'AMBIGUOUS') {
            ambiguousCount++;
          } else {
            unmatchedCount++;
          }

          await tx.execute(
            `UPDATE legal_documents
             SET company_id = ?,
                 drive_parent_id = ?,
                 drive_subfolder_name = ?,
                 drive_name = ?,
                 title = ?,
                 legal_category = ?,
                 mime_type = ?,
                 file_size = ?,
                 drive_md5_checksum = ?,
                 drive_modified_time = ?,
                 drive_web_view_link = ?,
                 match_status = ?,
                 match_confidence = ?,
                 matched_company_raw = ?,
                 candidate_company_ids_json = ?,
                 is_deleted_on_drive = 0,
                 last_synced_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [
              nextCompanyId,
              file.parents[0] || rootFolderId,
              subfolderNames.join(' / ') || immediateFolderName,
              file.name,
              nextTitle,
              nextCategory,
              file.mimeType,
              file.size,
              file.md5Checksum,
              file.modifiedTime,
              file.webViewLink,
              nextMatchStatus,
              nextConfidence,
              match.matchedCompanyRaw,
              match.candidateCompanyIds.length > 0
                ? JSON.stringify(match.candidateCompanyIds)
                : null,
              Number(existing.id),
            ]
          );
        } else {
          if (match.matchStatus === 'MATCHED') matchedCount++;
          else if (match.matchStatus === 'AMBIGUOUS') ambiguousCount++;
          else unmatchedCount++;

          // visible_to_client ALWAYS defaults to 0 (never auto-exposed to clients)
          await tx.execute(
            `INSERT INTO legal_documents (
               company_id, drive_file_id, drive_parent_id, drive_subfolder_name,
               drive_name, title, legal_category, mime_type, file_size,
               drive_md5_checksum, drive_modified_time, drive_web_view_link,
               match_status, match_confidence, matched_company_raw,
               candidate_company_ids_json, visible_to_client, last_synced_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)`,
            [
              match.companyId,
              file.id,
              file.parents[0] || rootFolderId,
              subfolderNames.join(' / ') || immediateFolderName,
              file.name,
              displayTitle,
              detectedCategory,
              file.mimeType,
              file.size,
              file.md5Checksum,
              file.modifiedTime,
              file.webViewLink,
              match.matchStatus,
              match.matchConfidence,
              match.matchedCompanyRaw,
              match.candidateCompanyIds.length > 0
                ? JSON.stringify(match.candidateCompanyIds)
                : null,
            ]
          );
        }
      }

      // Mark previously synced files no longer found in the shared Drive folder
      let missing = 0;
      for (const existing of existingRows) {
        if (!seenDriveIds.has(existing.drive_file_id)) {
          const upd = await tx.execute(
            `UPDATE legal_documents
             SET is_deleted_on_drive = 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND is_deleted_on_drive = 0`,
            [Number(existing.id)]
          );
          if (upd.rowCount > 0) missing++;
        }
      }

      await tx.execute(
        `UPDATE google_drive_connections
         SET root_folder_name = ?,
             last_sync_at = CURRENT_TIMESTAMP,
             last_sync_status = 'SUCCESS',
             last_sync_error = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = 1`,
        [folderMeta.name]
      );

      await tx.execute(
        `UPDATE legal_sync_runs
         SET files_scanned = ?,
             matched_count = ?,
             ambiguous_count = ?,
             unmatched_count = ?,
             missing_count = ?,
             status = 'SUCCESS',
             finished_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          scannedFiles.length,
          matchedCount,
          ambiguousCount,
          unmatchedCount,
          missing,
          runId,
        ]
      );
    });

    const runRow = await db.queryOne<any>(
      'SELECT * FROM legal_sync_runs WHERE id = ?',
      [runId]
    );
    const run = mapSyncRunRow(runRow);

    await recordAuditLogAsync({
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'LEGAL_DRIVE_SYNC',
      targetType: 'google_drive_connection',
      targetId: 1,
      details: {
        filesScanned: scannedFiles.length,
        matchedCount,
        ambiguousCount,
        unmatchedCount,
        missingCount: run.missingCount,
      },
      ipAddress: params.ipAddress,
    });

    return {
      run,
      filesScanned: run.filesScanned,
      matchedCount: run.matchedCount,
      ambiguousCount: run.ambiguousCount,
      unmatchedCount: run.unmatchedCount,
      missingCount: run.missingCount,
    };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? err.message
        : 'Erreur lors de la synchronisation Google Drive.';
    try {
      await db.execute(
        `UPDATE legal_sync_runs
         SET status = 'FAILED', error_message = ?, finished_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [errMsg, runId]
      );
      await db.execute(
        `UPDATE google_drive_connections
         SET last_sync_at = CURRENT_TIMESTAMP, last_sync_status = 'FAILED', last_sync_error = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = 1`,
        [errMsg]
      );
    } catch {
      // Preserve primary error (e.g. DatabaseBusyError)
    }
    throw err;
  }
}

// ================= ADMIN LEGAL DOSSIER CRUD =================

export interface CompanyLegalDossierResult {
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

export function getCompanyLegalDossier(params: {
  companyId: number;
  category?: string;
  search?: string;
  includeArchived?: boolean;
}): CompanyLegalDossierResult {
  const db = getDb();
  const company = db
    .prepare(
      `SELECT id, company_name, if_number, rc_number, ice_number FROM companies WHERE id = ?`
    )
    .get(params.companyId) as
    | {
        id: number;
        company_name: string;
        if_number: string;
        rc_number: string | null;
        ice_number: string | null;
      }
    | undefined;

  if (!company) {
    throw new LegalDriveError('Entreprise introuvable.', 404);
  }

  const where: string[] = [
    'ld.company_id = ?',
    'ld.is_deleted_on_drive = 0',
    "ld.match_status IN ('MATCHED', 'MANUAL')",
  ];
  const sqlParams: Array<string | number> = [params.companyId];

  if (!params.includeArchived) {
    where.push('ld.is_archived = 0');
  }
  if (params.category && params.category !== 'ALL') {
    where.push('ld.legal_category = ?');
    sqlParams.push(assertValidLegalCategory(params.category));
  }
  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    where.push(
      `(${sqlLowerLike('ld.title')} OR ${sqlLowerLike('ld.drive_name')} OR ${sqlLowerLike("COALESCE(ld.admin_notes, '')")})`
    );
    sqlParams.push(p, p, p);
  }

  const rows = db
    .prepare(
      `SELECT ld.*, c.company_name, c.if_number
       FROM legal_documents ld
       LEFT JOIN companies c ON c.id = ld.company_id
       WHERE ${where.join(' AND ')}
       ORDER BY ld.legal_category ASC, ld.updated_at DESC, ld.id DESC`
    )
    .all(...sqlParams) as any[];

  const documents = rows.map(mapLegalDocRow);
  const { groupedByCategory, byCategory } =
    groupLegalDocsByCategory(documents);

  const aliasRows = db
    .prepare(
      `SELECT id, company_id, alias_text, created_at
       FROM company_legal_aliases
       WHERE company_id = ?
       ORDER BY alias_text ASC`
    )
    .all(params.companyId) as Array<{
    id: number;
    company_id: number;
    alias_text: string;
    created_at: string;
  }>;

  return {
    company: {
      id: Number(company.id),
      companyName: company.company_name,
      ifNumber: company.if_number,
      rcNumber: company.rc_number,
      iceNumber: company.ice_number,
    },
    categories: LEGAL_DOCUMENT_CATEGORIES,
    documents,
    groupedByCategory,
    aliases: aliasRows.map((a) => ({
      id: Number(a.id),
      companyId: Number(a.company_id),
      aliasText: a.alias_text,
      createdAt: a.created_at,
    })),
    stats: {
      total: documents.length,
      byCategory,
    },
  };
}

export async function getCompanyLegalDossierAsync(params: {
  companyId: number;
  category?: string;
  search?: string;
  includeArchived?: boolean;
}): Promise<CompanyLegalDossierResult> {
  const db = await getAsyncDb();
  const company = await db.queryOne<{
    id: number;
    company_name: string;
    if_number: string;
    rc_number: string | null;
    ice_number: string | null;
  }>(
    `SELECT id, company_name, if_number, rc_number, ice_number FROM companies WHERE id = ?`,
    [params.companyId]
  );

  if (!company) {
    throw new LegalDriveError('Entreprise introuvable.', 404);
  }

  const where: string[] = [
    'ld.company_id = ?',
    'ld.is_deleted_on_drive = 0',
    "ld.match_status IN ('MATCHED', 'MANUAL')",
  ];
  const sqlParams: Array<string | number> = [params.companyId];

  if (!params.includeArchived) {
    where.push('ld.is_archived = 0');
  }
  if (params.category && params.category !== 'ALL') {
    where.push('ld.legal_category = ?');
    sqlParams.push(assertValidLegalCategory(params.category));
  }
  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    where.push(
      `(${sqlLowerLike('ld.title')} OR ${sqlLowerLike('ld.drive_name')} OR ${sqlLowerLike("COALESCE(ld.admin_notes, '')")})`
    );
    sqlParams.push(p, p, p);
  }

  const rows = await db.queryAll<any>(
    `SELECT ld.*, c.company_name, c.if_number
     FROM legal_documents ld
     LEFT JOIN companies c ON c.id = ld.company_id
     WHERE ${where.join(' AND ')}
     ORDER BY ld.legal_category ASC, ld.updated_at DESC, ld.id DESC`,
    sqlParams
  );

  const documents = rows.map(mapLegalDocRow);
  const { groupedByCategory, byCategory } =
    groupLegalDocsByCategory(documents);

  const aliasRows = await db.queryAll<{
    id: number;
    company_id: number;
    alias_text: string;
    created_at: string;
  }>(
    `SELECT id, company_id, alias_text, created_at
     FROM company_legal_aliases
     WHERE company_id = ?
     ORDER BY alias_text ASC`,
    [params.companyId]
  );

  return {
    company: {
      id: Number(company.id),
      companyName: company.company_name,
      ifNumber: company.if_number,
      rcNumber: company.rc_number,
      iceNumber: company.ice_number,
    },
    categories: LEGAL_DOCUMENT_CATEGORIES,
    documents,
    groupedByCategory,
    aliases: aliasRows.map((a) => ({
      id: Number(a.id),
      companyId: Number(a.company_id),
      aliasText: a.alias_text,
      createdAt: a.created_at,
    })),
    stats: {
      total: documents.length,
      byCategory,
    },
  };
}

export interface ClientLegalDossierResult {
  categories: readonly LegalDocumentCategory[];
  documents: ClientLegalDocumentDto[];
  groupedByCategory: Record<LegalDocumentCategory, ClientLegalDocumentDto[]>;
  stats: {
    total: number;
    byCategory: Record<LegalDocumentCategory, number>;
  };
}

export function getClientLegalDossier(params: {
  companyId: number;
  category?: string;
  search?: string;
}): ClientLegalDossierResult {
  if (!Number.isInteger(params.companyId) || params.companyId <= 0) {
    throw new LegalDriveError('Identifiant entreprise invalide.', 400);
  }

  const db = getDb();
  const company = db
    .prepare(
      `SELECT id FROM companies WHERE id = ? AND status = 'ACTIVE' AND is_archived = 0`
    )
    .get(params.companyId) as { id: number } | undefined;

  if (!company) {
    throw new LegalDriveError('Entreprise introuvable.', 404);
  }

  const where: string[] = [
    'ld.company_id = ?',
    'ld.is_deleted_on_drive = 0',
    'ld.is_archived = 0',
    "ld.match_status IN ('MATCHED', 'MANUAL')",
  ];
  const sqlParams: Array<string | number> = [company.id];

  if (params.category && params.category !== 'ALL') {
    where.push('ld.legal_category = ?');
    sqlParams.push(assertValidLegalCategory(params.category));
  }
  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    where.push(
      `(${sqlLowerLike('ld.title')} OR ${sqlLowerLike('ld.drive_name')})`
    );
    sqlParams.push(p, p);
  }

  const rows = db
    .prepare(
      `SELECT ld.id, ld.company_id, ld.title, ld.drive_name, ld.legal_category,
              ld.mime_type, ld.file_size, ld.drive_modified_time,
              ld.last_synced_at, ld.created_at, ld.updated_at
       FROM legal_documents ld
       WHERE ${where.join(' AND ')}
       ORDER BY ld.legal_category ASC, ld.updated_at DESC, ld.id DESC`
    )
    .all(...sqlParams) as any[];

  const documents = rows.map(mapClientLegalDocRow);
  const { groupedByCategory, byCategory } =
    groupClientLegalDocsByCategory(documents);

  return {
    categories: LEGAL_DOCUMENT_CATEGORIES,
    documents,
    groupedByCategory,
    stats: {
      total: documents.length,
      byCategory,
    },
  };
}

export async function getClientLegalDossierAsync(params: {
  companyId: number;
  category?: string;
  search?: string;
}): Promise<ClientLegalDossierResult> {
  if (!Number.isInteger(params.companyId) || params.companyId <= 0) {
    throw new LegalDriveError('Identifiant entreprise invalide.', 400);
  }

  const db = await getAsyncDb();
  const company = await db.queryOne<{ id: number }>(
    `SELECT id FROM companies WHERE id = ? AND status = 'ACTIVE' AND is_archived = 0`,
    [params.companyId]
  );

  if (!company) {
    throw new LegalDriveError('Entreprise introuvable.', 404);
  }

  const where: string[] = [
    'ld.company_id = ?',
    'ld.is_deleted_on_drive = 0',
    'ld.is_archived = 0',
    "ld.match_status IN ('MATCHED', 'MANUAL')",
  ];
  const sqlParams: Array<string | number> = [Number(company.id)];

  if (params.category && params.category !== 'ALL') {
    where.push('ld.legal_category = ?');
    sqlParams.push(assertValidLegalCategory(params.category));
  }
  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    where.push(
      `(${sqlLowerLike('ld.title')} OR ${sqlLowerLike('ld.drive_name')})`
    );
    sqlParams.push(p, p);
  }

  const rows = await db.queryAll<any>(
    `SELECT ld.id, ld.company_id, ld.title, ld.drive_name, ld.legal_category,
            ld.mime_type, ld.file_size, ld.drive_modified_time,
            ld.last_synced_at, ld.created_at, ld.updated_at
     FROM legal_documents ld
     WHERE ${where.join(' AND ')}
     ORDER BY ld.legal_category ASC, ld.updated_at DESC, ld.id DESC`,
    sqlParams
  );

  const documents = rows.map(mapClientLegalDocRow);
  const { groupedByCategory, byCategory } =
    groupClientLegalDocsByCategory(documents);

  return {
    categories: LEGAL_DOCUMENT_CATEGORIES,
    documents,
    groupedByCategory,
    stats: {
      total: documents.length,
      byCategory,
    },
  };
}

export interface LegalDocumentsListResult {
  items: LegalDocumentDto[];
  counts: {
    total: number;
    matched: number;
    ambiguous: number;
    unmatched: number;
  };
  recentRuns: LegalSyncRunDto[];
}

export function listUnmatchedAndAllLegalDocuments(params: {
  matchStatus?: string;
  category?: string;
  companyId?: number;
  search?: string;
}): LegalDocumentsListResult {
  const db = getDb();
  const where: string[] = ['ld.is_deleted_on_drive = 0', 'ld.is_archived = 0'];
  const sqlParams: Array<string | number> = [];

  if (
    params.matchStatus &&
    ['MATCHED', 'AMBIGUOUS', 'UNMATCHED', 'MANUAL'].includes(
      params.matchStatus
    )
  ) {
    where.push('ld.match_status = ?');
    sqlParams.push(params.matchStatus);
  } else if (params.matchStatus === 'NEEDS_REVIEW') {
    where.push(`ld.match_status IN ('AMBIGUOUS', 'UNMATCHED')`);
  }

  if (params.category && params.category !== 'ALL') {
    where.push('ld.legal_category = ?');
    sqlParams.push(assertValidLegalCategory(params.category));
  }

  if (params.companyId) {
    where.push('ld.company_id = ?');
    sqlParams.push(params.companyId);
  }

  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    where.push(
      `(${sqlLowerLike('ld.title')} OR ${sqlLowerLike('ld.drive_name')} OR ${sqlLowerLike("COALESCE(c.company_name, '')")} OR ${sqlLowerLike("COALESCE(ld.drive_subfolder_name, '')")})`
    );
    sqlParams.push(p, p, p, p);
  }

  const rows = db
    .prepare(
      `SELECT ld.*, c.company_name, c.if_number
       FROM legal_documents ld
       LEFT JOIN companies c ON c.id = ld.company_id
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE ld.match_status
           WHEN 'AMBIGUOUS' THEN 0
           WHEN 'UNMATCHED' THEN 1
           ELSE 2
         END,
         ld.updated_at DESC, ld.id DESC`
    )
    .all(...sqlParams) as any[];

  const countsRow = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN match_status IN ('MATCHED', 'MANUAL') THEN 1 ELSE 0 END) as matched,
         SUM(CASE WHEN match_status = 'AMBIGUOUS' THEN 1 ELSE 0 END) as ambiguous,
         SUM(CASE WHEN match_status = 'UNMATCHED' THEN 1 ELSE 0 END) as unmatched
       FROM legal_documents
       WHERE is_deleted_on_drive = 0 AND is_archived = 0`
    )
    .get() as {
    total: number;
    matched: number | null;
    ambiguous: number | null;
    unmatched: number | null;
  };

  const runs = db
    .prepare(`SELECT * FROM legal_sync_runs ORDER BY id DESC LIMIT 10`)
    .all() as any[];

  return {
    items: rows.map(mapLegalDocRow),
    counts: {
      total: countsRow.total ?? 0,
      matched: countsRow.matched ?? 0,
      ambiguous: countsRow.ambiguous ?? 0,
      unmatched: countsRow.unmatched ?? 0,
    },
    recentRuns: runs.map(mapSyncRunRow),
  };
}

export async function listUnmatchedAndAllLegalDocumentsAsync(params: {
  matchStatus?: string;
  category?: string;
  companyId?: number;
  search?: string;
}): Promise<LegalDocumentsListResult> {
  const db = await getAsyncDb();
  const where: string[] = ['ld.is_deleted_on_drive = 0', 'ld.is_archived = 0'];
  const sqlParams: Array<string | number> = [];

  if (
    params.matchStatus &&
    ['MATCHED', 'AMBIGUOUS', 'UNMATCHED', 'MANUAL'].includes(
      params.matchStatus
    )
  ) {
    where.push('ld.match_status = ?');
    sqlParams.push(params.matchStatus);
  } else if (params.matchStatus === 'NEEDS_REVIEW') {
    where.push(`ld.match_status IN ('AMBIGUOUS', 'UNMATCHED')`);
  }

  if (params.category && params.category !== 'ALL') {
    where.push('ld.legal_category = ?');
    sqlParams.push(assertValidLegalCategory(params.category));
  }

  if (params.companyId) {
    where.push('ld.company_id = ?');
    sqlParams.push(params.companyId);
  }

  const search = params.search?.trim();
  if (search) {
    const p = `%${search}%`;
    where.push(
      `(${sqlLowerLike('ld.title')} OR ${sqlLowerLike('ld.drive_name')} OR ${sqlLowerLike("COALESCE(c.company_name, '')")} OR ${sqlLowerLike("COALESCE(ld.drive_subfolder_name, '')")})`
    );
    sqlParams.push(p, p, p, p);
  }

  const rows = await db.queryAll<any>(
    `SELECT ld.*, c.company_name, c.if_number
     FROM legal_documents ld
     LEFT JOIN companies c ON c.id = ld.company_id
     WHERE ${where.join(' AND ')}
     ORDER BY
       CASE ld.match_status
         WHEN 'AMBIGUOUS' THEN 0
         WHEN 'UNMATCHED' THEN 1
         ELSE 2
       END,
       ld.updated_at DESC, ld.id DESC`,
    sqlParams
  );

  const countsRow = await db.queryOne<{
    total: number;
    matched: number | null;
    ambiguous: number | null;
    unmatched: number | null;
  }>(
    `SELECT
       COUNT(*) as total,
       SUM(CASE WHEN match_status IN ('MATCHED', 'MANUAL') THEN 1 ELSE 0 END) as matched,
       SUM(CASE WHEN match_status = 'AMBIGUOUS' THEN 1 ELSE 0 END) as ambiguous,
       SUM(CASE WHEN match_status = 'UNMATCHED' THEN 1 ELSE 0 END) as unmatched
     FROM legal_documents
     WHERE is_deleted_on_drive = 0 AND is_archived = 0`
  );

  const runs = await db.queryAll<any>(
    `SELECT * FROM legal_sync_runs ORDER BY id DESC LIMIT 10`
  );

  return {
    items: rows.map(mapLegalDocRow),
    counts: {
      total: Number(countsRow?.total ?? 0),
      matched: Number(countsRow?.matched ?? 0),
      ambiguous: Number(countsRow?.ambiguous ?? 0),
      unmatched: Number(countsRow?.unmatched ?? 0),
    },
    recentRuns: runs.map(mapSyncRunRow),
  };
}

export function updateLegalDocumentAssignment(params: {
  documentId: number;
  companyId?: number | null;
  legalCategory?: string;
  title?: string;
  adminNotes?: string | null;
  isArchived?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): LegalDocumentDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM legal_documents WHERE id = ?')
    .get(params.documentId) as any;
  if (!existing) {
    throw new LegalDriveError('Document juridique introuvable.', 404);
  }

  let nextCompanyId = existing.company_id as number | null;
  if (params.companyId !== undefined) {
    if (params.companyId === null) {
      nextCompanyId = null;
    } else {
      const comp = db
        .prepare('SELECT id FROM companies WHERE id = ?')
        .get(params.companyId) as { id: number } | undefined;
      if (!comp) {
        throw new LegalDriveError('Entreprise cible introuvable.', 404);
      }
      nextCompanyId = comp.id;
    }
  }

  const nextCategory =
    params.legalCategory !== undefined
      ? assertValidLegalCategory(params.legalCategory)
      : (existing.legal_category as LegalDocumentCategory);

  const nextTitle =
    params.title !== undefined && params.title.trim().length >= 2
      ? params.title.trim()
      : existing.title;

  const nextNotes =
    params.adminNotes !== undefined
      ? params.adminNotes?.trim() || null
      : existing.admin_notes;

  const nextArchived =
    params.isArchived !== undefined
      ? params.isArchived
        ? 1
        : 0
      : existing.is_archived;

  const nextMatchStatus = nextCompanyId !== null ? 'MANUAL' : 'UNMATCHED';
  const nextMatchConfidence = nextCompanyId !== null ? 'MANUAL' : 'NONE';

  db.prepare(
    `UPDATE legal_documents
     SET company_id = ?,
         legal_category = ?,
         title = ?,
         admin_notes = ?,
         is_archived = ?,
         match_status = ?,
         match_confidence = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(
    nextCompanyId,
    nextCategory,
    nextTitle,
    nextNotes,
    nextArchived,
    nextMatchStatus,
    nextMatchConfidence,
    params.documentId
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'LEGAL_DOC_ASSIGN',
    targetType: 'legal_document',
    targetId: params.documentId,
    details: {
      companyId: nextCompanyId,
      legalCategory: nextCategory,
      isArchived: nextArchived === 1,
    },
    ipAddress: params.ipAddress,
  });

  const updated = db
    .prepare(
      `SELECT ld.*, c.company_name, c.if_number
       FROM legal_documents ld
       LEFT JOIN companies c ON c.id = ld.company_id
       WHERE ld.id = ?`
    )
    .get(params.documentId) as any;

  return mapLegalDocRow(updated);
}

export async function updateLegalDocumentAssignmentAsync(params: {
  documentId: number;
  companyId?: number | null;
  legalCategory?: string;
  title?: string;
  adminNotes?: string | null;
  isArchived?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<LegalDocumentDto> {
  const db = await getAsyncDb();
  const existing = await db.queryOne<any>(
    'SELECT * FROM legal_documents WHERE id = ?',
    [params.documentId]
  );
  if (!existing) {
    throw new LegalDriveError('Document juridique introuvable.', 404);
  }

  let nextCompanyId: number | null =
    existing.company_id !== null && existing.company_id !== undefined
      ? Number(existing.company_id)
      : null;

  if (params.companyId !== undefined) {
    if (params.companyId === null) {
      nextCompanyId = null;
    } else {
      const comp = await db.queryOne<{ id: number }>(
        'SELECT id FROM companies WHERE id = ?',
        [params.companyId]
      );
      if (!comp) {
        throw new LegalDriveError('Entreprise cible introuvable.', 404);
      }
      nextCompanyId = Number(comp.id);
    }
  }

  const nextCategory =
    params.legalCategory !== undefined
      ? assertValidLegalCategory(params.legalCategory)
      : (existing.legal_category as LegalDocumentCategory);

  const nextTitle =
    params.title !== undefined && params.title.trim().length >= 2
      ? params.title.trim()
      : existing.title;

  const nextNotes =
    params.adminNotes !== undefined
      ? params.adminNotes?.trim() || null
      : existing.admin_notes;

  const nextArchived =
    params.isArchived !== undefined
      ? params.isArchived
        ? 1
        : 0
      : Number(existing.is_archived);

  const nextMatchStatus = nextCompanyId !== null ? 'MANUAL' : 'UNMATCHED';
  const nextMatchConfidence = nextCompanyId !== null ? 'MANUAL' : 'NONE';

  await db.execute(
    `UPDATE legal_documents
     SET company_id = ?,
         legal_category = ?,
         title = ?,
         admin_notes = ?,
         is_archived = ?,
         match_status = ?,
         match_confidence = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [
      nextCompanyId,
      nextCategory,
      nextTitle,
      nextNotes,
      nextArchived,
      nextMatchStatus,
      nextMatchConfidence,
      params.documentId,
    ]
  );

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'LEGAL_DOC_ASSIGN',
    targetType: 'legal_document',
    targetId: params.documentId,
    details: {
      companyId: nextCompanyId,
      legalCategory: nextCategory,
      isArchived: nextArchived === 1,
    },
    ipAddress: params.ipAddress,
  });

  const updated = await db.queryOne<any>(
    `SELECT ld.*, c.company_name, c.if_number
     FROM legal_documents ld
     LEFT JOIN companies c ON c.id = ld.company_id
     WHERE ld.id = ?`,
    [params.documentId]
  );

  return mapLegalDocRow(updated);
}

export async function uploadCompanyLegalDocumentToDrive(params: {
  companyId: number;
  title: string;
  legalCategory: string;
  adminNotes?: string | null;
  useCompanySubfolder?: boolean;
  file: { originalname: string; mimetype: string; buffer: Buffer };
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<LegalDocumentDto> {
  const db = await getAsyncDb();
  const company = await db.queryOne<{
    id: number;
    company_name: string;
    if_number: string;
  }>('SELECT id, company_name, if_number FROM companies WHERE id = ?', [
    params.companyId,
  ]);
  if (!company) {
    throw new LegalDriveError('Entreprise cible introuvable.', 404);
  }
  const companyId = Number(company.id);

  const category = assertValidLegalCategory(params.legalCategory);
  const inspected = validateAndInspectUpload(params.file);
  const rootFolderId = await getEffectiveRootFolderIdAsync(db);
  const accessToken = await getValidDriveAccessToken();

  let targetParentId = rootFolderId;
  let subfolderName: string | null = null;

  if (params.useCompanySubfolder !== false) {
    const children = await activeDriveTransport.listFolderChildren(
      accessToken,
      rootFolderId
    );
    const normTarget = normalizeMatchString(company.company_name);
    const existingSubfolder = children.find(
      (f) =>
        f.mimeType === FOLDER_MIME &&
        normalizeMatchString(f.name) === normTarget
    );
    if (existingSubfolder) {
      targetParentId = existingSubfolder.id;
      subfolderName = existingSubfolder.name;
    } else {
      const createdSub = await activeDriveTransport.createFolder(accessToken, {
        name: company.company_name,
        parentId: rootFolderId,
      });
      targetParentId = createdSub.id;
      subfolderName = createdSub.name;
    }
  }

  const driveFileName =
    params.useCompanySubfolder === false &&
    !normalizeMatchString(inspected.safeOriginalName).includes(
      normalizeMatchString(company.company_name)
    )
      ? `${company.company_name} - ${inspected.safeOriginalName}`
      : inspected.safeOriginalName;

  const uploaded = await activeDriveTransport.uploadFile(accessToken, {
    name: driveFileName,
    mimeType: inspected.canonicalMime,
    buffer: params.file.buffer,
    parentId: targetParentId,
  });

  const info = await db.execute(
    `INSERT INTO legal_documents (
       company_id, drive_file_id, drive_parent_id, drive_subfolder_name,
       drive_name, title, legal_category, mime_type, file_size,
       drive_md5_checksum, drive_modified_time, drive_web_view_link,
       match_status, match_confidence, matched_company_raw,
       visible_to_client, admin_notes, uploaded_by_admin_id, last_synced_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', 'MANUAL', ?, 0, ?, ?, CURRENT_TIMESTAMP)
     RETURNING id`,
    [
      companyId,
      uploaded.id,
      uploaded.parents[0] || targetParentId,
      subfolderName,
      uploaded.name,
      params.title.trim(),
      category,
      uploaded.mimeType,
      uploaded.size ?? params.file.buffer.length,
      uploaded.md5Checksum,
      uploaded.modifiedTime,
      uploaded.webViewLink,
      company.company_name,
      params.adminNotes?.trim() || null,
      params.actorId,
    ]
  );

  const insertedId = info.lastInsertId;
  if (!insertedId) {
    throw new LegalDriveError(
      'Impossible de sauvegarder les métadonnées du document juridique.',
      500
    );
  }

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'LEGAL_DOC_UPLOAD',
    targetType: 'legal_document',
    targetId: insertedId,
    details: {
      companyId,
      companyName: company.company_name,
      legalCategory: category,
      driveFileId: uploaded.id,
      filename: uploaded.name,
    },
    ipAddress: params.ipAddress,
  });

  const row = await db.queryOne<any>(
    `SELECT ld.*, c.company_name, c.if_number
     FROM legal_documents ld
     LEFT JOIN companies c ON c.id = ld.company_id
     WHERE ld.id = ?`,
    [insertedId]
  );

  return mapLegalDocRow(row);
}

export async function downloadLegalDocumentFromDrive(params: {
  documentId: number;
  requiredCompanyId?: number;
  actorRole?: 'ADMIN' | 'CLIENT';
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{
  buffer: Buffer;
  mimeType: string;
  filename: string;
}> {
  const actorRole = params.actorRole === 'CLIENT' ? 'CLIENT' : 'ADMIN';
  const db = await getAsyncDb();
  const row = await db.queryOne<{
    id: number;
    company_id: number | null;
    drive_file_id: string;
    drive_name: string;
    title: string;
    mime_type: string;
    match_status: string;
    is_deleted_on_drive: number;
    is_archived: number;
  }>(
    `SELECT id, company_id, drive_file_id, drive_name, title, mime_type,
            match_status, is_deleted_on_drive, is_archived
     FROM legal_documents WHERE id = ?`,
    [params.documentId]
  );

  if (
    !row ||
    Number(row.is_deleted_on_drive) === 1 ||
    (actorRole === 'CLIENT' && Number(row.is_archived) === 1)
  ) {
    throw new LegalDriveError('Document juridique introuvable.', 404);
  }

  const rowCompanyId =
    row.company_id !== null && row.company_id !== undefined
      ? Number(row.company_id)
      : null;

  if (
    params.requiredCompanyId !== undefined &&
    (rowCompanyId !== params.requiredCompanyId ||
      (actorRole === 'CLIENT' &&
        row.match_status !== 'MATCHED' &&
        row.match_status !== 'MANUAL'))
  ) {
    throw new LegalDriveError(
      'Accès refusé à ce document juridique pour cette entreprise.',
      403
    );
  }

  const accessToken = await getValidDriveAccessToken();
  const result = await activeDriveTransport.downloadFile(accessToken, {
    fileId: row.drive_file_id,
    mimeType: row.mime_type,
  });

  const downloadFilename = result.exportedPdf
    ? `${row.drive_name.replace(/\.[^/.]+$/, '')}.pdf`
    : row.drive_name;

  await recordAuditLogAsync({
    actorRole,
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'LEGAL_DOC_DOWNLOAD',
    targetType: 'legal_document',
    targetId: Number(row.id),
    details: { companyId: rowCompanyId, driveFileId: row.drive_file_id },
    ipAddress: params.ipAddress,
  });

  return {
    buffer: result.buffer,
    mimeType: result.mimeType,
    filename: downloadFilename,
  };
}

export function addCompanyLegalAlias(params: {
  companyId: number;
  aliasText: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): CompanyLegalAliasDto {
  const db = getDb();
  const comp = db
    .prepare('SELECT id FROM companies WHERE id = ?')
    .get(params.companyId) as { id: number } | undefined;
  if (!comp) {
    throw new LegalDriveError('Entreprise introuvable.', 404);
  }

  const clean = params.aliasText.trim();
  if (clean.length < 3 || clean.length > 120) {
    throw new LegalDriveError(
      "L'alias Drive doit contenir entre 3 et 120 caractères.",
      400
    );
  }

  try {
    const res = db
      .prepare(
        `INSERT INTO company_legal_aliases (company_id, alias_text, created_by_admin_id)
         VALUES (?, ?, ?)`
      )
      .run(params.companyId, clean, params.actorId);
    const id = Number(res.lastInsertRowid);

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'LEGAL_ALIAS_CREATE',
      targetType: 'company',
      targetId: params.companyId,
      details: { aliasText: clean },
      ipAddress: params.ipAddress,
    });

    const row = db
      .prepare(
        'SELECT id, company_id, alias_text, created_at FROM company_legal_aliases WHERE id = ?'
      )
      .get(id) as any;

    return {
      id: Number(row.id),
      companyId: Number(row.company_id),
      aliasText: row.alias_text,
      createdAt: row.created_at,
    };
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      throw new LegalDriveError(
        'Cet alias existe déjà pour cette entreprise.',
        409
      );
    }
    throw err;
  }
}

export async function addCompanyLegalAliasAsync(params: {
  companyId: number;
  aliasText: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<CompanyLegalAliasDto> {
  const db = await getAsyncDb();
  const comp = await db.queryOne<{ id: number }>(
    'SELECT id FROM companies WHERE id = ?',
    [params.companyId]
  );
  if (!comp) {
    throw new LegalDriveError('Entreprise introuvable.', 404);
  }

  const clean = params.aliasText.trim();
  if (clean.length < 3 || clean.length > 120) {
    throw new LegalDriveError(
      "L'alias Drive doit contenir entre 3 et 120 caractères.",
      400
    );
  }

  try {
    const res = await db.execute(
      `INSERT INTO company_legal_aliases (company_id, alias_text, created_by_admin_id)
       VALUES (?, ?, ?)
       RETURNING id`,
      [params.companyId, clean, params.actorId]
    );
    const id = res.lastInsertId;
    if (!id) {
      throw new LegalDriveError("Impossible d'enregistrer l'alias Drive.", 500);
    }

    await recordAuditLogAsync({
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'LEGAL_ALIAS_CREATE',
      targetType: 'company',
      targetId: params.companyId,
      details: { aliasText: clean },
      ipAddress: params.ipAddress,
    });

    const row = await db.queryOne<{
      id: number;
      company_id: number;
      alias_text: string;
      created_at: string;
    }>(
      'SELECT id, company_id, alias_text, created_at FROM company_legal_aliases WHERE id = ?',
      [id]
    );

    return {
      id: Number(row!.id),
      companyId: Number(row!.company_id),
      aliasText: row!.alias_text,
      createdAt: row!.created_at,
    };
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      throw new LegalDriveError(
        'Cet alias existe déjà pour cette entreprise.',
        409
      );
    }
    throw err;
  }
}

export function deleteCompanyLegalAlias(params: {
  companyId: number;
  aliasId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const info = db
    .prepare(
      'DELETE FROM company_legal_aliases WHERE id = ? AND company_id = ?'
    )
    .run(params.aliasId, params.companyId);

  if (info.changes === 0) {
    throw new LegalDriveError('Alias introuvable.', 404);
  }

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'LEGAL_ALIAS_DELETE',
    targetType: 'company',
    targetId: params.companyId,
    details: { aliasId: params.aliasId },
    ipAddress: params.ipAddress,
  });
}

export async function deleteCompanyLegalAliasAsync(params: {
  companyId: number;
  aliasId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  const info = await db.execute(
    'DELETE FROM company_legal_aliases WHERE id = ? AND company_id = ?',
    [params.aliasId, params.companyId]
  );

  if (info.rowCount === 0) {
    throw new LegalDriveError('Alias introuvable.', 404);
  }

  await recordAuditLogAsync({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'LEGAL_ALIAS_DELETE',
    targetType: 'company',
    targetId: params.companyId,
    details: { aliasId: params.aliasId },
    ipAddress: params.ipAddress,
  });
}
