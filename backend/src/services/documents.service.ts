import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAppConfig } from '../config/env.ts';
import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';
import { createNotification } from './notifications.service.ts';

export class DocumentServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DocumentServiceError';
    this.statusCode = statusCode;
  }
}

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
  uploadedByRole: 'ADMIN' | 'CLIENT';
  uploadedByCompanyId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListDocumentsParams {
  companyId?: number;
  category?: string;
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
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
      'Format de fichier non autorisé. Formats acceptés : PDF, JPG, JPEG, PNG.',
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
      'Le contenu réel du fichier ne correspond pas au format déclaré (PDF, JPG ou PNG).',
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

function mapDocumentRow(row: {
  id: number;
  company_id: number;
  company_name: string;
  if_number: string;
  title: string;
  category: string;
  description: string | null;
  original_filename: string;
  mime_type: string;
  file_size: number;
  uploaded_by_admin_id: number | null;
  uploaded_by_role?: 'ADMIN' | 'CLIENT' | null;
  uploaded_by_company_id?: number | null;
  created_at: string;
  updated_at: string;
}): DocumentDto {
  return {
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
    uploadedByRole: row.uploaded_by_role === 'CLIENT' ? 'CLIENT' : 'ADMIN',
    uploadedByCompanyId: row.uploaded_by_company_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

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

export function listAdminDocuments(
  params: ListDocumentsParams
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
      `(d.title LIKE ? OR COALESCE(d.description, '') LIKE ? OR d.original_filename LIKE ? OR c.company_name LIKE ? OR c.if_number LIKE ?)`
    );
    sqlParams.push(pattern, pattern, pattern, pattern, pattern);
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
      `SELECT d.id, d.company_id, c.company_name, c.if_number, d.title, d.category,
              d.description, d.original_filename, d.mime_type, d.file_size,
              d.uploaded_by_admin_id, d.uploaded_by_role, d.uploaded_by_company_id,
              d.created_at, d.updated_at
       FROM documents d
       INNER JOIN companies c ON c.id = d.company_id
       ${whereSql}
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, pageSize, offset) as Array<any>;

  const total = totalRow.total ?? 0;

  return {
    items: rows.map(mapDocumentRow),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export function listClientDocuments(
  companyId: number,
  params: Omit<ListDocumentsParams, 'companyId'>
): ListDocumentsResult {
  return listAdminDocuments({
    ...params,
    companyId,
  });
}

export function uploadDocument(params: {
  companyId: number;
  title: string;
  category: string;
  description?: string | null;
  file: { originalname: string; mimetype: string; buffer: Buffer };
  uploaderRole?: 'ADMIN' | 'CLIENT';
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();
  const uploaderRole: 'ADMIN' | 'CLIENT' =
    params.uploaderRole === 'CLIENT' ? 'CLIENT' : 'ADMIN';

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

  if (uploaderRole === 'CLIENT' && company.is_archived === 1) {
    throw new DocumentServiceError(
      'Compte entreprise archivé. Téléversement impossible.',
      403
    );
  }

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

  try {
    const docId = db.transaction(() => {
      db.prepare(
        `INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)`
      ).run(cleanCategory);

      const res = db
        .prepare(
          `INSERT INTO documents (
            company_id, title, category, description, original_filename,
            stored_filename, mime_type, file_size,
            uploaded_by_admin_id, uploaded_by_role, uploaded_by_company_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          uploaderRole === 'ADMIN' ? params.actorId : null,
          uploaderRole,
          uploaderRole === 'CLIENT' ? params.companyId : null
        );

      const insertedId = Number(res.lastInsertRowid);

      if (uploaderRole === 'CLIENT') {
        createNotification({
          recipientRole: 'ADMIN',
          companyId: params.companyId,
          eventType: 'DOCUMENT_UPLOADED',
          entityType: 'DOCUMENT',
          entityId: insertedId,
          severity: 'INFO',
          title: `Document client déposé : ${cleanTitle}`,
          message: `${company.company_name} a déposé le document « ${cleanTitle} » (${cleanCategory}).`,
        });

        createNotification({
          recipientRole: 'CLIENT',
          companyId: params.companyId,
          eventType: 'DOCUMENT_UPLOADED',
          entityType: 'DOCUMENT',
          entityId: insertedId,
          severity: 'INFO',
          title: `Document transmis : ${cleanTitle}`,
          message: `Votre document « ${cleanTitle} » (${cleanCategory}) a bien été enregistré et transmis au cabinet.`,
        });
      } else {
        createNotification({
          recipientRole: 'CLIENT',
          companyId: params.companyId,
          eventType: 'DOCUMENT_UPLOADED',
          entityType: 'DOCUMENT',
          entityId: insertedId,
          severity: 'INFO',
          title: `Nouveau document disponible : ${cleanTitle}`,
          message: `Le cabinet a mis à disposition le document « ${cleanTitle} » (${cleanCategory}).`,
        });
      }

      return insertedId;
    })();

    recordAuditLog({
      actorRole: uploaderRole,
      actorId: uploaderRole === 'ADMIN' ? params.actorId : params.companyId,
      actorLabel: params.actorLabel,
      action:
        uploaderRole === 'CLIENT' ? 'CLIENT_DOCUMENT_UPLOAD' : 'DOCUMENT_UPLOAD',
      targetType: 'company',
      targetId: params.companyId,
      details: {
        documentId: docId,
        title: cleanTitle,
        category: cleanCategory,
        mimeType: inspected.canonicalMime,
        fileSize: params.file.buffer.length,
        uploadedByRole: uploaderRole,
      },
      ipAddress: params.ipAddress,
    });

    const row = db
      .prepare(
        `SELECT d.id, d.company_id, c.company_name, c.if_number, d.title, d.category,
                d.description, d.original_filename, d.mime_type, d.file_size,
                d.uploaded_by_admin_id, d.uploaded_by_role, d.uploaded_by_company_id,
                d.created_at, d.updated_at
         FROM documents d
         INNER JOIN companies c ON c.id = d.company_id
         WHERE d.id = ?`
      )
      .get(docId) as any;

    return mapDocumentRow(row);
  } catch (err) {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    throw err;
  }
}

