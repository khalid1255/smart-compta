import crypto from 'node:crypto';
import fs from 'node:fs';
import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';
import {
  type DocumentLifecycleStatus,
  DocumentServiceError,
  fetchDocumentDtoById,
  logDocumentActivity,
  normalizeTags,
  resolveSafeDocumentPath,
  syncDocumentTags,
  validateAndInspectUpload,
  type DocumentDto,
} from './documents.service.ts';
import {
  buildFolderPathLabel,
  resolveOrCreateAutoFolderForDocument,
} from './documentFolders.service.ts';
import { createNotification } from './notifications.service.ts';

export type DocumentRequestStatus =
  | 'En attente'
  | 'Document transmis'
  | 'En vérification'
  | 'Accepté'
  | 'Refusé'
  | 'En retard'
  | 'Annulé';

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

export interface ManualReminderPayload {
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
  recentDocuments: DocumentDto[];
  recentSubmissions: DocumentSubmissionDto[];
  companySummaries: CompanyGedSummaryDto[];
}

export function getCasablancaTodayIso(referenceDate = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(referenceDate);
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const from = new Date(`${fromIso}T00:00:00Z`).getTime();
  const to = new Date(`${toIso}T00:00:00Z`).getTime();
  return Math.round((to - from) / (1000 * 60 * 60 * 24));
}

function buildManualRequestReminderPayload(reqRow: {
  companyName: string;
  title: string;
  category: string;
  periodLabel: string | null;
  dueDate: string | null;
  adminComment: string | null;
}): ManualReminderPayload {
  const periodPart = reqRow.periodLabel ? ` (${reqRow.periodLabel})` : '';
  const duePart = reqRow.dueDate ? ` avant le ${reqRow.dueDate}` : '';
  const emailSubject = `SMART COMPTA — Demande de pièce : ${reqRow.title}${periodPart}`;
  const emailBody = [
    `Bonjour ${reqRow.companyName},`,
    '',
    `Dans le cadre de votre suivi comptable et fiscal, merci de nous transmettre via votre espace SMART COMPTA la pièce suivante :`,
    `- Intitulé : ${reqRow.title}`,
    `- Catégorie : ${reqRow.category}${periodPart}`,
    reqRow.dueDate ? `- Échéance souhaitée : ${reqRow.dueDate}` : null,
    reqRow.adminComment ? `- Précisions : ${reqRow.adminComment}` : null,
    '',
    `Vous pouvez déposer le document directement dans l'onglet « Mes demandes de documents ».`,
    '',
    `Cordialement,`,
    `Cabinet SMART COMPTA`,
  ]
    .filter(Boolean)
    .join('\n');

  const whatsappText = `Bonjour ${reqRow.companyName}, merci de transmettre sur SMART COMPTA : "${reqRow.title}" (${reqRow.category}${periodPart})${duePart}.`;

  return {
    emailSubject,
    emailBody,
    whatsappText,
    externalDeliveryConfigured: false,
  };
}

function buildManualReviewReminderPayload(params: {
  companyName: string;
  documentTitle: string;
  status: DocumentLifecycleStatus;
  adminComment: string | null;
}): ManualReminderPayload {
  const emailSubject = `SMART COMPTA — Suivi de votre document : ${params.documentTitle} (${params.status})`;
  const emailBody = [
    `Bonjour ${params.companyName},`,
    '',
    `Le statut de votre document « ${params.documentTitle} » a été mis à jour : ${params.status}.`,
    params.adminComment ? `Commentaire du cabinet : ${params.adminComment}` : null,
    '',
    `Consultez votre espace client SMART COMPTA pour plus de détails.`,
    '',
    `Cordialement,`,
    `Cabinet SMART COMPTA`,
  ]
    .filter(Boolean)
    .join('\n');

  const whatsappText = `SMART COMPTA (${params.companyName}) : Votre document "${params.documentTitle}" est passé au statut "${params.status}".${
    params.adminComment ? ` Note : ${params.adminComment}` : ''
  }`;

  return {
    emailSubject,
    emailBody,
    whatsappText,
    externalDeliveryConfigured: false,
  };
}

// ================= CLIENT SUBMISSIONS =================

