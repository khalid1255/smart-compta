import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAppConfig } from '../config/env.ts';
import { getAsyncDb, getDb } from '../database/connection.ts';
import {
  isUniqueConstraintError,
  sqlDateOnlyExpr,
  sqlLowerLike,
} from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import {
  buildFolderPathLabel,
  buildFolderPathLabelAsync,
  resolveOrCreateAutoFolderForDocument,
  resolveOrCreateAutoFolderForDocumentAsync,
} from './documentFolders.service.ts';

export class DocumentServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DocumentServiceError';
    this.statusCode = statusCode;
  }
}

export type DocumentLifecycleStatus =
  | 'Envoyé'
  | 'Reçu'
  | 'En cours de traitement'
  | 'Validé'
  | 'Refusé'
  | 'Document à corriger';

export const DOCUMENT_LIFECYCLE_STATUSES: readonly DocumentLifecycleStatus[] = [
  'Envoyé',
  'Reçu',
  'En cours de traitement',
  'Validé',
  'Refusé',
  'Document à corriger',
];

export interface DocumentDto {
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

export interface ListDocumentsParams {
  companyId?: number;
  category?: string;
  folderId?: number;
  year?: number;
  month?: number;
  accountingPeriod?: string;
  status?: string;
  tag?: string;
  sourceOrigin?: string;
  archived?: 'ACTIVE' | 'ARCHIVED' | 'ALL';
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface ListDocumentsResult {
  items: DocumentDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const ALLOWED_EXTENSION_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx':
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function validateFileMagicBytes(mime: string, buffer: Buffer): boolean {
  if (buffer.length === 0) return false;

  if (mime === 'application/pdf') {
    if (buffer.length < 5) return false;
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }

  if (mime === 'image/jpeg') {
    if (buffer.length < 3) return false;
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (mime === 'image/png') {
    if (buffer.length < 8) return false;
    return buffer.subarray(0, 8).equals(PNG_MAGIC);
  }

  if (
    mime ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (buffer.length < 30) return false;
    if (!buffer.subarray(0, 4).equals(ZIP_MAGIC)) return false;
    const asciiScan = buffer.toString('latin1');
    return (
      asciiScan.includes('word/') || asciiScan.includes('[Content_Types].xml')
    );
  }

  if (
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    if (buffer.length < 30) return false;
    if (!buffer.subarray(0, 4).equals(ZIP_MAGIC)) return false;
    const asciiScan = buffer.toString('latin1');
    return (
      asciiScan.includes('xl/') || asciiScan.includes('[Content_Types].xml')
    );
  }

  return false;
}

export function sanitizeDisplayFilename(originalname: string): string {
  const base = path.basename(originalname || 'document');
  const cleaned = base.replace(/[^\w.\- ()\u00C0-\u017F]/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'document';
}

export function validateAndInspectUpload(params: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}): { canonicalExt: string; canonicalMime: string; safeOriginalName: string } {
  const config = getAppConfig();
  if (!params.buffer || params.buffer.length === 0) {
    throw new DocumentServiceError('Le fichier téléversé est vide.', 400);
  }

  if (params.buffer.length > config.maxUploadSizeBytes) {
    const maxMb = Math.round(config.maxUploadSizeBytes / (1024 * 1024));
    throw new DocumentServiceError(
      `La taille du fichier dépasse la limite autorisée (${maxMb} Mo).`,
      400
    );
  }

  const ext = path.extname(params.originalname || '').toLowerCase();
  const expectedMime = ALLOWED_EXTENSION_TO_MIME[ext];
  if (!expectedMime) {
    throw new DocumentServiceError(
      'Format de fichier non autorisé. Formats acceptés : PDF, JPG, JPEG, PNG, DOCX, XLSX.',
      400
    );
  }

  const declaredMime = (params.mimetype || '').toLowerCase();
  const mimeCompatible =
    declaredMime === expectedMime ||
    (expectedMime === 'image/jpeg' && declaredMime === 'image/jpg');

  if (!mimeCompatible) {
    throw new DocumentServiceError(
      'Type MIME invalide ou incohérent avec l’extension du fichier.',
      400
    );
  }

  if (!validateFileMagicBytes(expectedMime, params.buffer)) {
    throw new DocumentServiceError(
      'Le contenu réel du fichier ne correspond pas au format déclaré (PDF, JPG, PNG, DOCX ou XLSX).',
      400
    );
  }

  return {
    canonicalExt: ext === '.jpeg' ? '.jpg' : ext,
    canonicalMime: expectedMime,
    safeOriginalName: sanitizeDisplayFilename(params.originalname),
  };
}

export function resolveSafeDocumentPath(storedFilename: string): string {
  if (
    !storedFilename ||
    storedFilename.includes('/') ||
    storedFilename.includes('\\') ||
    storedFilename.includes('..')
  ) {
    throw new DocumentServiceError('Nom de fichier stocké invalide.', 400);
  }

  const config = getAppConfig();
  const baseDir = path.resolve(config.documentsDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const resolved = path.resolve(baseDir, storedFilename);

  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new DocumentServiceError('Chemin de fichier non autorisé.', 400);
  }

  return resolved;
}

export function normalizeTags(raw: string[] | string | undefined | null): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(',');
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of items) {
    const trimmed = item.trim().slice(0, 50);
    if (trimmed.length >= 2) {
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        clean.push(trimmed);
      }
    }
  }
  return clean.slice(0, 20);
}

export function syncDocumentTags(documentId: number, tags: string[]): void {
  const db = getDb();
  db.prepare('DELETE FROM document_tags WHERE document_id = ?').run(documentId);
  if (tags.length === 0) return;
  const ins = db.prepare(
    'INSERT OR IGNORE INTO document_tags (document_id, tag) VALUES (?, ?)'
  );
  for (const t of tags) {
    ins.run(documentId, t);
  }
}

export async function syncDocumentTagsAsync(
  documentId: number,
  tags: string[],
  queryable?: DbQueryable
): Promise<void> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await executor.execute('DELETE FROM document_tags WHERE document_id = ?', [
    documentId,
  ]);
  for (const t of tags) {
    await executor.execute(
      `INSERT INTO document_tags (document_id, tag)
       VALUES (?, ?)
       ON CONFLICT DO NOTHING`,
      [documentId, t]
    );
  }
}

export function logDocumentActivity(params: {
  documentId: number;
  companyId: number;
  action: string;
  summary: string;
  details?: Record<string, unknown> | null;
  isInternalOnly?: boolean;
  actorRole: 'ADMIN' | 'CLIENT' | 'SYSTEM';
  actorId: number | null;
  actorLabel: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO document_activity_logs (
      document_id, company_id, action, summary, details_json, is_internal_only,
      actor_role, actor_id, actor_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.documentId,
    params.companyId,
    params.action,
    params.summary,
    params.details ? JSON.stringify(params.details) : null,
    params.isInternalOnly ? 1 : 0,
    params.actorRole,
    params.actorId,
    params.actorLabel
  );
}

export async function logDocumentActivityAsync(
  params: {
    documentId: number;
    companyId: number;
    action: string;
    summary: string;
    details?: Record<string, unknown> | null;
    isInternalOnly?: boolean;
    actorRole: 'ADMIN' | 'CLIENT' | 'SYSTEM';
    actorId: number | null;
    actorLabel: string;
  },
  queryable?: DbQueryable
): Promise<void> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await executor.execute(
    `INSERT INTO document_activity_logs (
      document_id, company_id, action, summary, details_json, is_internal_only,
      actor_role, actor_id, actor_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.documentId,
      params.companyId,
      params.action,
      params.summary,
      params.details ? JSON.stringify(params.details) : null,
      params.isInternalOnly ? 1 : 0,
      params.actorRole,
      params.actorId,
      params.actorLabel,
    ]
  );
}

function getTagsMapForDocIds(docIds: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  if (docIds.length === 0) return map;
  const db = getDb();
  const placeholders = docIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT document_id, tag FROM document_tags
       WHERE document_id IN (${placeholders})
       ORDER BY id ASC`
    )
    .all(...docIds) as Array<{ document_id: number; tag: string }>;
  for (const r of rows) {
    const arr = map.get(r.document_id) || [];
    arr.push(r.tag);
    map.set(r.document_id, arr);
  }
  return map;
}

