import crypto from 'node:crypto';
import fs from 'node:fs';
import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  DocumentServiceError,
  resolveSafeDocumentPath,
  validateAndInspectUpload,
} from './documents.service.ts';
import {
  amountToCents,
  assertFiniteRange,
  centsToAmount,
  FinanceServiceError,
} from './financialSettings.service.ts';
import { PAYMENT_METHODS, type PaymentMethod } from './payments.service.ts';

export type ExpensePaymentStatus = 'PAYÉE' | 'NON PAYÉE';

export interface ExpenseDto {
  id: number;
  categoryId: number;
  categoryName: string;
  description: string;
  supplier: string | null;
  reference: string | null;
  amount: number;
  amountCents: number;
  expenseDate: string;
  paymentStatus: ExpensePaymentStatus;
  paymentDate: string | null;
  paymentMethod: PaymentMethod | null;
  attachmentOriginalFilename: string | null;
  attachmentMimeType: string | null;
  attachmentSize: number | null;
  hasAttachment: boolean;
  notes: string | null;
  createdByAdminId: number | null;
  createdAt: string;
  updatedAt: string;
}

interface ExpenseRow {
  id: number;
  category_id: number;
  category_name: string;
  description: string;
  supplier: string | null;
  reference: string | null;
  amount_cents: number;
  expense_date: string;
  payment_status: ExpensePaymentStatus;
  payment_date: string | null;
  payment_method: PaymentMethod | null;
  attachment_original_filename: string | null;
  attachment_stored_filename: string | null;
  attachment_mime_type: string | null;
  attachment_size: number | null;
  notes: string | null;
  created_by_admin_id: number | null;
  created_at: string;
  updated_at: string;
}

function validateIsoDate(value: string, label: string): string {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new FinanceServiceError(
      `${label} doit être au format AAAA-MM-JJ.`,
      400
    );
  }
  return trimmed;
}

function mapExpenseRow(row: ExpenseRow): ExpenseDto {
  return {
    id: row.id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    description: row.description,
    supplier: row.supplier,
    reference: row.reference,
    amount: centsToAmount(row.amount_cents),
    amountCents: row.amount_cents,
    expenseDate: row.expense_date,
    paymentStatus: row.payment_status,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method,
    attachmentOriginalFilename: row.attachment_original_filename,
    attachmentMimeType: row.attachment_mime_type,
    attachmentSize: row.attachment_size,
    hasAttachment: Boolean(row.attachment_stored_filename),
    notes: row.notes,
    createdByAdminId: row.created_by_admin_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function resolveOrCreateCategory(params: {
  categoryId?: number;
  categoryName?: string;
}): { id: number; name: string } {
  const db = getDb();

  if (params.categoryId && params.categoryId > 0) {
    const row = db
      .prepare('SELECT id, name FROM expense_categories WHERE id = ?')
      .get(params.categoryId) as { id: number; name: string } | undefined;
    if (!row) {
      throw new FinanceServiceError('Catégorie de dépense introuvable.', 404);
    }
    return row;
  }

  const trimmed = (params.categoryName || '').trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw new FinanceServiceError(
      'La catégorie de dépense est requise (2 à 80 caractères).',
      400
    );
  }

  const existing = db
    .prepare('SELECT id, name FROM expense_categories WHERE LOWER(name) = LOWER(?)')
    .get(trimmed) as { id: number; name: string } | undefined;
  if (existing) {
    return existing;
  }

  const info = db
    .prepare('INSERT INTO expense_categories (name, is_default) VALUES (?, 0)')
    .run(trimmed);
  return { id: Number(info.lastInsertRowid), name: trimmed };
}

function syncExpenseCashMovement(expense: ExpenseRow, actorId: number | null): void {
  const db = getDb();
  if (expense.payment_status === 'PAYÉE') {
    const movDate = expense.payment_date || expense.expense_date;
    const label = `Dépense ${expense.category_name} — ${expense.description}`;
    const existing = db
      .prepare(
        "SELECT id FROM cash_movements WHERE source_type = 'EXPENSE' AND source_id = ?"
      )
      .get(expense.id) as { id: number } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE cash_movements SET
          amount_cents = ?,
          movement_date = ?,
          payment_method = ?,
          reference = ?,
          label = ?,
          notes = ?
         WHERE id = ?`
      ).run(
        expense.amount_cents,
        movDate,
        expense.payment_method,
        expense.reference,
        label,
        expense.supplier ? `Fournisseur : ${expense.supplier}` : expense.notes,
        existing.id
      );
    } else {
      db.prepare(
        `INSERT INTO cash_movements (
          movement_type, direction, source_type, source_id, company_id,
          amount_cents, movement_date, payment_method, reference, label, notes,
          created_by_admin_id
        ) VALUES ('OUTFLOW', 'OUT', 'EXPENSE', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        expense.id,
        expense.amount_cents,
        movDate,
        expense.payment_method,
        expense.reference,
        label,
        expense.supplier ? `Fournisseur : ${expense.supplier}` : expense.notes,
        actorId
      );
    }
  } else {
    db.prepare(
      "DELETE FROM cash_movements WHERE source_type = 'EXPENSE' AND source_id = ?"
    ).run(expense.id);
  }
}

