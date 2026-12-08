import crypto from 'node:crypto';
import fs from 'node:fs';
import { getAsyncDb, getDb } from '../database/connection.ts';
import { isUniqueConstraintError, sqlLowerLike } from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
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
  amount_cents: number | string;
  expense_date: string;
  payment_status: ExpensePaymentStatus;
  payment_date: string | null;
  payment_method: PaymentMethod | null;
  attachment_original_filename: string | null;
  attachment_stored_filename: string | null;
  attachment_mime_type: string | null;
  attachment_size: number | string | null;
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
  const amountCents = Number(row.amount_cents || 0);
  return {
    id: Number(row.id),
    categoryId: Number(row.category_id),
    categoryName: row.category_name,
    description: row.description,
    supplier: row.supplier,
    reference: row.reference,
    amount: centsToAmount(amountCents),
    amountCents,
    expenseDate: row.expense_date,
    paymentStatus: row.payment_status,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method,
    attachmentOriginalFilename: row.attachment_original_filename,
    attachmentMimeType: row.attachment_mime_type,
    attachmentSize:
      row.attachment_size !== null && row.attachment_size !== undefined
        ? Number(row.attachment_size)
        : null,
    hasAttachment: Boolean(row.attachment_stored_filename),
    notes: row.notes,
    createdByAdminId:
      row.created_by_admin_id !== null && row.created_by_admin_id !== undefined
        ? Number(row.created_by_admin_id)
        : null,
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
    fileSize: row.attachment_size ? Number(row.attachment_size) : stat.size,
  };
}

async function resolveOrCreateCategoryAsync(
  params: {
    categoryId?: number;
    categoryName?: string;
  },
  executor: DbQueryable
): Promise<{ id: number; name: string }> {
  if (params.categoryId && params.categoryId > 0) {
    const row = await executor.queryOne<{ id: number; name: string }>(
      'SELECT id, name FROM expense_categories WHERE id = ?',
      [params.categoryId]
    );
    if (!row) {
      throw new FinanceServiceError('Catégorie de dépense introuvable.', 404);
    }
    return { id: Number(row.id), name: row.name };
  }

  const trimmed = (params.categoryName || '').trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw new FinanceServiceError(
      'La catégorie de dépense est requise (2 à 80 caractères).',
      400
    );
  }

  const existing = await executor.queryOne<{ id: number; name: string }>(
    'SELECT id, name FROM expense_categories WHERE LOWER(name) = LOWER(?)',
    [trimmed]
  );
  if (existing) {
    return { id: Number(existing.id), name: existing.name };
  }

  try {
    const res = await executor.execute(
      'INSERT INTO expense_categories (name, is_default) VALUES (?, 0) RETURNING id',
      [trimmed]
    );
    if (!res.lastInsertId) {
      throw new FinanceServiceError(
        'Impossible de créer la catégorie de dépense.',
        500
      );
    }
    return { id: res.lastInsertId, name: trimmed };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new FinanceServiceError(
        'Cette catégorie de dépense existe déjà.',
        409
      );
    }
    throw err;
  }
}