async function getTagsMapForDocIdsAsync(
  docIds: number[],
  queryable?: DbQueryable
): Promise<Map<number, string[]>> {
  const map = new Map<number, string[]>();
  if (docIds.length === 0) return map;
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const placeholders = docIds.map(() => '?').join(', ');
  const rows = await executor.queryAll<{ document_id: number; tag: string }>(
    `SELECT document_id, tag FROM document_tags
     WHERE document_id IN (${placeholders})
     ORDER BY id ASC`,
    docIds
  );
  for (const r of rows) {
    const docId = Number(r.document_id);
    const arr = map.get(docId) || [];
    arr.push(r.tag);
    map.set(docId, arr);
  }
  return map;
}

function mapDocumentRow(
  row: any,
  tags: string[],
  includeInternalNotes: boolean
): DocumentDto {
  const dto: DocumentDto = {
    id: row.id,
    companyId: row.company_id,
    companyName: row.company_name,
    companyIf: row.if_number,
    title: row.title,
    category: row.category,
    description: row.description,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    uploadedByAdminId: row.uploaded_by_admin_id,
    folderId: row.folder_id ?? null,
    folderPath: buildFolderPathLabel(row.folder_id ?? null, row.company_id),
    year: row.year ?? null,
    month: row.month ?? null,
    accountingPeriod: row.accounting_period ?? null,
    taxDeadlineId: row.tax_deadline_id ?? null,
    taxDeadlineTitle: row.tax_deadline_title ?? null,
    invoiceId: row.invoice_id ?? null,
    invoiceReference: row.invoice_reference ?? null,
    sourceOrigin: row.source_origin === 'CLIENT' ? 'CLIENT' : 'ADMIN',
    documentStatus: (row.document_status || 'Validé') as DocumentLifecycleStatus,
    clientComment: row.client_comment ?? null,
    tags,
    isArchived: row.is_archived === 1,
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (includeInternalNotes) {
    dto.internalNotes = row.internal_notes ?? null;
  }

  return dto;
}

const BASE_DOCUMENT_SELECT = `
  SELECT d.id, d.company_id, c.company_name, c.if_number, d.title, d.category,
         d.description, d.original_filename, d.mime_type, d.file_size,
         d.uploaded_by_admin_id, d.folder_id, d.year, d.month, d.accounting_period,
         d.tax_deadline_id, td.title as tax_deadline_title,
         d.invoice_id, inv.reference as invoice_reference,
         d.source_origin, d.document_status, d.client_comment, d.internal_notes,
         d.is_archived, d.archived_at, d.created_at, d.updated_at
  FROM documents d
  INNER JOIN companies c ON c.id = d.company_id
  LEFT JOIN tax_deadlines td ON td.id = d.tax_deadline_id
  LEFT JOIN invoices inv ON inv.id = d.invoice_id
`;

export function fetchDocumentDtoById(
  documentId: number,
  includeInternalNotes: boolean
): DocumentDto | null {
  const db = getDb();
  const row = db
    .prepare(`${BASE_DOCUMENT_SELECT} WHERE d.id = ?`)
    .get(documentId) as any;
  if (!row) return null;
  const tagsMap = getTagsMapForDocIds([documentId]);
  return mapDocumentRow(row, tagsMap.get(documentId) || [], includeInternalNotes);
}

async function mapDocumentRowAsync(
  row: any,
  tags: string[],
  includeInternalNotes: boolean,
  queryable?: DbQueryable
): Promise<DocumentDto> {
  const companyId = Number(row.company_id);
  const folderId =
    row.folder_id !== null && row.folder_id !== undefined
      ? Number(row.folder_id)
      : null;
  const folderPath = await buildFolderPathLabelAsync(
    folderId,
    companyId,
    queryable
  );
  const dto: DocumentDto = {
    id: Number(row.id),
    companyId,
    companyName: row.company_name,
    companyIf: row.if_number,
    title: row.title,
    category: row.category,
    description: row.description,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size),
    uploadedByAdminId:
      row.uploaded_by_admin_id !== null &&
      row.uploaded_by_admin_id !== undefined
        ? Number(row.uploaded_by_admin_id)
        : null,
    folderId,
    folderPath,
    year: row.year !== null && row.year !== undefined ? Number(row.year) : null,
    month:
      row.month !== null && row.month !== undefined ? Number(row.month) : null,
    accountingPeriod: row.accounting_period ?? null,
    taxDeadlineId:
      row.tax_deadline_id !== null && row.tax_deadline_id !== undefined
        ? Number(row.tax_deadline_id)
        : null,
    taxDeadlineTitle: row.tax_deadline_title ?? null,
    invoiceId:
      row.invoice_id !== null && row.invoice_id !== undefined
        ? Number(row.invoice_id)
        : null,
    invoiceReference: row.invoice_reference ?? null,
    sourceOrigin: row.source_origin === 'CLIENT' ? 'CLIENT' : 'ADMIN',
    documentStatus: (row.document_status || 'Validé') as DocumentLifecycleStatus,
    clientComment: row.client_comment ?? null,
    tags,
    isArchived: Number(row.is_archived) === 1,
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (includeInternalNotes) {
    dto.internalNotes = row.internal_notes ?? null;
  }

  return dto;
}

export async function fetchDocumentDtoByIdAsync(
  documentId: number,
  includeInternalNotes: boolean,
  queryable?: DbQueryable
): Promise<DocumentDto | null> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const row = await executor.queryOne<any>(
    `${BASE_DOCUMENT_SELECT} WHERE d.id = ?`,
    [documentId]
  );
  if (!row) return null;
  const docId = Number(row.id);
  const tagsMap = await getTagsMapForDocIdsAsync([docId], executor);
  return mapDocumentRowAsync(
    row,
    tagsMap.get(docId) || [],
    includeInternalNotes,
    executor
  );
}

// ================= PHASE 3 COMPAT CATEGORIES =================