function saveExpenseAttachment(file: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}): {
  storedFilename: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  writtenPath: string;
} {
  try {
    const validated = validateAndInspectUpload(file);
    const storedFilename = `exp-${crypto.randomUUID()}${validated.canonicalExt}`;
    const targetPath = resolveSafeDocumentPath(storedFilename);
    fs.writeFileSync(targetPath, file.buffer, { flag: 'wx', mode: 0o640 });
    return {
      storedFilename,
      originalFilename: validated.safeOriginalName,
      mimeType: validated.canonicalMime,
      fileSize: file.buffer.length,
      writtenPath: targetPath,
    };
  } catch (err) {
    if (err instanceof DocumentServiceError) {
      throw new FinanceServiceError(err.message, err.statusCode);
    }
    throw err;
  }
}

export function listExpenses(params: {
  categoryId?: number;
  paymentStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
}): ExpenseDto[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (params.categoryId && params.categoryId > 0) {
    conditions.push('category_id = ?');
    queryParams.push(params.categoryId);
  }
  if (
    params.paymentStatus &&
    ['PAYÉE', 'NON PAYÉE'].includes(params.paymentStatus)
  ) {
    conditions.push('payment_status = ?');
    queryParams.push(params.paymentStatus);
  }
  if (params.dateFrom) {
    conditions.push('expense_date >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push('expense_date <= ?');
    queryParams.push(params.dateTo);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      '(description LIKE ? OR category_name LIKE ? OR COALESCE(supplier, \'\') LIKE ? OR COALESCE(reference, \'\') LIKE ?)'
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT * FROM expenses ${whereClause} ORDER BY expense_date DESC, id DESC`
    )
    .all(...queryParams) as ExpenseRow[];

  return rows.map(mapExpenseRow);
}

export function getExpenseById(expenseId: number): ExpenseDto {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM expenses WHERE id = ?')
    .get(expenseId) as ExpenseRow | undefined;
  if (!row) {
    throw new FinanceServiceError('Dépense introuvable.', 404);
  }
  return mapExpenseRow(row);
}

export function createExpense(input: {
  categoryId?: number;
  categoryName?: string;
  description: string;
  supplier?: string | null;
  reference?: string | null;
  amount: number;
  expenseDate?: string;
  paymentStatus?: ExpensePaymentStatus;
  paymentDate?: string | null;
  paymentMethod?: PaymentMethod | null;
  notes?: string | null;
  file?: {
    originalname: string;
    mimetype: string;
    buffer: Buffer;
  } | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ExpenseDto {
  const db = getDb();
  const description = input.description.trim();
  if (description.length < 2 || description.length > 250) {
    throw new FinanceServiceError(
      'La description de la dépense doit contenir entre 2 et 250 caractères.',
      400
    );
  }

  const amountCents = amountToCents(
    assertFiniteRange(
      Number(input.amount),
      0.01,
      100_000_000,
      'Le montant de la dépense doit être strictement positif.'
    )
  );

  const expenseDate = input.expenseDate
    ? validateIsoDate(input.expenseDate, 'La date de dépense')
    : getCasablancaToday();
  const paymentStatus: ExpensePaymentStatus =
    input.paymentStatus === 'NON PAYÉE' ? 'NON PAYÉE' : 'PAYÉE';

  let paymentMethod: PaymentMethod | null = input.paymentMethod || null;
  if (paymentStatus === 'PAYÉE') {
    if (!paymentMethod) paymentMethod = 'Virement bancaire';
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      throw new FinanceServiceError('Mode de paiement invalide.', 400);
    }
  } else {
    paymentMethod = null;
  }

  const paymentDate =
    paymentStatus === 'PAYÉE'
      ? input.paymentDate && input.paymentDate.trim()
        ? validateIsoDate(input.paymentDate, 'La date de paiement')
        : expenseDate
      : null;

  const savedAttachment = input.file ? saveExpenseAttachment(input.file) : null;
  let createdId = 0;

  try {
    db.transaction(() => {
      const cat = resolveOrCreateCategory({
        categoryId: input.categoryId,
        categoryName: input.categoryName,
      });

      const info = db
        .prepare(
          `INSERT INTO expenses (
            category_id, category_name, description, supplier, reference,
            amount_cents, expense_date, payment_status, payment_date, payment_method,
            attachment_original_filename, attachment_stored_filename,
            attachment_mime_type, attachment_size, notes, created_by_admin_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cat.id,
          cat.name,
          description,
          input.supplier?.trim() || null,
          input.reference?.trim() || null,
          amountCents,
          expenseDate,
          paymentStatus,
          paymentDate,
          paymentMethod,
          savedAttachment?.originalFilename ?? null,
          savedAttachment?.storedFilename ?? null,
          savedAttachment?.mimeType ?? null,
          savedAttachment?.fileSize ?? null,
          input.notes?.trim() || null,
          input.actorId
        );

      createdId = Number(info.lastInsertRowid);
      const insertedRow = db
        .prepare('SELECT * FROM expenses WHERE id = ?')
        .get(createdId) as ExpenseRow;

      syncExpenseCashMovement(insertedRow, input.actorId);

      recordAuditLog({
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'EXPENSE_CREATE',
        targetType: 'EXPENSE',
        targetId: createdId,
        details: {
          categoryName: cat.name,
          amountCents,
          paymentStatus,
          expenseDate,
          hasAttachment: Boolean(savedAttachment),
        },
        ipAddress: input.ipAddress,
      });
    })();
  } catch (err) {
    if (savedAttachment && fs.existsSync(savedAttachment.writtenPath)) {
      fs.unlinkSync(savedAttachment.writtenPath);
    }
    throw err;
  }

  return getExpenseById(createdId);
}