async function syncExpenseCashMovementAsync(
  expense: ExpenseRow,
  actorId: number | null,
  executor: DbQueryable
): Promise<void> {
  const expenseId = Number(expense.id);
  const amountCents = Number(expense.amount_cents || 0);
  if (expense.payment_status === 'PAYÉE') {
    const movDate = expense.payment_date || expense.expense_date;
    const label = `Dépense ${expense.category_name} — ${expense.description}`;
    const existing = await executor.queryOne<{ id: number }>(
      "SELECT id FROM cash_movements WHERE source_type = 'EXPENSE' AND source_id = ?",
      [expenseId]
    );

    if (existing) {
      await executor.execute(
        `UPDATE cash_movements SET
          amount_cents = ?,
          movement_date = ?,
          payment_method = ?,
          reference = ?,
          label = ?,
          notes = ?
         WHERE id = ?`,
        [
          amountCents,
          movDate,
          expense.payment_method,
          expense.reference,
          label,
          expense.supplier ? `Fournisseur : ${expense.supplier}` : expense.notes,
          Number(existing.id),
        ]
      );
    } else {
      await executor.execute(
        `INSERT INTO cash_movements (
          movement_type, direction, source_type, source_id, company_id,
          amount_cents, movement_date, payment_method, reference, label, notes,
          created_by_admin_id
        ) VALUES ('OUTFLOW', 'OUT', 'EXPENSE', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        [
          expenseId,
          amountCents,
          movDate,
          expense.payment_method,
          expense.reference,
          label,
          expense.supplier ? `Fournisseur : ${expense.supplier}` : expense.notes,
          actorId,
        ]
      );
    }
  } else {
    await executor.execute(
      "DELETE FROM cash_movements WHERE source_type = 'EXPENSE' AND source_id = ?",
      [expenseId]
    );
  }
}

export async function listExpensesAsync(
  params: {
    categoryId?: number;
    paymentStatus?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  },
  queryable?: DbQueryable
): Promise<ExpenseDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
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
      `(${sqlLowerLike('description')} OR ${sqlLowerLike('category_name')} OR ${sqlLowerLike("COALESCE(supplier, '')")} OR ${sqlLowerLike("COALESCE(reference, '')")})`
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await executor.queryAll<ExpenseRow>(
    `SELECT * FROM expenses ${whereClause} ORDER BY expense_date DESC, id DESC`,
    queryParams
  );

  return rows.map(mapExpenseRow);
}

export async function getExpenseByIdAsync(
  expenseId: number,
  queryable?: DbQueryable
): Promise<ExpenseDto> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const row = await executor.queryOne<ExpenseRow>(
    'SELECT * FROM expenses WHERE id = ?',
    [expenseId]
  );
  if (!row) {
    throw new FinanceServiceError('Dépense introuvable.', 404);
  }
  return mapExpenseRow(row);
}

export async function createExpenseAsync(input: {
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
}): Promise<ExpenseDto> {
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
  const db = await getAsyncDb();

  try {
    const createdDto = await db.transaction(async (tx) => {
      const cat = await resolveOrCreateCategoryAsync(
        {
          categoryId: input.categoryId,
          categoryName: input.categoryName,
        },
        tx
      );

      const res = await tx.execute(
        `INSERT INTO expenses (
          category_id, category_name, description, supplier, reference,
          amount_cents, expense_date, payment_status, payment_date, payment_method,
          attachment_original_filename, attachment_stored_filename,
          attachment_mime_type, attachment_size, notes, created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING id`,
        [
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
          input.actorId,
        ]
      );

      if (!res.lastInsertId) {
        throw new FinanceServiceError('Impossible de créer la dépense.', 500);
      }

      const insertedRow = await tx.queryOne<ExpenseRow>(
        'SELECT * FROM expenses WHERE id = ?',
        [res.lastInsertId]
      );
      if (!insertedRow) {
        throw new FinanceServiceError('Dépense créée introuvable.', 500);
      }

      await syncExpenseCashMovementAsync(insertedRow, input.actorId, tx);

      await recordAuditLogAsync(
        {
          actorRole: 'ADMIN',
          actorId: input.actorId,
          actorLabel: input.actorLabel,
          action: 'EXPENSE_CREATE',
          targetType: 'EXPENSE',
          targetId: res.lastInsertId,
          details: {
            categoryName: cat.name,
            amountCents,
            paymentStatus,
            expenseDate,
            hasAttachment: Boolean(savedAttachment),
          },
          ipAddress: input.ipAddress,
        },
        tx
      );

      return mapExpenseRow(insertedRow);
    });

    return createdDto;
  } catch (err) {
    if (savedAttachment && fs.existsSync(savedAttachment.writtenPath)) {
      fs.unlinkSync(savedAttachment.writtenPath);
    }
    throw err;
  }
}

export async function updateExpenseAsync(input: {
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
}): Promise<ExpenseDto> {
  const db = await getAsyncDb();
  const current = await db.queryOne<ExpenseRow>(
    'SELECT * FROM expenses WHERE id = ?',
    [input.expenseId]
  );
  if (!current) {
    throw new FinanceServiceError('Dépense introuvable.', 404);
  }

  const currentAmountCents = Number(current.amount_cents || 0);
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
      : currentAmountCents;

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

  let updatedDto: ExpenseDto;
  try {
    updatedDto = await db.transaction(async (tx) => {
      const cat =
        input.categoryId || input.categoryName
          ? await resolveOrCreateCategoryAsync(
              {
                categoryId: input.categoryId,
                categoryName: input.categoryName,
              },
              tx
            )
          : { id: Number(current.category_id), name: current.category_name };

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
          : current.attachment_size !== null && current.attachment_size !== undefined
            ? Number(current.attachment_size)
            : null;

      await tx.execute(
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
          updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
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
          input.expenseId,
        ]
      );

      const updatedRow = await tx.queryOne<ExpenseRow>(
        'SELECT * FROM expenses WHERE id = ?',
        [input.expenseId]
      );
      if (!updatedRow) {
        throw new FinanceServiceError('Dépense introuvable.', 404);
      }

      await syncExpenseCashMovementAsync(updatedRow, input.actorId, tx);

      await recordAuditLogAsync(
        {
          actorRole: 'ADMIN',
          actorId: input.actorId,
          actorLabel: input.actorLabel,
          action: 'EXPENSE_UPDATE',
          targetType: 'EXPENSE',
          targetId: input.expenseId,
          details: {
            previousAmountCents: currentAmountCents,
            newAmountCents: amountCents,
            previousStatus: current.payment_status,
            newStatus: paymentStatus,
          },
          ipAddress: input.ipAddress,
        },
        tx
      );

      return mapExpenseRow(updatedRow);
    });
  } catch (err) {
    if (newAttachment && fs.existsSync(newAttachment.writtenPath)) {
      fs.unlinkSync(newAttachment.writtenPath);
    }
    throw err;
  }

  if (previousStoredFilename && (newAttachment || input.removeAttachment)) {
    try {
      const oldPath = resolveSafeDocumentPath(previousStoredFilename);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    } catch {
      // Non-fatal cleanup
    }
  }

  return updatedDto;
}

export async function deleteExpenseAsync(input: {
  expenseId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  const deleted = await db.transaction(async (tx) => {
    const current = await tx.queryOne<ExpenseRow>(
      'SELECT * FROM expenses WHERE id = ?',
      [input.expenseId]
    );
    if (!current) {
      throw new FinanceServiceError('Dépense introuvable.', 404);
    }

    await tx.execute(
      "DELETE FROM cash_movements WHERE source_type = 'EXPENSE' AND source_id = ?",
      [input.expenseId]
    );
    await tx.execute('DELETE FROM expenses WHERE id = ?', [input.expenseId]);

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'EXPENSE_DELETE',
        targetType: 'EXPENSE',
        targetId: input.expenseId,
        details: {
          description: current.description,
          amountCents: Number(current.amount_cents || 0),
          categoryName: current.category_name,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );

    return current.attachment_stored_filename;
  });

  if (deleted) {
    try {
      const filePath = resolveSafeDocumentPath(deleted);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Non-fatal cleanup
    }
  }
}

export async function getExpenseAttachmentForDownloadAsync(
  expenseId: number
): Promise<{
  filePath: string;
  mimeType: string;
  originalFilename: string;
  fileSize: number;
}> {
  const db = await getAsyncDb();
  const row = await db.queryOne<{
    attachment_stored_filename: string | null;
    attachment_mime_type: string | null;
    attachment_original_filename: string | null;
    attachment_size: number | string | null;
  }>(
    `SELECT attachment_stored_filename, attachment_mime_type,
            attachment_original_filename, attachment_size
     FROM expenses
     WHERE id = ?`,
    [expenseId]
  );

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
    fileSize: row.attachment_size ? Number(row.attachment_size) : stat.size,
  };
}