export function listDocumentCategories(): Array<{
  id: number;
  name: string;
  isDefault: boolean;
}> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, name, is_default FROM document_categories ORDER BY is_default DESC, name ASC`
    )
    .all() as Array<{ id: number; name: string; is_default: number }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    isDefault: r.is_default === 1,
  }));
}

export function createDocumentCategory(params: {
  name: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): { id: number; name: string; isDefault: boolean } {
  const db = getDb();
  const cleanName = params.name.trim();
  if (cleanName.length < 2) {
    throw new DocumentServiceError(
      'Le nom de la catégorie doit contenir au moins 2 caractères.',
      400
    );
  }

  const existing = db
    .prepare(
      'SELECT id, name, is_default FROM document_categories WHERE lower(name) = lower(?)'
    )
    .get(cleanName) as
    | { id: number; name: string; is_default: number }
    | undefined;

  if (existing) {
    throw new DocumentServiceError('Cette catégorie existe déjà.', 409);
  }

  const res = db
    .prepare(
      'INSERT INTO document_categories (name, is_default) VALUES (?, 0)'
    )
    .run(cleanName);

  const id = Number(res.lastInsertRowid);

  // Sync into Phase 8 ged_categories non-destructively
  db.prepare(
    `INSERT OR IGNORE INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
     VALUES (NULL, ?, 60, 0, 1)`
  ).run(cleanName);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_CATEGORY_CREATE',
    targetType: 'document_category',
    targetId: id,
    details: { name: cleanName },
    ipAddress: params.ipAddress,
  });

  return { id, name: cleanName, isDefault: false };
}

export async function listDocumentCategoriesAsync(
  queryable?: DbQueryable
): Promise<Array<{ id: number; name: string; isDefault: boolean }>> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const rows = await executor.queryAll<{
    id: number;
    name: string;
    is_default: number;
  }>(
    `SELECT id, name, is_default FROM document_categories ORDER BY is_default DESC, name ASC`
  );

  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    isDefault: Number(r.is_default) === 1,
  }));
}

export async function createDocumentCategoryAsync(params: {
  name: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{ id: number; name: string; isDefault: boolean }> {
  const cleanName = params.name.trim();
  if (cleanName.length < 2) {
    throw new DocumentServiceError(
      'Le nom de la catégorie doit contenir au moins 2 caractères.',
      400
    );
  }

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      name: string;
      is_default: number;
    }>(
      'SELECT id, name, is_default FROM document_categories WHERE LOWER(name) = LOWER(?)',
      [cleanName]
    );

    if (existing) {
      throw new DocumentServiceError('Cette catégorie existe déjà.', 409);
    }

    let id = 0;
    try {
      const res = await tx.execute(
        `INSERT INTO document_categories (name, is_default)
         VALUES (?, 0)
         RETURNING id`,
        [cleanName]
      );
      id = Number(res.lastInsertId);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new DocumentServiceError('Cette catégorie existe déjà.', 409);
      }
      throw err;
    }

    await tx.execute(
      `INSERT INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, 60, 0, 1)
       ON CONFLICT DO NOTHING`,
      [cleanName]
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DOCUMENT_CATEGORY_CREATE',
        targetType: 'document_category',
        targetId: id,
        details: { name: cleanName },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return { id, name: cleanName, isDefault: false };
  });
}

// ================= LISTING & ADVANCED SEARCH =================

function queryDocuments(
  params: ListDocumentsParams,
  includeInternalNotes: boolean
): ListDocumentsResult {
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 15)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.companyId && params.companyId > 0) {
    where.push('d.company_id = ?');
    sqlParams.push(params.companyId);
  }

  if (params.category && params.category !== 'ALL') {
    where.push('d.category = ?');
    sqlParams.push(params.category);
  }

  if (params.folderId && params.folderId > 0) {
    where.push('d.folder_id = ?');
    sqlParams.push(params.folderId);
  }

  if (params.year && params.year >= 1990 && params.year <= 2100) {
    where.push('d.year = ?');
    sqlParams.push(params.year);
  }

  if (params.month && params.month >= 1 && params.month <= 12) {
    where.push('d.month = ?');
    sqlParams.push(params.month);
  }

  if (params.accountingPeriod && params.accountingPeriod.trim()) {
    where.push("COALESCE(d.accounting_period, '') LIKE ?");
    sqlParams.push(`%${params.accountingPeriod.trim()}%`);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('d.document_status = ?');
    sqlParams.push(params.status);
  }

  if (params.sourceOrigin && params.sourceOrigin !== 'ALL') {
    where.push('d.source_origin = ?');
    sqlParams.push(params.sourceOrigin);
  }

  if (params.archived === 'ARCHIVED') {
    where.push('d.is_archived = 1');
  } else if (params.archived === 'ACTIVE') {
    where.push('d.is_archived = 0');
  }

  if (params.tag && params.tag.trim()) {
    where.push(
      `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND lower(dt.tag) LIKE lower(?))`
    );
    sqlParams.push(`%${params.tag.trim()}%`);
  }

  if (params.dateFrom) {
    where.push('date(d.created_at) >= date(?)');
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo) {
    where.push('date(d.created_at) <= date(?)');
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(d.title LIKE ?
        OR COALESCE(d.description, '') LIKE ?
        OR COALESCE(d.accounting_period, '') LIKE ?
        OR d.original_filename LIKE ?
        OR c.company_name LIKE ?
        OR c.if_number LIKE ?
        OR EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND lower(dt.tag) LIKE lower(?)))`
    );
    sqlParams.push(
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM documents d
       INNER JOIN companies c ON c.id = d.company_id
       ${whereSql}`
    )
    .get(...sqlParams) as { total: number };

  const rows = db
    .prepare(
      `${BASE_DOCUMENT_SELECT}
       ${whereSql}
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, pageSize, offset) as Array<any>;

  const total = totalRow.total ?? 0;
  const tagsMap = getTagsMapForDocIds(rows.map((r) => r.id));

  return {
    items: rows.map((r) =>
      mapDocumentRow(r, tagsMap.get(r.id) || [], includeInternalNotes)
    ),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export function listAdminDocuments(
  params: ListDocumentsParams
): ListDocumentsResult {
  return queryDocuments(params, true);
}

export function listClientDocuments(
  companyId: number,
  params: Omit<ListDocumentsParams, 'companyId'>
): ListDocumentsResult {
  return queryDocuments(
    {
      ...params,
      companyId,
      archived: params.archived || 'ACTIVE',
    },
    false
  );
}

export function getAdminDocumentById(documentId: number): DocumentDto {
  const doc = fetchDocumentDtoById(documentId, true);
  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  return doc;
}

export function getClientDocumentById(
  companyId: number,
  documentId: number
): DocumentDto {
  const doc = fetchDocumentDtoById(documentId, false);
  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  if (doc.companyId !== companyId) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }
  return doc;
}