export function updateExpense(input: {
  expenseId: number;
  categoryId?: number;
  categoryName?: string;
  description?: string;
  supplier?: string | null;
  reference?: string | null;
  amount?: number;
  expenseDate?: string;
  paymentStatus?: ExpensePaymentStatus;
  paymentDate?: string | null;
  paymentMethod?: PaymentMethod | null;
  notes?: string | null;
  file?: {
    originalname: string;
    mimetype: string;
    buffer: Buffer;
  } | null;
  removeAttachment?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ExpenseDto {
  const db = getDb();
  const current = db
    .prepare('SELECT * FROM expenses WHERE id = ?')
    .get(input.expenseId) as ExpenseRow | undefined;
  if (!current) {
    throw new FinanceServiceError('Dépense introuvable.', 404);
  }

  const description =
    input.description !== undefined
      ? input.description.trim()
      : current.description;
  if (description.length < 2 || description.length > 250) {
    throw new FinanceServiceError(
      'La description de la dépense doit contenir entre 2 et 250 caractères.',
      400
    );
  }

  const amountCents =
    input.amount !== undefined
      ? amountToCents(
          assertFiniteRange(
            Number(input.amount),
            0.01,
            100_000_000,
            'Le montant de la dépense doit être strictement positif.'
          )
        )
      : current.amount_cents;

  const expenseDate =
    input.expenseDate !== undefined
      ? validateIsoDate(input.expenseDate, 'La date de dépense')
      : current.expense_date;
  const paymentStatus = input.paymentStatus ?? current.payment_status;

  let paymentMethod: PaymentMethod | null =
    input.paymentMethod !== undefined
      ? input.paymentMethod
      : current.payment_method;
  if (paymentStatus === 'PAYÉE') {
    if (!paymentMethod) paymentMethod = 'Virement bancaire';
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      throw new FinanceServiceError('Mode de paiement invalide.', 400);
    }
  } else {
    paymentMethod = null;
  }

  const paymentDate =
    paymentStatus === 'PAYÉE'
      ? input.paymentDate !== undefined
        ? input.paymentDate && input.paymentDate.trim()
          ? validateIsoDate(input.paymentDate, 'La date de paiement')
          : expenseDate
        : current.payment_date || expenseDate
      : null;

  const newAttachment = input.file ? saveExpenseAttachment(input.file) : null;
  const previousStoredFilename = current.attachment_stored_filename;

  try {
    db.transaction(() => {
      const cat =
        input.categoryId || input.categoryName
          ? resolveOrCreateCategory({
              categoryId: input.categoryId,
              categoryName: input.categoryName,
            })
          : { id: current.category_id, name: current.category_name };

      const finalOriginalFilename = newAttachment
        ? newAttachment.originalFilename
        : input.removeAttachment
          ? null
          : current.attachment_original_filename;
      const finalStoredFilename = newAttachment
        ? newAttachment.storedFilename
        : input.removeAttachment
          ? null
          : current.attachment_stored_filename;
      const finalMimeType = newAttachment
        ? newAttachment.mimeType
        : input.removeAttachment
          ? null
          : current.attachment_mime_type;
      const finalFileSize = newAttachment
        ? newAttachment.fileSize
        : input.removeAttachment
          ? null
          : current.attachment_size;

      db.prepare(
        `UPDATE expenses SET
          category_id = ?,
          category_name = ?,
          description = ?,
          supplier = ?,
          reference = ?,
          amount_cents = ?,
          expense_date = ?,
          payment_status = ?,
          payment_date = ?,
          payment_method = ?,
          attachment_original_filename = ?,
          attachment_stored_filename = ?,
          attachment_mime_type = ?,
          attachment_size = ?,
          notes = ?,
          updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        cat.id,
        cat.name,
        description,
        input.supplier !== undefined
          ? input.supplier?.trim() || null
          : current.supplier,
        input.reference !== undefined
          ? input.reference?.trim() || null
          : current.reference,
        amountCents,
        expenseDate,
        paymentStatus,
        paymentDate,
        paymentMethod,
        finalOriginalFilename,
        finalStoredFilename,
        finalMimeType,
        finalFileSize,
        input.notes !== undefined
          ? input.notes?.trim() || null
          : current.notes,
        input.expenseId
      );

      const updatedRow = db
        .prepare('SELECT * FROM expenses WHERE id = ?')
        .get(input.expenseId) as ExpenseRow;
      syncExpenseCashMovement(updatedRow, input.actorId);

      recordAuditLog({
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'EXPENSE_UPDATE',
        targetType: 'EXPENSE',
        targetId: input.expenseId,
        details: {
          previousAmountCents: current.amount_cents,
          newAmountCents: amountCents,
          previousStatus: current.payment_status,
          newStatus: paymentStatus,
        },
        ipAddress: input.ipAddress,
      });
    })();
  } catch (err) {
    if (newAttachment && fs.existsSync(newAttachment.writtenPath)) {
      fs.unlinkSync(newAttachment.writtenPath);
    }
    throw err;
  }

  // Delete replaced or removed file on disk after transaction commits
  if (
    previousStoredFilename &&
    (newAttachment || input.removeAttachment)
  ) {
    try {
      const oldPath = resolveSafeDocumentPath(previousStoredFilename);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    } catch {
      // Non-fatal cleanup
    }
  }

  return getExpenseById(input.expenseId);
}

export function deleteExpense(input: {
  expenseId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const current = db
    .prepare('SELECT * FROM expenses WHERE id = ?')
    .get(input.expenseId) as ExpenseRow | undefined;
  if (!current) {
    throw new FinanceServiceError('Dépense introuvable.', 404);
  }

  db.transaction(() => {
    db.prepare(
      "DELETE FROM cash_movements WHERE source_type = 'EXPENSE' AND source_id = ?"
    ).run(input.expenseId);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(input.expenseId);

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'EXPENSE_DELETE',
      targetType: 'EXPENSE',
      targetId: input.expenseId,
      details: {
        description: current.description,
        amountCents: current.amount_cents,
        categoryName: current.category_name,
      },
      ipAddress: input.ipAddress,
    });
  })();

  if (current.attachment_stored_filename) {
    try {
      const filePath = resolveSafeDocumentPath(current.attachment_stored_filename);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Non-fatal cleanup
    }
  }
}

export function getExpenseAttachmentForDownload(expenseId: number): {
  filePath: string;
  mimeType: string;
  originalFilename: string;
  fileSize: number;
} {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT attachment_stored_filename, attachment_mime_type,
              attachment_original_filename, attachment_size
       FROM expenses
       WHERE id = ?`
    )
    .get(expenseId) as
    | {
        attachment_stored_filename: string | null;
        attachment_mime_type: string | null;
        attachment_original_filename: string | null;
        attachment_size: number | null;
      }
    | undefined;

  if (!row || !row.attachment_stored_filename) {
    throw new FinanceServiceError(
      'Aucune pièce justificative attachée à cette dépense.',
      404
    );
  }

  const filePath = resolveSafeDocumentPath(row.attachment_stored_filename);
  if (!fs.existsSync(filePath)) {
    throw new FinanceServiceError(
      'Fichier justificatif introuvable sur le serveur.',
      404
    );
  }

  const stat = fs.statSync(filePath);
  return {
    filePath,
    mimeType: row.attachment_mime_type || 'application/octet-stream',
    originalFilename: row.attachment_original_filename || 'justificatif',
    fileSize: row.attachment_size || stat.size,
  };
}