export function submitClientDocuments(params: {
  companyId: number;
  title?: string | null;
  category: string;
  description?: string | null;
  periodLabel?: string | null;
  year?: number | null;
  month?: number | null;
  folderId?: number | null;
  requestId?: number | null;
  tags?: string[] | string | null;
  files: Array<{ originalname: string; mimetype: string; buffer: Buffer }>;
  actorLabel: string;
  ipAddress: string | null;
}): {
  documents: DocumentDto[];
  submissions: DocumentSubmissionDto[];
  batchKey: string;
} {
  const db = getDb();

  if (!params.files || params.files.length === 0) {
    throw new DocumentServiceError(
      'Veuillez joindre au moins un fichier (PDF, JPG, JPEG, PNG, DOCX ou XLSX).',
      400
    );
  }
  if (params.files.length > 10) {
    throw new DocumentServiceError(
      'Vous pouvez transmettre au maximum 10 fichiers par envoi.',
      400
    );
  }

  const company = db
    .prepare(
      'SELECT id, company_name, status, is_archived FROM companies WHERE id = ?'
    )
    .get(params.companyId) as
    | {
        id: number;
        company_name: string;
        status: string;
        is_archived: number;
      }
    | undefined;

  if (!company || company.is_archived === 1) {
    throw new DocumentServiceError('Compte entreprise introuvable.', 404);
  }
  if (company.status !== 'ACTIVE') {
    throw new DocumentServiceError(
      'Votre compte entreprise est suspendu. Transmission impossible.',
      403
    );
  }

  let linkedRequest: { id: number; company_id: number; status: string; title: string } | undefined;
  if (params.requestId) {
    linkedRequest = db
      .prepare('SELECT id, company_id, status, title FROM document_requests WHERE id = ?')
      .get(params.requestId) as
      | { id: number; company_id: number; status: string; title: string }
      | undefined;
    if (!linkedRequest) {
      throw new DocumentServiceError(
        'Demande de document introuvable.',
        404
      );
    }
    if (linkedRequest.company_id !== params.companyId) {
      throw new DocumentServiceError(
        'Accès refusé : cette demande appartient à une autre entreprise.',
        403
      );
    }
    if (linkedRequest.status === 'Annulé') {
      throw new DocumentServiceError(
        'Cette demande de document a été annulée par le cabinet.',
        400
      );
    }
  }

  if (params.folderId) {
    const folder = db
      .prepare('SELECT id, company_id FROM document_folders WHERE id = ?')
      .get(params.folderId) as { id: number; company_id: number } | undefined;
    if (!folder || folder.company_id !== params.companyId) {
      throw new DocumentServiceError(
        'Le dossier sélectionné n’appartient pas à votre entreprise.',
        403
      );
    }
  }

  // Validate all uploaded buffers before writing any file on disk
  const inspectedFiles = params.files.map((file) => ({
    file,
    inspected: validateAndInspectUpload(file),
    storedFilename: `${crypto.randomUUID()}${validateAndInspectUpload(file).canonicalExt}`,
  }));

  const writtenPaths: string[] = [];
  const cleanCategory = params.category.trim();
  const cleanDesc = params.description?.trim() || null;
  const cleanPeriod = params.periodLabel?.trim() || null;
  const cleanTags = normalizeTags(params.tags);
  const batchKey = crypto.randomUUID();

  const now = new Date();
  const targetYear =
    params.year && params.year >= 2000 && params.year <= 2100
      ? Math.floor(params.year)
      : now.getUTCFullYear();
  const targetMonth =
    params.month && params.month >= 1 && params.month <= 12
      ? Math.floor(params.month)
      : now.getUTCMonth() + 1;

  try {
    for (const item of inspectedFiles) {
      const targetPath = resolveSafeDocumentPath(item.storedFilename);
      fs.writeFileSync(targetPath, item.file.buffer, { mode: 0o640 });
      writtenPaths.push(targetPath);
    }

    const createdIds = db.transaction(() => {
      db.prepare(
        'INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)'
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
          actorId: null,
        });

      const docIds: number[] = [];
      const subIds: number[] = [];

      inspectedFiles.forEach((item, index) => {
        const baseNameNoExt = item.inspected.safeOriginalName.replace(
          /\.[^.]+$/,
          ''
        );
        const docTitle =
          params.title && params.title.trim().length >= 2
            ? inspectedFiles.length > 1
              ? `${params.title.trim()} (${index + 1})`
              : params.title.trim()
            : baseNameNoExt || 'Document transmis';

        const docRes = db
          .prepare(
            `INSERT INTO documents (
              company_id, title, category, description, original_filename,
              stored_filename, mime_type, file_size, uploaded_by_admin_id,
              folder_id, year, month, accounting_period,
              source_origin, document_status, uploaded_by_client_company_id, is_archived
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'CLIENT', 'Envoyé', ?, 0)`
          )
          .run(
            params.companyId,
            docTitle,
            cleanCategory,
            cleanDesc,
            item.inspected.safeOriginalName,
            item.storedFilename,
            item.inspected.canonicalMime,
            item.file.buffer.length,
            resolvedFolderId,
            targetYear,
            targetMonth,
            cleanPeriod,
            params.companyId
          );
        const docId = Number(docRes.lastInsertRowid);
        syncDocumentTags(docId, cleanTags);

        const subRes = db
          .prepare(
            `INSERT INTO document_submissions (
              document_id, company_id, request_id, submission_batch_key,
              category, period_label, client_description, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Envoyé')`
          )
          .run(
            docId,
            params.companyId,
            linkedRequest?.id ?? null,
            batchKey,
            cleanCategory,
            cleanPeriod,
            cleanDesc
          );
        const subId = Number(subRes.lastInsertRowid);

        db.prepare(
          `INSERT INTO document_submission_history (
            submission_id, document_id, company_id, previous_status, new_status,
            comment, actor_role, actor_id, actor_label
          ) VALUES (?, ?, ?, NULL, 'Envoyé', ?, 'CLIENT', ?, ?)`
        ).run(
          subId,
          docId,
          params.companyId,
          cleanDesc || 'Document transmis par le client',
          params.companyId,
          params.actorLabel
        );

        logDocumentActivity({
          documentId: docId,
          companyId: params.companyId,
          action: 'CLIENT_UPLOAD',
          summary: `Document transmis par l'entreprise (« ${docTitle} » · ${cleanCategory})`,
          details: {
            submissionId: subId,
            requestId: linkedRequest?.id ?? null,
            periodLabel: cleanPeriod,
          },
          actorRole: 'CLIENT',
          actorId: params.companyId,
          actorLabel: params.actorLabel,
        });

        docIds.push(docId);
        subIds.push(subId);
      });

      if (linkedRequest) {
        db.prepare(
          `UPDATE document_requests
           SET status = 'Document transmis',
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(linkedRequest.id);
      }

      createNotification({
        recipientRole: 'ADMIN',
        companyId: params.companyId,
        documentId: docIds[0],
        submissionId: subIds[0],
        requestId: linkedRequest?.id ?? null,
        notificationType: 'CLIENT_DOCUMENT_SUBMITTED',
        eventKey: `client_sub_${batchKey}`,
        severity: 'INFO',
        title: `Nouveau document reçu — ${company.company_name}`,
        message: `${docIds.length} document${docIds.length > 1 ? 's' : ''} transmis (${cleanCategory}${cleanPeriod ? ` · ${cleanPeriod}` : ''})${linkedRequest ? ` en réponse à « ${linkedRequest.title} »` : ''}.`,
      });

      return { docIds, subIds };
    })();

    recordAuditLog({
      actorRole: 'CLIENT',
      actorId: params.companyId,
      actorLabel: params.actorLabel,
      action: 'CLIENT_DOCUMENT_SUBMIT',
      targetType: 'company',
      targetId: params.companyId,
      details: {
        batchKey,
        documentIds: createdIds.docIds,
        submissionIds: createdIds.subIds,
        category: cleanCategory,
        requestId: linkedRequest?.id ?? null,
      },
      ipAddress: params.ipAddress,
    });

    const documents = createdIds.docIds.map((id) => fetchDocumentDtoById(id, false)!);
    const submissions = createdIds.subIds.map((id) =>
      getSubmissionByIdInternal(id, false)!
    );

    return { documents, submissions, batchKey };
  } catch (err) {
    for (const p of writtenPaths) {
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
      }
    }
    throw err;
  }
}

function getSubmissionHistoryMap(submissionIds: number[]): Map<
  number,
  DocumentSubmissionHistoryDto[]
> {
  const map = new Map<number, DocumentSubmissionHistoryDto[]>();
  if (submissionIds.length === 0) return map;
  const db = getDb();
  const placeholders = submissionIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, submission_id, previous_status, new_status, comment, actor_role, actor_label, created_at
       FROM document_submission_history
       WHERE submission_id IN (${placeholders})
       ORDER BY id DESC`
    )
    .all(...submissionIds) as Array<{
    id: number;
    submission_id: number;
    previous_status: string | null;
    new_status: string;
    comment: string | null;
    actor_role: string;
    actor_label: string;
    created_at: string;
  }>;

  for (const r of rows) {
    const list = map.get(r.submission_id) || [];
    list.push({
      id: r.id,
      submissionId: r.submission_id,
      previousStatus: r.previous_status,
      newStatus: r.new_status,
      comment: r.comment,
      actorRole: r.actor_role,
      actorLabel: r.actor_label,
      createdAt: r.created_at,
    });
    map.set(r.submission_id, list);
  }
  return map;
}

const SUBMISSION_SELECT = `
  SELECT s.id, s.document_id, s.company_id, c.company_name, c.if_number,
         s.request_id, dr.title as request_title, s.submission_batch_key,
         d.title, d.original_filename, d.mime_type, d.file_size, d.folder_id,
         s.category, s.period_label, s.client_description, s.status,
         s.admin_comment, s.internal_notes, s.reviewed_by_admin_id, s.reviewed_at,
         s.created_at, s.updated_at
  FROM document_submissions s
  INNER JOIN documents d ON d.id = s.document_id
  INNER JOIN companies c ON c.id = s.company_id
  LEFT JOIN document_requests dr ON dr.id = s.request_id
`;

function mapSubmissionRow(
  r: any,
  history: DocumentSubmissionHistoryDto[],
  includeInternalNotes: boolean
): DocumentSubmissionDto {
  const dto: DocumentSubmissionDto = {
    id: r.id,
    documentId: r.document_id,
    companyId: r.company_id,
    companyName: r.company_name,
    companyIf: r.if_number,
    requestId: r.request_id ?? null,
    requestTitle: r.request_title ?? null,
    submissionBatchKey: r.submission_batch_key ?? null,
    title: r.title,
    originalFilename: r.original_filename,
    mimeType: r.mime_type,
    fileSize: r.file_size,
    folderPath: buildFolderPathLabel(r.folder_id ?? null, r.company_id),
    category: r.category,
    periodLabel: r.period_label ?? null,
    clientDescription: r.client_description ?? null,
    status: r.status as DocumentLifecycleStatus,
    adminComment: r.admin_comment ?? null,
    reviewedByAdminId: r.reviewed_by_admin_id ?? null,
    reviewedAt: r.reviewed_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    history,
  };
  if (includeInternalNotes) {
    dto.internalNotes = r.internal_notes ?? null;
  }
  return dto;
}

function getSubmissionByIdInternal(
  submissionId: number,
  includeInternalNotes: boolean
): DocumentSubmissionDto | null {
  const db = getDb();
  const row = db
    .prepare(`${SUBMISSION_SELECT} WHERE s.id = ?`)
    .get(submissionId) as any;
  if (!row) return null;
  const histMap = getSubmissionHistoryMap([submissionId]);
  return mapSubmissionRow(
    row,
    histMap.get(submissionId) || [],
    includeInternalNotes
  );
}

export function listAdminSubmissions(params?: {
  companyId?: number;
  status?: string;
  category?: string;
  search?: string;
  limit?: number;
}): DocumentSubmissionDto[] {
  const db = getDb();
  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params?.companyId && params.companyId > 0) {
    where.push('s.company_id = ?');
    sqlParams.push(params.companyId);
  }
  if (params?.status && params.status !== 'ALL') {
    where.push('s.status = ?');
    sqlParams.push(params.status);
  }
  if (params?.category && params.category !== 'ALL') {
    where.push('s.category = ?');
    sqlParams.push(params.category);
  }
  if (params?.search?.trim()) {
    const p = `%${params.search.trim()}%`;
    where.push(
      `(d.title LIKE ? OR d.original_filename LIKE ? OR c.company_name LIKE ? OR COALESCE(s.period_label, '') LIKE ?)`
    );
    sqlParams.push(p, p, p, p);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(1, params?.limit || 100), 200);

  const rows = db
    .prepare(
      `${SUBMISSION_SELECT}
       ${whereSql}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ?`
    )
    .all(...sqlParams, safeLimit) as Array<any>;

  const histMap = getSubmissionHistoryMap(rows.map((r) => r.id));
  return rows.map((r) => mapSubmissionRow(r, histMap.get(r.id) || [], true));
}

export function listClientSubmissions(
  companyId: number,
  params?: { status?: string; search?: string }
): DocumentSubmissionDto[] {
  const db = getDb();
  const where: string[] = ['s.company_id = ?'];
  const sqlParams: Array<string | number> = [companyId];

  if (params?.status && params.status !== 'ALL') {
    where.push('s.status = ?');
    sqlParams.push(params.status);
  }
  if (params?.search?.trim()) {
    const p = `%${params.search.trim()}%`;
    where.push(
      `(d.title LIKE ? OR d.original_filename LIKE ? OR COALESCE(s.period_label, '') LIKE ?)`
    );
    sqlParams.push(p, p, p);
  }

  const rows = db
    .prepare(
      `${SUBMISSION_SELECT}
       WHERE ${where.join(' AND ')}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 150`
    )
    .all(...sqlParams) as Array<any>;

  const histMap = getSubmissionHistoryMap(rows.map((r) => r.id));
  return rows.map((r) => mapSubmissionRow(r, histMap.get(r.id) || [], false));
}

export function reviewSubmission(params: {
  submissionId: number;
  status: DocumentLifecycleStatus;
  adminComment?: string | null;
  internalNotes?: string | null;
  category?: string;
  folderId?: number | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): {
  submission: DocumentSubmissionDto;
  manualReminderDraft: ManualReminderPayload;
} {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT s.*, d.title as doc_title, d.year as doc_year, d.month as doc_month,
              c.company_name
       FROM document_submissions s
       INNER JOIN documents d ON d.id = s.document_id
       INNER JOIN companies c ON c.id = s.company_id
       WHERE s.id = ?`
    )
    .get(params.submissionId) as any;

  if (!existing) {
    throw new DocumentServiceError('Transmission documentaire introuvable.', 404);
  }

  if (params.folderId) {
    const folder = db
      .prepare('SELECT id, company_id FROM document_folders WHERE id = ?')
      .get(params.folderId) as { id: number; company_id: number } | undefined;
    if (!folder || folder.company_id !== existing.company_id) {
      throw new DocumentServiceError(
        'Le dossier sélectionné n’appartient pas à cette entreprise.',
        400
      );
    }
  }

  const nextCategory = params.category?.trim() || existing.category;
  const nextAdminComment =
    params.adminComment !== undefined
      ? params.adminComment?.trim() || null
      : existing.admin_comment;
  const nextInternalNotes =
    params.internalNotes !== undefined
      ? params.internalNotes?.trim() || null
      : existing.internal_notes;

  db.transaction(() => {
    db.prepare(
      'INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)'
    ).run(nextCategory);
    db.prepare(
      `INSERT OR IGNORE INTO ged_categories (parent_id, name, sort_order, is_default, is_active)
       VALUES (NULL, ?, 60, 0, 1)`
    ).run(nextCategory);

    db.prepare(
      `UPDATE document_submissions
       SET status = ?,
           category = ?,
           admin_comment = ?,
           internal_notes = ?,
           reviewed_by_admin_id = ?,
           reviewed_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      params.status,
      nextCategory,
      nextAdminComment,
      nextInternalNotes,
      params.actorId,
      params.submissionId
    );

    const nextFolderId =
      params.folderId !== undefined ? params.folderId : undefined;

    if (nextFolderId !== undefined) {
      db.prepare(
        `UPDATE documents
         SET document_status = ?,
             category = ?,
             folder_id = ?,
             client_comment = ?,
             internal_notes = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        params.status,
        nextCategory,
        nextFolderId,
        nextAdminComment,
        nextInternalNotes,
        existing.document_id
      );
    } else {
      db.prepare(
        `UPDATE documents
         SET document_status = ?,
             category = ?,
             client_comment = ?,
             internal_notes = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        params.status,
        nextCategory,
        nextAdminComment,
        nextInternalNotes,
        existing.document_id
      );
    }

    db.prepare(
      `INSERT INTO document_submission_history (
        submission_id, document_id, company_id, previous_status, new_status,
        comment, actor_role, actor_id, actor_label
      ) VALUES (?, ?, ?, ?, ?, ?, 'ADMIN', ?, ?)`
    ).run(
      params.submissionId,
      existing.document_id,
      existing.company_id,
      existing.status,
      params.status,
      nextAdminComment,
      params.actorId,
      params.actorLabel
    );

    logDocumentActivity({
      documentId: existing.document_id,
      companyId: existing.company_id,
      action: 'SUBMISSION_REVIEW',
      summary: `Statut mis à jour : ${existing.status} → ${params.status}${
        nextAdminComment ? ` · « ${nextAdminComment} »` : ''
      }`,
      details: {
        previousStatus: existing.status,
        newStatus: params.status,
        category: nextCategory,
      },
      actorRole: 'ADMIN',
      actorId: params.actorId,
      actorLabel: params.actorLabel,
    });

    if (params.internalNotes !== undefined && params.internalNotes !== existing.internal_notes) {
      logDocumentActivity({
        documentId: existing.document_id,
        companyId: existing.company_id,
        action: 'INTERNAL_NOTE_UPDATE',
        summary: 'Note interne cabinet mise à jour',
        isInternalOnly: true,
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      });
    }

    // Propagate status to linked document request if any
    if (existing.request_id) {
      let nextReqStatus: DocumentRequestStatus | null = null;
      if (params.status === 'Validé') nextReqStatus = 'Accepté';
      else if (params.status === 'Refusé') nextReqStatus = 'Refusé';
      else if (
        params.status === 'Reçu' ||
        params.status === 'En cours de traitement'
      ) {
        nextReqStatus = 'En vérification';
      } else if (params.status === 'Document à corriger') {
        nextReqStatus = 'En attente';
      }

      if (nextReqStatus) {
        db.prepare(
          `UPDATE document_requests
           SET status = ?,
               satisfied_at = CASE WHEN ? = 'Accepté' THEN datetime('now') ELSE satisfied_at END,
               updated_at = datetime('now')
           WHERE id = ? AND status != 'Annulé'`
        ).run(nextReqStatus, nextReqStatus, existing.request_id);
      }
    }

    // Create client notification (never includes internalNotes!)
    let notifType = 'DOCUMENT_STATUS_UPDATED';
    let severity: 'INFO' | 'WARNING' | 'URGENT' = 'INFO';
    if (params.status === 'Validé') {
      notifType = 'DOCUMENT_VALIDATED';
      severity = 'INFO';
    } else if (params.status === 'Refusé') {
      notifType = 'DOCUMENT_REJECTED';
      severity = 'URGENT';
    } else if (params.status === 'Document à corriger') {
      notifType = 'DOCUMENT_CORRECTION_REQUESTED';
      severity = 'WARNING';
    }

    createNotification({
      recipientRole: 'CLIENT',
      companyId: existing.company_id,
      documentId: existing.document_id,
      submissionId: params.submissionId,
      requestId: existing.request_id ?? null,
      notificationType: notifType,
      severity,
      title: `Document « ${existing.doc_title} » : ${params.status}`,
      message: nextAdminComment
        ? `Le cabinet a mis à jour le statut à « ${params.status} ». Commentaire : ${nextAdminComment}`
        : `Le cabinet a mis à jour le statut de votre document à « ${params.status} ».`,
    });
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_SUBMISSION_REVIEW',
    targetType: 'document_submission',
    targetId: params.submissionId,
    details: {
      documentId: existing.document_id,
      companyId: existing.company_id,
      previousStatus: existing.status,
      newStatus: params.status,
    },
    ipAddress: params.ipAddress,
  });

  const submission = getSubmissionByIdInternal(params.submissionId, true)!;
  const manualReminderDraft = buildManualReviewReminderPayload({
    companyName: existing.company_name,
    documentTitle: existing.doc_title,
    status: params.status,
    adminComment: nextAdminComment,
  });

  return { submission, manualReminderDraft };
}