async function queryDocumentsAsync(
  params: ListDocumentsParams,
  includeInternalNotes: boolean,
  queryable?: DbQueryable
): Promise<ListDocumentsResult> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 15)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.companyId && params.companyId > 0) {
    where.push('d.company_id = ?');
    sqlParams.push(params.companyId);
  }

  if (params.category && params.category !== 'ALL') {
    where.push('d.category = ?');
    sqlParams.push(params.category);
  }

  if (params.folderId && params.folderId > 0) {
    where.push('d.folder_id = ?');
    sqlParams.push(params.folderId);
  }

  if (params.year && params.year >= 1990 && params.year <= 2100) {
    where.push('d.year = ?');
    sqlParams.push(params.year);
  }

  if (params.month && params.month >= 1 && params.month <= 12) {
    where.push('d.month = ?');
    sqlParams.push(params.month);
  }

  if (params.accountingPeriod && params.accountingPeriod.trim()) {
    where.push(sqlLowerLike("COALESCE(d.accounting_period, '')"));
    sqlParams.push(`%${params.accountingPeriod.trim()}%`);
  }

  if (params.status && params.status !== 'ALL') {
    where.push('d.document_status = ?');
    sqlParams.push(params.status);
  }

  if (params.sourceOrigin && params.sourceOrigin !== 'ALL') {
    where.push('d.source_origin = ?');
    sqlParams.push(params.sourceOrigin);
  }

  if (params.archived === 'ARCHIVED') {
    where.push('d.is_archived = 1');
  } else if (params.archived === 'ACTIVE') {
    where.push('d.is_archived = 0');
  }

  if (params.tag && params.tag.trim()) {
    where.push(
      `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND LOWER(dt.tag) LIKE LOWER(?))`
    );
    sqlParams.push(`%${params.tag.trim()}%`);
  }

  const dateColExpr = sqlDateOnlyExpr(executor.engine, 'd.created_at');
  const dateParamExpr =
    executor.engine === 'postgres' ? 'CAST(? AS DATE)' : 'date(?)';

  if (params.dateFrom) {
    where.push(`${dateColExpr} >= ${dateParamExpr}`);
    sqlParams.push(params.dateFrom);
  }

  if (params.dateTo) {
    where.push(`${dateColExpr} <= ${dateParamExpr}`);
    sqlParams.push(params.dateTo);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(${sqlLowerLike('d.title')}
        OR ${sqlLowerLike("COALESCE(d.description, '')")}
        OR ${sqlLowerLike("COALESCE(d.accounting_period, '')")}
        OR ${sqlLowerLike('d.original_filename')}
        OR ${sqlLowerLike('c.company_name')}
        OR ${sqlLowerLike('c.if_number')}
        OR EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND LOWER(dt.tag) LIKE LOWER(?)))`
    );
    sqlParams.push(
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = await executor.queryOne<{ total: number }>(
    `SELECT COUNT(*) as total
     FROM documents d
     INNER JOIN companies c ON c.id = d.company_id
     ${whereSql}`,
    sqlParams
  );

  const rows = await executor.queryAll<any>(
    `${BASE_DOCUMENT_SELECT}
     ${whereSql}
     ORDER BY d.created_at DESC, d.id DESC
     LIMIT ? OFFSET ?`,
    [...sqlParams, pageSize, offset]
  );

  const total = Number(totalRow?.total ?? 0);
  const tagsMap = await getTagsMapForDocIdsAsync(
    rows.map((r) => Number(r.id)),
    executor
  );

  const items: DocumentDto[] = [];
  for (const r of rows) {
    items.push(
      await mapDocumentRowAsync(
        r,
        tagsMap.get(Number(r.id)) || [],
        includeInternalNotes,
        executor
      )
    );
  }

  return {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function listAdminDocumentsAsync(
  params: ListDocumentsParams,
  queryable?: DbQueryable
): Promise<ListDocumentsResult> {
  return queryDocumentsAsync(params, true, queryable);
}

export async function listClientDocumentsAsync(
  companyId: number,
  params: Omit<ListDocumentsParams, 'companyId'>,
  queryable?: DbQueryable
): Promise<ListDocumentsResult> {
  return queryDocumentsAsync(
    {
      ...params,
      companyId,
      archived: params.archived || 'ACTIVE',
    },
    false,
    queryable
  );
}

export async function getAdminDocumentByIdAsync(
  documentId: number,
  queryable?: DbQueryable
): Promise<DocumentDto> {
  const doc = await fetchDocumentDtoByIdAsync(documentId, true, queryable);
  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  return doc;
}

export async function getClientDocumentByIdAsync(
  companyId: number,
  documentId: number,
  queryable?: DbQueryable
): Promise<DocumentDto> {
  const doc = await fetchDocumentDtoByIdAsync(documentId, false, queryable);
  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  if (doc.companyId !== companyId) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }
  return doc;
}

// ================= VALIDATION HELPERS FOR LINKS =================

function assertValidLinks(params: {
  companyId: number;
  folderId?: number | null;
  taxDeadlineId?: number | null;
  invoiceId?: number | null;
}): void {
  const db = getDb();
  if (params.folderId) {
    const folder = db
      .prepare('SELECT id, company_id FROM document_folders WHERE id = ?')
      .get(params.folderId) as { id: number; company_id: number } | undefined;
    if (!folder || folder.company_id !== params.companyId) {
      throw new DocumentServiceError(
        'Le dossier sélectionné n’appartient pas à cette entreprise.',
        400
      );
    }
  }
  if (params.taxDeadlineId) {
    const dl = db
      .prepare(
        `SELECT id, company_id, is_global FROM tax_deadlines WHERE id = ?`
      )
      .get(params.taxDeadlineId) as
      | { id: number; company_id: number | null; is_global: number }
      | undefined;
    if (!dl) {
      throw new DocumentServiceError('Échéance fiscale associée introuvable.', 404);
    }
    if (!dl.is_global && dl.company_id !== params.companyId) {
      const linked = db
        .prepare(
          'SELECT 1 FROM tax_deadline_companies WHERE deadline_id = ? AND company_id = ?'
        )
        .get(params.taxDeadlineId, params.companyId);
      if (!linked) {
        throw new DocumentServiceError(
          'Cette échéance fiscale ne concerne pas l’entreprise sélectionnée.',
          400
        );
      }
    }
  }
  if (params.invoiceId) {
    const inv = db
      .prepare('SELECT id, company_id FROM invoices WHERE id = ?')
      .get(params.invoiceId) as { id: number; company_id: number } | undefined;
    if (!inv) {
      throw new DocumentServiceError('Facture associée introuvable.', 404);
    }
    if (inv.company_id !== params.companyId) {
      throw new DocumentServiceError(
        'Cette facture n’appartient pas à l’entreprise sélectionnée.',
        400
      );
    }
  }
}

async function assertValidLinksAsync(
  params: {
    companyId: number;
    folderId?: number | null;
    taxDeadlineId?: number | null;
    invoiceId?: number | null;
  },
  queryable?: DbQueryable
): Promise<void> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  if (params.folderId) {
    const folder = await executor.queryOne<{ id: number; company_id: number }>(
      'SELECT id, company_id FROM document_folders WHERE id = ?',
      [params.folderId]
    );
    if (!folder || Number(folder.company_id) !== params.companyId) {
      throw new DocumentServiceError(
        'Le dossier sélectionné n’appartient pas à cette entreprise.',
        400
      );
    }
  }
  if (params.taxDeadlineId) {
    const dl = await executor.queryOne<{
      id: number;
      company_id: number | null;
      is_global: number;
    }>(`SELECT id, company_id, is_global FROM tax_deadlines WHERE id = ?`, [
      params.taxDeadlineId,
    ]);
    if (!dl) {
      throw new DocumentServiceError('Échéance fiscale associée introuvable.', 404);
    }
    const dlCompanyId =
      dl.company_id !== null && dl.company_id !== undefined
        ? Number(dl.company_id)
        : null;
    if (Number(dl.is_global) !== 1 && dlCompanyId !== params.companyId) {
      const linked = await executor.queryOne<any>(
        'SELECT 1 as ok FROM tax_deadline_companies WHERE deadline_id = ? AND company_id = ?',
        [params.taxDeadlineId, params.companyId]
      );
      if (!linked) {
        throw new DocumentServiceError(
          'Cette échéance fiscale ne concerne pas l’entreprise sélectionnée.',
          400
        );
      }
    }
  }
  if (params.invoiceId) {
    const inv = await executor.queryOne<{ id: number; company_id: number }>(
      'SELECT id, company_id FROM invoices WHERE id = ?',
      [params.invoiceId]
    );
    if (!inv) {
      throw new DocumentServiceError('Facture associée introuvable.', 404);
    }
    if (Number(inv.company_id) !== params.companyId) {
      throw new DocumentServiceError(
        'Cette facture n’appartient pas à l’entreprise sélectionnée.',
        400
      );
    }
  }
}

// ================= UPLOAD / UPDATE / RENAME / MOVE / ARCHIVE =================

export function uploadDocument(params: {
  companyId: number;
  title: string;
  category: string;
  description?: string | null;
  folderId?: number | null;
  year?: number | null;
  month?: number | null;
  accountingPeriod?: string | null;
  taxDeadlineId?: number | null;
  invoiceId?: number | null;
  tags?: string[] | string | null;
  clientComment?: string | null;
  internalNotes?: string | null;
  file: { originalname: string; mimetype: string; buffer: Buffer };
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();

  const company = db
    .prepare(
      'SELECT id, company_name, if_number, is_archived FROM companies WHERE id = ?'
    )
    .get(params.companyId) as
    | { id: number; company_name: string; if_number: string; is_archived: number }
    | undefined;

  if (!company) {
    throw new DocumentServiceError('Entreprise cible introuvable.', 404);
  }

  assertValidLinks({
    companyId: params.companyId,
    folderId: params.folderId ?? null,
    taxDeadlineId: params.taxDeadlineId ?? null,
    invoiceId: params.invoiceId ?? null,
  });

  const inspected = validateAndInspectUpload(params.file);
  const storedFilename = `${crypto.randomUUID()}${inspected.canonicalExt}`;
  const targetPath = resolveSafeDocumentPath(storedFilename);

  fs.writeFileSync(targetPath, params.file.buffer, { mode: 0o640 });

  const cleanCategory = params.category.trim();
  const cleanTitle = params.title.trim();
  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  const now = new Date();
  const targetYear =
    params.year && params.year >= 2000 && params.year <= 2100
      ? Math.floor(params.year)
      : now.getUTCFullYear();
  const targetMonth =
    params.month && params.month >= 1 && params.month <= 12
      ? Math.floor(params.month)
      : now.getUTCMonth() + 1;
  const cleanTags = normalizeTags(params.tags);

  try {
    const docId = db.transaction(() => {
      db.prepare(
        `INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)`
      ).run(cleanCategory);

      db.prepare(
        `INSERT OR IGNORE INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
         VALUES (NULL, ?, 60, 0, 1)`
      ).run(cleanCategory);

      const resolvedFolderId =
        params.folderId ??
        resolveOrCreateAutoFolderForDocument({
          companyId: params.companyId,
          year: targetYear,
          month: targetMonth,
          category: cleanCategory,
          actorId: params.actorId,
        });

      const res = db
        .prepare(
          `INSERT INTO documents (
            company_id, title, category, description, original_filename,
            stored_filename, mime_type, file_size, uploaded_by_admin_id,
            folder_id, year, month, accounting_period, tax_deadline_id, invoice_id,
            source_origin, document_status, client_comment, internal_notes, is_archived
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADMIN', 'Validé', ?, ?, 0)`
        )
        .run(
          params.companyId,
          cleanTitle,
          cleanCategory,
          cleanDesc,
          inspected.safeOriginalName,
          storedFilename,
          inspected.canonicalMime,
          params.file.buffer.length,
          params.actorId,
          resolvedFolderId,
          targetYear,
          targetMonth,
          params.accountingPeriod?.trim() || null,
          params.taxDeadlineId ?? null,
          params.invoiceId ?? null,
          params.clientComment?.trim() || null,
          params.internalNotes?.trim() || null
        );

      const id = Number(res.lastInsertRowid);
      syncDocumentTags(id, cleanTags);

      logDocumentActivity({
        documentId: id,
        companyId: params.companyId,
        action: 'UPLOAD',
        summary: `Ajout du document « ${cleanTitle} » (${cleanCategory})`,
        details: {
          year: targetYear,
          month: targetMonth,
          folderId: resolvedFolderId,
          tags: cleanTags,
        },
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      });

      return id;
    })();

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: 'DOCUMENT_UPLOAD',
      targetType: 'company',
      targetId: params.companyId,
      details: {
        documentId: docId,
        title: cleanTitle,
        category: cleanCategory,
        mimeType: inspected.canonicalMime,
        fileSize: params.file.buffer.length,
      },
      ipAddress: params.ipAddress,
    });

    return fetchDocumentDtoById(docId, true)!;
  } catch (err) {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    throw err;
  }
}