export function uploadClientDocument(params: {
  companyId: number;
  title: string;
  category: string;
  description?: string | null;
  file: { originalname: string; mimetype: string; buffer: Buffer };
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  return uploadDocument({
    ...params,
    uploaderRole: 'CLIENT',
    actorId: null,
  });
}

export function updateDocumentMetadata(params: {
  documentId: number;
  title: string;
  category: string;
  description?: string | null;
  companyId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();

  const existing = db
    .prepare('SELECT id, company_id FROM documents WHERE id = ?')
    .get(params.documentId) as { id: number; company_id: number } | undefined;

  if (!existing) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  const targetCompany = db
    .prepare('SELECT id FROM companies WHERE id = ?')
    .get(params.companyId) as { id: number } | undefined;

  if (!targetCompany) {
    throw new DocumentServiceError('Entreprise cible introuvable.', 404);
  }

  const cleanCategory = params.category.trim();
  const cleanTitle = params.title.trim();
  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)`
    ).run(cleanCategory);

    db.prepare(
      `UPDATE documents
       SET company_id = ?,
           title = ?,
           category = ?,
           description = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.companyId,
      cleanTitle,
      cleanCategory,
      cleanDesc,
      params.documentId
    );
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_UPDATE',
    targetType: 'company',
    targetId: params.companyId,
    details: { documentId: params.documentId, title: cleanTitle, category: cleanCategory },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(
      `SELECT d.id, d.company_id, c.company_name, c.if_number, d.title, d.category,
              d.description, d.original_filename, d.mime_type, d.file_size,
              d.uploaded_by_admin_id, d.uploaded_by_role, d.uploaded_by_company_id,
              d.created_at, d.updated_at
       FROM documents d
       INNER JOIN companies c ON c.id = d.company_id
       WHERE d.id = ?`
    )
    .get(params.documentId) as any;

  return mapDocumentRow(row);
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

export function getDocumentForDownload(params: {
  documentId: number;
  requiredCompanyId?: number;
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