export function addDocumentComment(params: {
  documentId: number;
  clientComment?: string | null;
  internalNotes?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentDto {
  const db = getDb();
  const doc = db
    .prepare('SELECT id, company_id, title, client_comment, internal_notes FROM documents WHERE id = ?')
    .get(params.documentId) as
    | {
        id: number;
        company_id: number;
        title: string;
        client_comment: string | null;
        internal_notes: string | null;
      }
    | undefined;

  if (!doc) {
    throw new DocumentServiceError('Document introuvable.', 404);
  }

  const nextClientComment =
    params.clientComment !== undefined
      ? params.clientComment?.trim() || null
      : doc.client_comment;
  const nextInternalNotes =
    params.internalNotes !== undefined
      ? params.internalNotes?.trim() || null
      : doc.internal_notes;

  db.transaction(() => {
    db.prepare(
      `UPDATE documents
       SET client_comment = ?,
           internal_notes = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextClientComment, nextInternalNotes, params.documentId);

    db.prepare(
      `UPDATE document_submissions
       SET admin_comment = ?,
           internal_notes = ?,
           updated_at = datetime('now')
       WHERE document_id = ?`
    ).run(nextClientComment, nextInternalNotes, params.documentId);

    if (
      params.clientComment !== undefined &&
      nextClientComment &&
      nextClientComment !== doc.client_comment
    ) {
      logDocumentActivity({
        documentId: params.documentId,
        companyId: doc.company_id,
        action: 'CLIENT_COMMENT_ADDED',
        summary: `Commentaire cabinet : « ${nextClientComment} »`,
        isInternalOnly: false,
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      });

      createNotification({
        recipientRole: 'CLIENT',
        companyId: doc.company_id,
        documentId: params.documentId,
        notificationType: 'DOCUMENT_COMMENT_ADDED',
        severity: 'INFO',
        title: `Nouveau commentaire sur « ${doc.title} »`,
        message: nextClientComment,
      });
    }

    if (
      params.internalNotes !== undefined &&
      nextInternalNotes !== doc.internal_notes
    ) {
      logDocumentActivity({
        documentId: params.documentId,
        companyId: doc.company_id,
        action: 'INTERNAL_NOTE_UPDATE',
        summary: 'Note interne cabinet ajoutée / modifiée',
        isInternalOnly: true,
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
      });
    }
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_COMMENT_UPDATE',
    targetType: 'document',
    targetId: params.documentId,
    details: {
      hasClientComment: Boolean(nextClientComment),
      hasInternalNotes: Boolean(nextInternalNotes),
    },
    ipAddress: params.ipAddress,
  });

  return fetchDocumentDtoById(params.documentId, true)!;
}

// ================= DOCUMENT REQUESTS & OVERDUE ALERTS =================

export function syncOverdueDocumentRequests(
  referenceDate = new Date()
): { markedOverdue: number; createdAlerts: number } {
  const db = getDb();
  const todayIso = getCasablancaTodayIso(referenceDate);

  const overdueRes = db
    .prepare(
      `UPDATE document_requests
       SET status = 'En retard', updated_at = datetime('now')
       WHERE status = 'En attente'
         AND due_date IS NOT NULL
         AND date(due_date) < date(?)`
    )
    .run(todayIso);

  const openRequests = db
    .prepare(
      `SELECT dr.id, dr.company_id, c.company_name, dr.title, dr.category,
              dr.period_label, dr.due_date, dr.status
       FROM document_requests dr
       INNER JOIN companies c ON c.id = dr.company_id
       WHERE dr.due_date IS NOT NULL
         AND dr.status IN ('En attente', 'En retard')`
    )
    .all() as Array<{
    id: number;
    company_id: number;
    company_name: string;
    title: string;
    category: string;
    period_label: string | null;
    due_date: string;
    status: string;
  }>;

  let createdAlerts = 0;

  for (const reqRow of openRequests) {
    const daysLeft = diffDaysIso(todayIso, reqRow.due_date);
    if (daysLeft < 0 || reqRow.status === 'En retard') {
      const cId = createNotification({
        recipientRole: 'CLIENT',
        companyId: reqRow.company_id,
        requestId: reqRow.id,
        notificationType: 'DOCUMENT_REQUEST_OVERDUE',
        eventKey: `docreq_overdue_client_${reqRow.id}_${todayIso}`,
        severity: 'URGENT',
        title: `Demande en retard : ${reqRow.title}`,
        message: `La pièce demandée (${reqRow.category}${
          reqRow.period_label ? ` · ${reqRow.period_label}` : ''
        }) était attendue le ${reqRow.due_date}. Merci de la transmettre dès que possible.`,
      });
      const aId = createNotification({
        recipientRole: 'ADMIN',
        companyId: reqRow.company_id,
        requestId: reqRow.id,
        notificationType: 'DOCUMENT_REQUEST_OVERDUE',
        eventKey: `docreq_overdue_admin_${reqRow.id}_${todayIso}`,
        severity: 'URGENT',
        title: `Pièce manquante en retard — ${reqRow.company_name}`,
        message: `La demande « ${reqRow.title} » (échéance ${reqRow.due_date}) n'a pas encore été satisfaite.`,
      });
      if (cId) createdAlerts++;
      if (aId) createdAlerts++;
    } else if (daysLeft >= 0 && daysLeft <= 3) {
      const cId = createNotification({
        recipientRole: 'CLIENT',
        companyId: reqRow.company_id,
        requestId: reqRow.id,
        notificationType: 'DOCUMENT_REQUEST_DUE_SOON',
        eventKey: `docreq_duesoon_client_${reqRow.id}_${reqRow.due_date}`,
        severity: 'WARNING',
        title: `Échéance proche (${reqRow.due_date}) : ${reqRow.title}`,
        message: `Merci de déposer la pièce demandée (${reqRow.category}${
          reqRow.period_label ? ` · ${reqRow.period_label}` : ''
        }) avant le ${reqRow.due_date}.`,
      });
      if (cId) createdAlerts++;
    }
  }

  return {
    markedOverdue: overdueRes.changes,
    createdAlerts,
  };
}

const REQUEST_SELECT = `
  SELECT dr.id, dr.company_id, c.company_name, c.if_number, c.email as company_email,
         c.phone as company_phone, dr.title, dr.description, dr.category,
         dr.period_label, dr.due_date, dr.admin_comment, dr.internal_notes,
         dr.status, dr.satisfied_at, dr.cancelled_at, dr.created_at, dr.updated_at,
         (SELECT COUNT(*) FROM document_submissions s WHERE s.request_id = dr.id) as submission_count
  FROM document_requests dr
  INNER JOIN companies c ON c.id = dr.company_id
`;

function mapRequestRow(r: any, includeInternalNotes: boolean): DocumentRequestDto {
  const dto: DocumentRequestDto = {
    id: r.id,
    companyId: r.company_id,
    companyName: r.company_name,
    companyIf: r.if_number,
    companyEmail: r.company_email ?? null,
    companyPhone: r.company_phone ?? null,
    title: r.title,
    description: r.description ?? null,
    category: r.category,
    periodLabel: r.period_label ?? null,
    dueDate: r.due_date ?? null,
    adminComment: r.admin_comment ?? null,
    status: r.status as DocumentRequestStatus,
    satisfiedAt: r.satisfied_at ?? null,
    cancelledAt: r.cancelled_at ?? null,
    submissionCount: r.submission_count ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
  if (includeInternalNotes) {
    dto.internalNotes = r.internal_notes ?? null;
  }
  return dto;
}

export function listAdminDocumentRequests(params?: {
  companyId?: number;
  status?: string;
  search?: string;
  referenceDate?: Date;
}): DocumentRequestDto[] {
  syncOverdueDocumentRequests(params?.referenceDate);
  const db = getDb();
  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params?.companyId && params.companyId > 0) {
    where.push('dr.company_id = ?');
    sqlParams.push(params.companyId);
  }
  if (params?.status && params.status !== 'ALL') {
    where.push('dr.status = ?');
    sqlParams.push(params.status);
  }
  if (params?.search?.trim()) {
    const p = `%${params.search.trim()}%`;
    where.push(
      `(dr.title LIKE ? OR c.company_name LIKE ? OR COALESCE(dr.period_label, '') LIKE ?)`
    );
    sqlParams.push(p, p, p);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `${REQUEST_SELECT}
       ${whereSql}
       ORDER BY
         CASE dr.status
           WHEN 'En retard' THEN 0
           WHEN 'En attente' THEN 1
           WHEN 'Document transmis' THEN 2
           WHEN 'En vérification' THEN 3
           ELSE 4
         END ASC,
         COALESCE(dr.due_date, '9999-12-31') ASC,
         dr.id DESC
       LIMIT 200`
    )
    .all(...sqlParams) as Array<any>;

  return rows.map((r) => mapRequestRow(r, true));
}

export function listClientDocumentRequests(
  companyId: number,
  params?: { status?: string; referenceDate?: Date }
): DocumentRequestDto[] {
  syncOverdueDocumentRequests(params?.referenceDate);
  const db = getDb();
  const where: string[] = ['dr.company_id = ?'];
  const sqlParams: Array<string | number> = [companyId];

  if (params?.status && params.status !== 'ALL') {
    where.push('dr.status = ?');
    sqlParams.push(params.status);
  }

  const rows = db
    .prepare(
      `${REQUEST_SELECT}
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE dr.status
           WHEN 'En retard' THEN 0
           WHEN 'En attente' THEN 1
           WHEN 'Refusé' THEN 2
           WHEN 'Document transmis' THEN 3
           ELSE 4
         END ASC,
         COALESCE(dr.due_date, '9999-12-31') ASC,
         dr.id DESC
       LIMIT 150`
    )
    .all(...sqlParams) as Array<any>;

  return rows.map((r) => mapRequestRow(r, false));
}

export function createDocumentRequest(params: {
  companyId: number;
  title: string;
  description?: string | null;
  category: string;
  periodLabel?: string | null;
  dueDate?: string | null;
  adminComment?: string | null;
  internalNotes?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): {
  request: DocumentRequestDto;
  manualReminderDraft: ManualReminderPayload;
} {
  const db = getDb();
  const company = db
    .prepare('SELECT id, company_name FROM companies WHERE id = ?')
    .get(params.companyId) as { id: number; company_name: string } | undefined;

  if (!company) {
    throw new DocumentServiceError('Entreprise cible introuvable.', 404);
  }

  const title = params.title.trim();
  const category = params.category.trim();
  if (title.length < 2 || category.length < 2) {
    throw new DocumentServiceError(
      'Le titre et la catégorie de la demande sont requis.',
      400
    );
  }

  const dueDate = params.dueDate?.trim() || null;
  const todayIso = getCasablancaTodayIso();
  const initialStatus: DocumentRequestStatus =
    dueDate && dueDate < todayIso ? 'En retard' : 'En attente';

  const requestId = db.transaction(() => {
    const res = db
      .prepare(
        `INSERT INTO document_requests (
          company_id, title, description, category, period_label, due_date,
          admin_comment, internal_notes, status, created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.companyId,
        title,
        params.description?.trim() || null,
        category,
        params.periodLabel?.trim() || null,
        dueDate,
        params.adminComment?.trim() || null,
        params.internalNotes?.trim() || null,
        initialStatus,
        params.actorId
      );
    const id = Number(res.lastInsertRowid);

    createNotification({
      recipientRole: 'CLIENT',
      companyId: params.companyId,
      requestId: id,
      notificationType: 'DOCUMENT_REQUEST_CREATED',
      severity: initialStatus === 'En retard' ? 'URGENT' : 'INFO',
      title: `Nouvelle demande de document : ${title}`,
      message: `Le cabinet demande la transmission de « ${title} » (${category})${
        dueDate ? ` avant le ${dueDate}` : ''
      }.${params.adminComment?.trim() ? ` Précisions : ${params.adminComment.trim()}` : ''}`,
    });

    return id;
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_REQUEST_CREATE',
    targetType: 'document_request',
    targetId: requestId,
    details: {
      companyId: params.companyId,
      title,
      category,
      dueDate,
    },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(`${REQUEST_SELECT} WHERE dr.id = ?`)
    .get(requestId) as any;
  const dto = mapRequestRow(row, true);

  return {
    request: dto,
    manualReminderDraft: buildManualRequestReminderPayload({
      companyName: company.company_name,
      title: dto.title,
      category: dto.category,
      periodLabel: dto.periodLabel,
      dueDate: dto.dueDate,
      adminComment: dto.adminComment,
    }),
  };
}

export function updateDocumentRequest(params: {
  requestId: number;
  title?: string;
  description?: string | null;
  category?: string;
  periodLabel?: string | null;
  dueDate?: string | null;
  adminComment?: string | null;
  internalNotes?: string | null;
  status?: DocumentRequestStatus;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentRequestDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM document_requests WHERE id = ?')
    .get(params.requestId) as any;
  if (!existing) {
    throw new DocumentServiceError('Demande de document introuvable.', 404);
  }

  const nextTitle = params.title !== undefined ? params.title.trim() : existing.title;
  const nextCategory =
    params.category !== undefined ? params.category.trim() : existing.category;
  const nextDesc =
    params.description !== undefined
      ? params.description?.trim() || null
      : existing.description;
  const nextPeriod =
    params.periodLabel !== undefined
      ? params.periodLabel?.trim() || null
      : existing.period_label;
  const nextDue =
    params.dueDate !== undefined ? params.dueDate?.trim() || null : existing.due_date;
  const nextAdminComment =
    params.adminComment !== undefined
      ? params.adminComment?.trim() || null
      : existing.admin_comment;
  const nextInternalNotes =
    params.internalNotes !== undefined
      ? params.internalNotes?.trim() || null
      : existing.internal_notes;
  const nextStatus = params.status || (existing.status as DocumentRequestStatus);

  db.prepare(
    `UPDATE document_requests
     SET title = ?,
         description = ?,
         category = ?,
         period_label = ?,
         due_date = ?,
         admin_comment = ?,
         internal_notes = ?,
         status = ?,
         satisfied_at = CASE WHEN ? = 'Accepté' THEN COALESCE(satisfied_at, datetime('now')) ELSE satisfied_at END,
         cancelled_at = CASE WHEN ? = 'Annulé' THEN COALESCE(cancelled_at, datetime('now')) ELSE cancelled_at END,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextTitle,
    nextDesc,
    nextCategory,
    nextPeriod,
    nextDue,
    nextAdminComment,
    nextInternalNotes,
    nextStatus,
    nextStatus,
    nextStatus,
    params.requestId
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_REQUEST_UPDATE',
    targetType: 'document_request',
    targetId: params.requestId,
    details: { status: nextStatus, title: nextTitle },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(`${REQUEST_SELECT} WHERE dr.id = ?`)
    .get(params.requestId) as any;
  return mapRequestRow(row, true);
}

export function cancelDocumentRequest(params: {
  requestId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentRequestDto {
  return updateDocumentRequest({
    requestId: params.requestId,
    status: 'Annulé',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    ipAddress: params.ipAddress,
  });
}

// ================= ADMIN GED TRACKING DASHBOARD =================

export function getDocumentTrackingDashboard(
  referenceDate = new Date()
): DocumentTrackingDashboardDto {
  syncOverdueDocumentRequests(referenceDate);
  const db = getDb();
  const todayIso = getCasablancaTodayIso(referenceDate);

  const kpiRow = db
    .prepare(
      `SELECT
        SUM(CASE WHEN is_archived = 0 THEN 1 ELSE 0 END) as total_documents,
        SUM(CASE WHEN is_archived = 0 AND date(created_at) = date(?) THEN 1 ELSE 0 END) as received_today,
        SUM(CASE WHEN is_archived = 0 AND document_status IN ('Envoyé', 'Reçu', 'En cours de traitement') THEN 1 ELSE 0 END) as pending_verification,
        SUM(CASE WHEN is_archived = 0 AND document_status = 'Validé' THEN 1 ELSE 0 END) as validated_count,
        SUM(CASE WHEN is_archived = 0 AND document_status = 'Refusé' THEN 1 ELSE 0 END) as refused_count,
        SUM(CASE WHEN is_archived = 0 AND document_status = 'Document à corriger' THEN 1 ELSE 0 END) as to_correct_count,
        SUM(CASE WHEN is_archived = 1 THEN 1 ELSE 0 END) as archived_count
       FROM documents`
    )
    .get(todayIso) as any;

  const reqKpiRow = db
    .prepare(
      `SELECT
        SUM(CASE WHEN status IN ('En attente', 'Document transmis', 'En vérification') THEN 1 ELSE 0 END) as pending_requests,
        SUM(CASE WHEN status = 'En retard' THEN 1 ELSE 0 END) as overdue_requests
       FROM document_requests`
    )
    .get() as any;

  const recentDocIds = (
    db
      .prepare(
        `SELECT id FROM documents WHERE is_archived = 0 ORDER BY created_at DESC, id DESC LIMIT 10`
      )
      .all() as Array<{ id: number }>
  ).map((r) => fetchDocumentDtoById(r.id, true)!);

  const recentSubmissions = listAdminSubmissions({ limit: 10 });

  const companies = db
    .prepare(
      `SELECT id, company_name, if_number FROM companies WHERE is_archived = 0 ORDER BY company_name ASC`
    )
    .all() as Array<{ id: number; company_name: string; if_number: string }>;

  const docStatsRows = db
    .prepare(
      `SELECT
        company_id,
        COUNT(*) as total_docs,
        SUM(CASE WHEN source_origin = 'CLIENT' THEN 1 ELSE 0 END) as client_docs,
        SUM(CASE WHEN document_status IN ('Envoyé', 'Reçu', 'En cours de traitement') THEN 1 ELSE 0 END) as pending_docs,
        SUM(CASE WHEN document_status = 'Validé' THEN 1 ELSE 0 END) as validated_docs,
        SUM(CASE WHEN document_status = 'Document à corriger' THEN 1 ELSE 0 END) as to_correct_docs,
        MAX(CASE WHEN source_origin = 'CLIENT' THEN created_at ELSE NULL END) as last_client_at
       FROM documents
       WHERE is_archived = 0
       GROUP BY company_id`
    )
    .all() as Array<any>;
  const docStatsByCompany = new Map(docStatsRows.map((r) => [r.company_id, r]));

  const reqStatsRows = db
    .prepare(
      `SELECT
        company_id,
        SUM(CASE WHEN status IN ('En attente', 'Document transmis', 'En vérification') THEN 1 ELSE 0 END) as pending_reqs,
        SUM(CASE WHEN status = 'En retard' THEN 1 ELSE 0 END) as overdue_reqs
       FROM document_requests
       GROUP BY company_id`
    )
    .all() as Array<any>;
  const reqStatsByCompany = new Map(reqStatsRows.map((r) => [r.company_id, r]));

  const catBreakdownRows = db
    .prepare(
      `SELECT company_id, category, COUNT(*) as count
       FROM documents
       WHERE is_archived = 0
       GROUP BY company_id, category
       ORDER BY count DESC`
    )
    .all() as Array<{ company_id: number; category: string; count: number }>;
  const catByCompany = new Map<number, Array<{ category: string; count: number }>>();
  for (const r of catBreakdownRows) {
    const arr = catByCompany.get(r.company_id) || [];
    arr.push({ category: r.category, count: r.count });
    catByCompany.set(r.company_id, arr);
  }

  const yearBreakdownRows = db
    .prepare(
      `SELECT company_id, COALESCE(year, CAST(strftime('%Y', created_at) AS INTEGER)) as year_val, COUNT(*) as count
       FROM documents
       WHERE is_archived = 0
       GROUP BY company_id, year_val
       ORDER BY year_val DESC`
    )
    .all() as Array<{ company_id: number; year_val: number; count: number }>;
  const yearByCompany = new Map<number, Array<{ year: number; count: number }>>();
  for (const r of yearBreakdownRows) {
    const arr = yearByCompany.get(r.company_id) || [];
    arr.push({ year: r.year_val, count: r.count });
    yearByCompany.set(r.company_id, arr);
  }

  const companySummaries: CompanyGedSummaryDto[] = companies.map((c) => {
    const ds = docStatsByCompany.get(c.id);
    const rs = reqStatsByCompany.get(c.id);
    return {
      companyId: c.id,
      companyName: c.company_name,
      ifNumber: c.if_number,
      totalDocuments: ds?.total_docs ?? 0,
      clientSubmittedCount: ds?.client_docs ?? 0,
      pendingVerificationCount: ds?.pending_docs ?? 0,
      validatedCount: ds?.validated_docs ?? 0,
      toCorrectCount: ds?.to_correct_docs ?? 0,
      pendingRequestsCount: rs?.pending_reqs ?? 0,
      overdueRequestsCount: rs?.overdue_reqs ?? 0,
      lastTransmissionAt: ds?.last_client_at ?? null,
      byCategory: catByCompany.get(c.id) || [],
      byYear: yearByCompany.get(c.id) || [],
    };
  });

  return {
    kpis: {
      totalDocuments: kpiRow?.total_documents ?? 0,
      receivedTodayCount: kpiRow?.received_today ?? 0,
      pendingVerificationCount: kpiRow?.pending_verification ?? 0,
      validatedCount: kpiRow?.validated_count ?? 0,
      refusedCount: kpiRow?.refused_count ?? 0,
      toCorrectCount: kpiRow?.to_correct_count ?? 0,
      pendingRequestsCount: reqKpiRow?.pending_requests ?? 0,
      overdueRequestsCount: reqKpiRow?.overdue_requests ?? 0,
      archivedCount: kpiRow?.archived_count ?? 0,
    },
    recentDocuments: recentDocIds,
    recentSubmissions,
    companySummaries,
  };
}