export async function uploadDocumentAsync(params: {
  companyId: number;
  title: string;
  category: string;
  description?: string | null;
  folderId?: number | null;
  year?: number | null;
  month?: number | null;
  accountingPeriod?: string | null;
  taxDeadlineId?: number | null;
  invoiceId?: number | null;
  tags?: string[] | string | null;
  clientComment?: string | null;
  internalNotes?: string | null;
  file: { originalname: string; mimetype: string; buffer: Buffer };
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<DocumentDto> {
  const db = await getAsyncDb();

  const company = await db.queryOne<{
    id: number;
    company_name: string;
    if_number: string;
    is_archived: number;
  }>(
    'SELECT id, company_name, if_number, is_archived FROM companies WHERE id = ?',
    [params.companyId]
  );

  if (!company) {
    throw new DocumentServiceError('Entreprise cible introuvable.', 404);
  }

  await assertValidLinksAsync(
    {
      companyId: params.companyId,
      folderId: params.folderId ?? null,
      taxDeadlineId: params.taxDeadlineId ?? null,
      invoiceId: params.invoiceId ?? null,
    },
    db
  );

  const inspected = validateAndInspectUpload(params.file);
  const storedFilename = `${crypto.randomUUID()}${inspected.canonicalExt}`;
  const targetPath = resolveSafeDocumentPath(storedFilename);

  fs.writeFileSync(targetPath, params.file.buffer, { mode: 0o640 });

  const cleanCategory = params.category.trim();
  const cleanTitle = params.title.trim();
  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  const now = new Date();
  const targetYear =
    params.year && params.year >= 2000 && params.year <= 2100
      ? Math.floor(params.year)
      : now.getUTCFullYear();
  const targetMonth =
    params.month && params.month >= 1 && params.month <= 12
      ? Math.floor(params.month)
      : now.getUTCMonth() + 1;
  const cleanTags = normalizeTags(params.tags);

  try {
    const docId = await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO document_categories (name, is_default)
         VALUES (?, 0)
         ON CONFLICT (name) DO NOTHING`,
        [cleanCategory]
      );

      await tx.execute(
        `INSERT INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
         VALUES (NULL, ?, 60, 0, 1)
         ON CONFLICT DO NOTHING`,
        [cleanCategory]
      );

      const resolvedFolderId =
        params.folderId ??
        (await resolveOrCreateAutoFolderForDocumentAsync(
          {
            companyId: params.companyId,
            year: targetYear,
            month: targetMonth,
            category: cleanCategory,
            actorId: params.actorId,
          },
          tx
        ));

      const res = await tx.execute(
        `INSERT INTO documents (
          company_id, title, category, description, original_filename,
          stored_filename, mime_type, file_size, uploaded_by_admin_id,
          folder_id, year, month, accounting_period, tax_deadline_id, invoice_id,
          source_origin, document_status, client_comment, internal_notes, is_archived
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADMIN', 'Validé', ?, ?, 0)
        RETURNING id`,
        [
          params.companyId,
          cleanTitle,
          cleanCategory,
          cleanDesc,
          inspected.safeOriginalName,
          storedFilename,
          inspected.canonicalMime,
          params.file.buffer.length,
          params.actorId,
          resolvedFolderId,
          targetYear,
          targetMonth,
          params.accountingPeriod?.trim() || null,
          params.taxDeadlineId ?? null,
          params.invoiceId ?? null,
          params.clientComment?.trim() || null,
          params.internalNotes?.trim() || null,
        ]
      );

      const id = Number(res.lastInsertId);
      await syncDocumentTagsAsync(id, cleanTags, tx);

      await logDocumentActivityAsync(
        {
          documentId: id,
          companyId: params.companyId,
          action: 'UPLOAD',
          summary: `Ajout du document « ${cleanTitle} » (${cleanCategory})`,
          details: {
            year: targetYear,
            month: targetMonth,
            folderId: resolvedFolderId,
            tags: cleanTags,
          },
          actorRole: 'ADMIN',
          actorId: params.actorId,
          actorLabel: params.actorLabel,
        },
        tx
      );

      await recordAuditLogAsync(
        {
          actorRole: 'ADMIN',
          actorId: params.actorId,
          actorLabel: params.actorLabel,
          action: 'DOCUMENT_UPLOAD',
          targetType: 'company',
          targetId: params.companyId,
          details: {
            documentId: id,
            title: cleanTitle,
            category: cleanCategory,
            mimeType: inspected.canonicalMime,
            fileSize: params.file.buffer.length,
          },
          ipAddress: params.ipAddress,
        },
        tx
      );

      return id;
    });

    return (await fetchDocumentDtoByIdAsync(docId, true, db))!;
  } catch (err) {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    throw err;
  }
}

export function updateDocumentMetadata(params: {
  documentId: number;
  title: string;
  category: string;
  description?: string | null;
  companyId: number;
  folderId?: number | null;
  year?: number | null;
  month?: number | null;
  accountingPeriod?: string | null;
  taxDeadlineId?: number | null;
  invoiceId?: number | null;
  tags?: string[] | string | null;
  clientComment?: string | null;
  internalNotes?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();

  const existing = db
    .prepare('SELECT * FROM documents WHERE id = ?')
    .get(params.documentId) as any;

  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  const targetCompany = db
    .prepare('SELECT id FROM companies WHERE id = ?')
    .get(params.companyId) as { id: number } | undefined;

  if (!targetCompany) {
    throw new DocumentServiceError('Entreprise cible introuvable.', 404);
  }

  assertValidLinks({
    companyId: params.companyId,
    folderId: params.folderId !== undefined ? params.folderId : null,
    taxDeadlineId:
      params.taxDeadlineId !== undefined ? params.taxDeadlineId : null,
    invoiceId: params.invoiceId !== undefined ? params.invoiceId : null,
  });

  const cleanCategory = params.category.trim();
  const cleanTitle = params.title.trim();
  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  const nextYear =
    params.year !== undefined
      ? params.year
      : existing.year;
  const nextMonth =
    params.month !== undefined
      ? params.month
      : existing.month;

  let nextFolderId = existing.folder_id as number | null;
  if (params.folderId !== undefined) {
    nextFolderId = params.folderId;
  } else if (params.companyId !== existing.company_id) {
    nextFolderId = resolveOrCreateAutoFolderForDocument({
      companyId: params.companyId,
      year: nextYear || new Date().getUTCFullYear(),
      month: nextMonth,
      category: cleanCategory,
      actorId: params.actorId,
    });
  }

  const nextAccountingPeriod =
    params.accountingPeriod !== undefined
      ? params.accountingPeriod?.trim() || null
      : existing.accounting_period;
  const nextDeadlineId =
    params.taxDeadlineId !== undefined
      ? params.taxDeadlineId
      : existing.tax_deadline_id;
  const nextInvoiceId =
    params.invoiceId !== undefined ? params.invoiceId : existing.invoice_id;
  const nextClientComment =
    params.clientComment !== undefined
      ? params.clientComment?.trim() || null
      : existing.client_comment;
  const nextInternalNotes =
    params.internalNotes !== undefined
      ? params.internalNotes?.trim() || null
      : existing.internal_notes;

  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)`
    ).run(cleanCategory);
    db.prepare(
      `INSERT OR IGNORE INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, 60, 0, 1)`
    ).run(cleanCategory);

    db.prepare(
      `UPDATE documents
       SET company_id = ?,
           title = ?,
           category = ?,
           description = ?,
           folder_id = ?,
           year = ?,
           month = ?,
           accounting_period = ?,
           tax_deadline_id = ?,
           invoice_id = ?,
           client_comment = ?,
           internal_notes = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.companyId,
      cleanTitle,
      cleanCategory,
      cleanDesc,
      nextFolderId,
      nextYear,
      nextMonth,
      nextAccountingPeriod,
      nextDeadlineId,
      nextInvoiceId,
      nextClientComment,
      nextInternalNotes,
      params.documentId
    );

    if (params.tags !== undefined) {
      syncDocumentTags(params.documentId, normalizeTags(params.tags));
    }

    logDocumentActivity({
      documentId: params.documentId,
      companyId: params.companyId,
      action: 'METADATA_UPDATE',
      summary: `Mise à jour des métadonnées (« ${cleanTitle} » · ${cleanCategory})`,
      details: {
        title: cleanTitle,
        category: cleanCategory,
        year: nextYear,
        month: nextMonth,
        accountingPeriod: nextAccountingPeriod,
        taxDeadlineId: nextDeadlineId,
        invoiceId: nextInvoiceId,
      },
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
    });
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_UPDATE',
    targetType: 'company',
    targetId: params.companyId,
    details: {
      documentId: params.documentId,
      title: cleanTitle,
      category: cleanCategory,
    },
    ipAddress: params.ipAddress,
  });

  return fetchDocumentDtoById(params.documentId, true)!;
}

export async function updateDocumentMetadataAsync(params: {
  documentId: number;
  title: string;
  category: string;
  description?: string | null;
  companyId: number;
  folderId?: number | null;
  year?: number | null;
  month?: number | null;
  accountingPeriod?: string | null;
  taxDeadlineId?: number | null;
  invoiceId?: number | null;
  tags?: string[] | string | null;
  clientComment?: string | null;
  internalNotes?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<DocumentDto> {
  const db = await getAsyncDb();

  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<any>(
      'SELECT * FROM documents WHERE id = ?',
      [params.documentId]
    );

    if (!existing) {
      throw new DocumentServiceError('Document introuvable.', 404);
    }

    const targetCompany = await tx.queryOne<{ id: number }>(
      'SELECT id FROM companies WHERE id = ?',
      [params.companyId]
    );

    if (!targetCompany) {
      throw new DocumentServiceError('Entreprise cible introuvable.', 404);
    }

    await assertValidLinksAsync(
      {
        companyId: params.companyId,
        folderId: params.folderId !== undefined ? params.folderId : null,
        taxDeadlineId:
          params.taxDeadlineId !== undefined ? params.taxDeadlineId : null,
        invoiceId: params.invoiceId !== undefined ? params.invoiceId : null,
      },
      tx
    );

    const cleanCategory = params.category.trim();
    const cleanTitle = params.title.trim();
    const cleanDesc =
      params.description && params.description.trim().length > 0
        ? params.description.trim()
        : null;

    const nextYear =
      params.year !== undefined
        ? params.year
        : existing.year !== null && existing.year !== undefined
        ? Number(existing.year)
        : null;
    const nextMonth =
      params.month !== undefined
        ? params.month
        : existing.month !== null && existing.month !== undefined
        ? Number(existing.month)
        : null;

    const existingCompanyId = Number(existing.company_id);
    let nextFolderId =
      existing.folder_id !== null && existing.folder_id !== undefined
        ? Number(existing.folder_id)
        : null;
    if (params.folderId !== undefined) {
      nextFolderId = params.folderId;
    } else if (params.companyId !== existingCompanyId) {
      nextFolderId = await resolveOrCreateAutoFolderForDocumentAsync(
        {
          companyId: params.companyId,
          year: nextYear || new Date().getUTCFullYear(),
          month: nextMonth,
          category: cleanCategory,
          actorId: params.actorId,
        },
        tx
      );
    }

    const nextAccountingPeriod =
      params.accountingPeriod !== undefined
        ? params.accountingPeriod?.trim() || null
        : existing.accounting_period;
    const nextDeadlineId =
      params.taxDeadlineId !== undefined
        ? params.taxDeadlineId
        : existing.tax_deadline_id !== null &&
          existing.tax_deadline_id !== undefined
        ? Number(existing.tax_deadline_id)
        : null;
    const nextInvoiceId =
      params.invoiceId !== undefined
        ? params.invoiceId
        : existing.invoice_id !== null && existing.invoice_id !== undefined
        ? Number(existing.invoice_id)
        : null;
    const nextClientComment =
      params.clientComment !== undefined
        ? params.clientComment?.trim() || null
        : existing.client_comment;
    const nextInternalNotes =
      params.internalNotes !== undefined
        ? params.internalNotes?.trim() || null
        : existing.internal_notes;

    await tx.execute(
      `INSERT INTO document_categories (name, is_default)
       VALUES (?, 0)
       ON CONFLICT (name) DO NOTHING`,
      [cleanCategory]
    );
    await tx.execute(
      `INSERT INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, 60, 0, 1)
       ON CONFLICT DO NOTHING`,
      [cleanCategory]
    );

    await tx.execute(
      `UPDATE documents
       SET company_id = ?,
           title = ?,
           category = ?,
           description = ?,
           folder_id = ?,
           year = ?,
           month = ?,
           accounting_period = ?,
           tax_deadline_id = ?,
           invoice_id = ?,
           client_comment = ?,
           internal_notes = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        params.companyId,
        cleanTitle,
        cleanCategory,
        cleanDesc,
        nextFolderId,
        nextYear,
        nextMonth,
        nextAccountingPeriod,
        nextDeadlineId,
        nextInvoiceId,
        nextClientComment,
        nextInternalNotes,
        params.documentId,
      ]
    );

    if (params.tags !== undefined) {
      await syncDocumentTagsAsync(
        params.documentId,
        normalizeTags(params.tags),
        tx
      );
    }

    await logDocumentActivityAsync(
      {
        documentId: params.documentId,
        companyId: params.companyId,
        action: 'METADATA_UPDATE',
        summary: `Mise à jour des métadonnées (« ${cleanTitle} » · ${cleanCategory})`,
        details: {
          title: cleanTitle,
          category: cleanCategory,
          year: nextYear,
          month: nextMonth,
          accountingPeriod: nextAccountingPeriod,
          taxDeadlineId: nextDeadlineId,
          invoiceId: nextInvoiceId,
        },
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DOCUMENT_UPDATE',
        targetType: 'company',
        targetId: params.companyId,
        details: {
          documentId: params.documentId,
          title: cleanTitle,
          category: cleanCategory,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return (await fetchDocumentDtoByIdAsync(params.documentId, true, tx))!;
  });
}

export function renameDocument(params: {
  documentId: number;
  title: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_id, title FROM documents WHERE id = ?')
    .get(params.documentId) as
    | { id: number; company_id: number; title: string }
    | undefined;
  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  const cleanTitle = params.title.trim();
  if (cleanTitle.length < 2 || cleanTitle.length > 180) {
    throw new DocumentServiceError(
      'Le titre du document doit contenir entre 2 et 180 caractères.',
      400
    );
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE documents SET title = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(cleanTitle, params.documentId);

    logDocumentActivity({
      documentId: params.documentId,
      companyId: existing.company_id,
      action: 'RENAME',
      summary: `Document renommé de « ${existing.title} » vers « ${cleanTitle} »`,
      details: { previousTitle: existing.title, newTitle: cleanTitle },
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
    });
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_RENAME',
    targetType: 'document',
    targetId: params.documentId,
    details: { previousTitle: existing.title, newTitle: cleanTitle },
    ipAddress: params.ipAddress,
  });

  return fetchDocumentDtoById(params.documentId, true)!;
}

export async function renameDocumentAsync(params: {
  documentId: number;
  title: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<DocumentDto> {
  const cleanTitle = params.title.trim();
  if (cleanTitle.length < 2 || cleanTitle.length > 180) {
    throw new DocumentServiceError(
      'Le titre du document doit contenir entre 2 et 180 caractères.',
      400
    );
  }

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      title: string;
    }>('SELECT id, company_id, title FROM documents WHERE id = ?', [
      params.documentId,
    ]);
    if (!existing) {
      throw new DocumentServiceError('Document introuvable.', 404);
    }

    const companyId = Number(existing.company_id);

    await tx.execute(
      `UPDATE documents SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [cleanTitle, params.documentId]
    );

    await logDocumentActivityAsync(
      {
        documentId: params.documentId,
        companyId,
        action: 'RENAME',
        summary: `Document renommé de « ${existing.title} » vers « ${cleanTitle} »`,
        details: { previousTitle: existing.title, newTitle: cleanTitle },
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DOCUMENT_RENAME',
        targetType: 'document',
        targetId: params.documentId,
        details: { previousTitle: existing.title, newTitle: cleanTitle },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return (await fetchDocumentDtoByIdAsync(params.documentId, true, tx))!;
  });
}

export function moveDocument(params: {
  documentId: number;
  folderId?: number | null;
  category?: string;
  year?: number | null;
  month?: number | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM documents WHERE id = ?')
    .get(params.documentId) as any;
  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  let targetFolderId =
    params.folderId !== undefined ? params.folderId : existing.folder_id;
  let targetYear = params.year !== undefined ? params.year : existing.year;
  let targetMonth = params.month !== undefined ? params.month : existing.month;
  let targetCategory = params.category?.trim() || existing.category;

  if (targetFolderId) {
    const folder = db
      .prepare('SELECT * FROM document_folders WHERE id = ?')
      .get(targetFolderId) as any;
    if (!folder || folder.company_id !== existing.company_id) {
      throw new DocumentServiceError(
        'Le dossier de destination n’appartient pas à cette entreprise.',
        400
      );
    }
    if (folder.year && params.year === undefined) targetYear = folder.year;
    if (folder.month && params.month === undefined) targetMonth = folder.month;
    if (folder.category_name && !params.category) {
      targetCategory = folder.category_name;
    }
  } else if (params.folderId === null) {
    targetFolderId = null;
  }

  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)`
    ).run(targetCategory);
    db.prepare(
      `INSERT OR IGNORE INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, 60, 0, 1)`
    ).run(targetCategory);

    db.prepare(
      `UPDATE documents
       SET folder_id = ?, category = ?, year = ?, month = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      targetFolderId,
      targetCategory,
      targetYear,
      targetMonth,
      params.documentId
    );

    logDocumentActivity({
      documentId: params.documentId,
      companyId: existing.company_id,
      action: 'MOVE',
      summary: `Classement / déplacement vers ${targetCategory}${targetYear ? ` (${targetYear})` : ''}`,
      details: {
        previousFolderId: existing.folder_id,
        newFolderId: targetFolderId,
        category: targetCategory,
        year: targetYear,
        month: targetMonth,
      },
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
    });
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_MOVE',
    targetType: 'document',
    targetId: params.documentId,
    details: {
      folderId: targetFolderId,
      category: targetCategory,
      year: targetYear,
      month: targetMonth,
    },
    ipAddress: params.ipAddress,
  });

  return fetchDocumentDtoById(params.documentId, true)!;
}

export async function moveDocumentAsync(params: {
  documentId: number;
  folderId?: number | null;
  category?: string;
  year?: number | null;
  month?: number | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<DocumentDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<any>(
      'SELECT * FROM documents WHERE id = ?',
      [params.documentId]
    );
    if (!existing) {
      throw new DocumentServiceError('Document introuvable.', 404);
    }

    const existingCompanyId = Number(existing.company_id);
    const existingFolderId =
      existing.folder_id !== null && existing.folder_id !== undefined
        ? Number(existing.folder_id)
        : null;

    let targetFolderId =
      params.folderId !== undefined ? params.folderId : existingFolderId;
    let targetYear =
      params.year !== undefined
        ? params.year
        : existing.year !== null && existing.year !== undefined
        ? Number(existing.year)
        : null;
    let targetMonth =
      params.month !== undefined
        ? params.month
        : existing.month !== null && existing.month !== undefined
        ? Number(existing.month)
        : null;
    let targetCategory = params.category?.trim() || existing.category;

    if (targetFolderId) {
      const folder = await tx.queryOne<any>(
        'SELECT * FROM document_folders WHERE id = ?',
        [targetFolderId]
      );
      if (!folder || Number(folder.company_id) !== existingCompanyId) {
        throw new DocumentServiceError(
          'Le dossier de destination n’appartient pas à cette entreprise.',
          400
        );
      }
      if (folder.year && params.year === undefined) {
        targetYear = Number(folder.year);
      }
      if (folder.month && params.month === undefined) {
        targetMonth = Number(folder.month);
      }
      if (folder.category_name && !params.category) {
        targetCategory = folder.category_name;
      }
    } else if (params.folderId === null) {
      targetFolderId = null;
    }

    await tx.execute(
      `INSERT INTO document_categories (name, is_default)
       VALUES (?, 0)
       ON CONFLICT (name) DO NOTHING`,
      [targetCategory]
    );
    await tx.execute(
      `INSERT INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, 60, 0, 1)
       ON CONFLICT DO NOTHING`,
      [targetCategory]
    );

    await tx.execute(
      `UPDATE documents
       SET folder_id = ?, category = ?, year = ?, month = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        targetFolderId,
        targetCategory,
        targetYear,
        targetMonth,
        params.documentId,
      ]
    );

    await logDocumentActivityAsync(
      {
        documentId: params.documentId,
        companyId: existingCompanyId,
        action: 'MOVE',
        summary: `Classement / déplacement vers ${targetCategory}${targetYear ? ` (${targetYear})` : ''}`,
        details: {
          previousFolderId: existingFolderId,
          newFolderId: targetFolderId,
          category: targetCategory,
          year: targetYear,
          month: targetMonth,
        },
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DOCUMENT_MOVE',
        targetType: 'document',
        targetId: params.documentId,
        details: {
          folderId: targetFolderId,
          category: targetCategory,
          year: targetYear,
          month: targetMonth,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return (await fetchDocumentDtoByIdAsync(params.documentId, true, tx))!;
  });
}

export function setDocumentArchived(params: {
  documentId: number;
  archived: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, company_id, title, is_archived FROM documents WHERE id = ?')
    .get(params.documentId) as
    | { id: number; company_id: number; title: string; is_archived: number }
    | undefined;
  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE documents
       SET is_archived = ?,
           archived_at = CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END,
           archived_by_admin_id = CASE WHEN ? = 1 THEN ? ELSE NULL END,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.archived ? 1 : 0,
      params.archived ? 1 : 0,
      params.archived ? 1 : 0,
      params.actorId,
      params.documentId
    );

    logDocumentActivity({
      documentId: params.documentId,
      companyId: existing.company_id,
      action: params.archived ? 'ARCHIVE' : 'RESTORE',
      summary: params.archived
        ? `Document « ${existing.title} » archivé`
        : `Document « ${existing.title} » restauré`,
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
    });
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: params.archived ? 'DOCUMENT_ARCHIVE' : 'DOCUMENT_RESTORE',
    targetType: 'document',
    targetId: params.documentId,
    details: { title: existing.title },
    ipAddress: params.ipAddress,
  });

  return fetchDocumentDtoById(params.documentId, true)!;
}

export async function setDocumentArchivedAsync(params: {
  documentId: number;
  archived: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<DocumentDto> {
  const db = await getAsyncDb();
  const archivedFlag = params.archived ? 1 : 0;
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      title: string;
      is_archived: number;
    }>('SELECT id, company_id, title, is_archived FROM documents WHERE id = ?', [
      params.documentId,
    ]);
    if (!existing) {
      throw new DocumentServiceError('Document introuvable.', 404);
    }

    const companyId = Number(existing.company_id);

    await tx.execute(
      `UPDATE documents
       SET is_archived = ?,
           archived_at = CASE WHEN CAST(? AS INTEGER) = 1 THEN CURRENT_TIMESTAMP ELSE NULL END,
           archived_by_admin_id = CASE WHEN CAST(? AS INTEGER) = 1 THEN CAST(? AS INTEGER) ELSE NULL END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        archivedFlag,
        archivedFlag,
        archivedFlag,
        params.actorId,
        params.documentId,
      ]
    );

    await logDocumentActivityAsync(
      {
        documentId: params.documentId,
        companyId,
        action: params.archived ? 'ARCHIVE' : 'RESTORE',
        summary: params.archived
          ? `Document « ${existing.title} » archivé`
          : `Document « ${existing.title} » restauré`,
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: params.archived ? 'DOCUMENT_ARCHIVE' : 'DOCUMENT_RESTORE',
        targetType: 'document',
        targetId: params.documentId,
        details: { title: existing.title },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return (await fetchDocumentDtoByIdAsync(params.documentId, true, tx))!;
  });
}

export function listDocumentActivityHistory(
  documentId: number,
  options?: { isClient?: boolean; companyId?: number }
): DocumentActivityLogDto[] {
  const db = getDb();
  const doc = db
    .prepare('SELECT id, company_id FROM documents WHERE id = ?')
    .get(documentId) as { id: number; company_id: number } | undefined;

  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  if (options?.isClient && doc.company_id !== options.companyId) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }

  const filterInternal = options?.isClient ? 'AND is_internal_only = 0' : '';
  const rows = db
    .prepare(
      `SELECT id, document_id, company_id, action, summary, details_json,
              actor_role, actor_label, created_at
       FROM document_activity_logs
       WHERE document_id = ? ${filterInternal}
       ORDER BY id DESC`
    )
    .all(documentId) as Array<{
    id: number;
    document_id: number;
    company_id: number;
    action: string;
    summary: string;
    details_json: string | null;
    actor_role: string;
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
      documentId: r.document_id,
      companyId: r.company_id,
      action: r.action,
      summary: r.summary,
      details,
      actorRole: r.actor_role,
      actorLabel: r.actor_label,
      createdAt: r.created_at,
    };
  });
}

export async function listDocumentActivityHistoryAsync(
  documentId: number,
  options?: { isClient?: boolean; companyId?: number },
  queryable?: DbQueryable
): Promise<DocumentActivityLogDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const doc = await executor.queryOne<{ id: number; company_id: number }>(
    'SELECT id, company_id FROM documents WHERE id = ?',
    [documentId]
  );

  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  if (options?.isClient && Number(doc.company_id) !== options.companyId) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }

  const filterInternal = options?.isClient ? 'AND is_internal_only = 0' : '';
  const rows = await executor.queryAll<{
    id: number;
    document_id: number;
    company_id: number;
    action: string;
    summary: string;
    details_json: string | null;
    actor_role: string;
    actor_label: string;
    created_at: string;
  }>(
    `SELECT id, document_id, company_id, action, summary, details_json,
            actor_role, actor_label, created_at
     FROM document_activity_logs
     WHERE document_id = ? ${filterInternal}
     ORDER BY id DESC`,
    [documentId]
  );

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
      id: Number(r.id),
      documentId: Number(r.document_id),
      companyId: Number(r.company_id),
      action: r.action,
      summary: r.summary,
      details,
      actorRole: r.actor_role,
      actorLabel: r.actor_label,
      createdAt: r.created_at,
    };
  });
}

export function deleteDocument(params: {
  documentId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare(
      'SELECT id, company_id, title, stored_filename FROM documents WHERE id = ?'
    )
    .get(params.documentId) as
    | {
        id: number;
        company_id: number;
        title: string;
        stored_filename: string;
      }
    | undefined;

  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  const safePath = resolveSafeDocumentPath(existing.stored_filename);

  db.transaction(() => {
    db.prepare('DELETE FROM documents WHERE id = ?').run(params.documentId);
  })();

  if (fs.existsSync(safePath)) {
    fs.unlinkSync(safePath);
  }

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_DELETE',
    targetType: 'company',
    targetId: existing.company_id,
    details: { documentId: existing.id, title: existing.title },
    ipAddress: params.ipAddress,
  });
}

export async function deleteDocumentAsync(params: {
  documentId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  const deletedInfo = await db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      title: string;
      stored_filename: string;
    }>(
      'SELECT id, company_id, title, stored_filename FROM documents WHERE id = ?',
      [params.documentId]
    );

    if (!existing) {
      throw new DocumentServiceError('Document introuvable.', 404);
    }

    const safePath = resolveSafeDocumentPath(existing.stored_filename);
    const existingId = Number(existing.id);
    const companyId = Number(existing.company_id);

    await tx.execute('DELETE FROM documents WHERE id = ?', [params.documentId]);

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'DOCUMENT_DELETE',
        targetType: 'company',
        targetId: companyId,
        details: { documentId: existingId, title: existing.title },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return { safePath };
  });

  if (fs.existsSync(deletedInfo.safePath)) {
    fs.unlinkSync(deletedInfo.safePath);
  }
}

export function deleteClientDraftOrRejectedDocument(params: {
  companyId: number;
  documentId: number;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, company_id, title, stored_filename, source_origin, document_status
       FROM documents WHERE id = ?`
    )
    .get(params.documentId) as
    | {
        id: number;
        company_id: number;
        title: string;
        stored_filename: string;
        source_origin: string;
        document_status: string;
      }
    | undefined;

  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }
  if (existing.company_id !== params.companyId) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }
  if (existing.source_origin !== 'CLIENT') {
    throw new DocumentServiceError(
      'Action interdite : vous ne pouvez pas supprimer un document déposé par le cabinet.',
      403
    );
  }
  if (existing.document_status === 'Validé') {
    throw new DocumentServiceError(
      'Action interdite : un document validé par le cabinet ne peut pas être supprimé sans autorisation.',
      403
    );
  }

  const safePath = resolveSafeDocumentPath(existing.stored_filename);

  db.transaction(() => {
    db.prepare('DELETE FROM documents WHERE id = ?').run(params.documentId);
  })();

  if (fs.existsSync(safePath)) {
    fs.unlinkSync(safePath);
  }

  recordAuditLog({
    actorRole: 'CLIENT',
    actorId: params.companyId,
    actorLabel: params.actorLabel,
    action: 'CLIENT_DOCUMENT_DELETE',
    targetType: 'company',
    targetId: params.companyId,
    details: { documentId: existing.id, title: existing.title },
    ipAddress: params.ipAddress,
  });
}

export async function deleteClientDraftOrRejectedDocumentAsync(params: {
  companyId: number;
  documentId: number;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  const deletedInfo = await db.transaction(async (tx) => {
    const existing = await tx.queryOne<{
      id: number;
      company_id: number;
      title: string;
      stored_filename: string;
      source_origin: string;
      document_status: string;
    }>(
      `SELECT id, company_id, title, stored_filename, source_origin, document_status
       FROM documents WHERE id = ?`,
      [params.documentId]
    );

    if (!existing) {
      throw new DocumentServiceError('Document introuvable.', 404);
    }
    if (Number(existing.company_id) !== params.companyId) {
      throw new DocumentServiceError(
        'Accès refusé : ce document appartient à une autre entreprise.',
        403
      );
    }
    if (existing.source_origin !== 'CLIENT') {
      throw new DocumentServiceError(
        'Action interdite : vous ne pouvez pas supprimer un document déposé par le cabinet.',
        403
      );
    }
    if (existing.document_status === 'Validé') {
      throw new DocumentServiceError(
        'Action interdite : un document validé par le cabinet ne peut pas être supprimé sans autorisation.',
        403
      );
    }

    const safePath = resolveSafeDocumentPath(existing.stored_filename);
    const existingId = Number(existing.id);

    await tx.execute('DELETE FROM documents WHERE id = ?', [params.documentId]);

    await recordAuditLogAsync(
      {
        actorRole: 'CLIENT',
        actorId: params.companyId,
        actorLabel: params.actorLabel,
        action: 'CLIENT_DOCUMENT_DELETE',
        targetType: 'company',
        targetId: params.companyId,
        details: { documentId: existingId, title: existing.title },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return { safePath };
  });

  if (fs.existsSync(deletedInfo.safePath)) {
    fs.unlinkSync(deletedInfo.safePath);
  }
}

export function getDocumentForDownload(params: {
  documentId: number;
  requiredCompanyId?: number;
  actorRole?: 'ADMIN' | 'CLIENT';
  actorId?: number | null;
  actorLabel?: string;
  ipAddress?: string | null;
}): {
  filePath: string;
  mimeType: string;
  originalFilename: string;
  fileSize: number;
} {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, company_id, original_filename, stored_filename, mime_type, file_size
       FROM documents
       WHERE id = ?`
    )
    .get(params.documentId) as
    | {
        id: number;
        company_id: number;
        original_filename: string;
        stored_filename: string;
        mime_type: string;
        file_size: number;
      }
    | undefined;

  if (!row) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  if (
    params.requiredCompanyId !== undefined &&
    row.company_id !== params.requiredCompanyId
  ) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }

  const safePath = resolveSafeDocumentPath(row.stored_filename);
  if (!fs.existsSync(safePath)) {
    throw new DocumentServiceError(
      'Fichier physique introuvable sur le serveur.',
      404
    );
  }

  return {
    filePath: safePath,
    mimeType: row.mime_type,
    originalFilename: row.original_filename,
    fileSize: row.file_size,
  };
}

export async function getDocumentForDownloadAsync(params: {
  documentId: number;
  requiredCompanyId?: number;
  actorRole?: 'ADMIN' | 'CLIENT';
  actorId?: number | null;
  actorLabel?: string;
  ipAddress?: string | null;
}): Promise<{
  filePath: string;
  mimeType: string;
  originalFilename: string;
  fileSize: number;
}> {
  const db = await getAsyncDb();
  const row = await db.queryOne<{
    id: number;
    company_id: number;
    original_filename: string;
    stored_filename: string;
    mime_type: string;
    file_size: number | string;
  }>(
    `SELECT id, company_id, original_filename, stored_filename, mime_type, file_size
     FROM documents
     WHERE id = ?`,
    [params.documentId]
  );

  if (!row) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  if (
    params.requiredCompanyId !== undefined &&
    Number(row.company_id) !== params.requiredCompanyId
  ) {
    throw new DocumentServiceError(
      'Accès refusé : ce document appartient à une autre entreprise.',
      403
    );
  }

  const safePath = resolveSafeDocumentPath(row.stored_filename);
  if (!fs.existsSync(safePath)) {
    throw new DocumentServiceError(
      'Fichier physique introuvable sur le serveur.',
      404
    );
  }

  return {
    filePath: safePath,
    mimeType: row.mime_type,
    originalFilename: row.original_filename,
    fileSize: Number(row.file_size),
  };
}
