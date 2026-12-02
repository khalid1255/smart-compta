import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';
import { DocumentServiceError } from './documents.service.ts';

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

const FRENCH_MONTHS: readonly string[] = [
  '01 - Janvier',
  '02 - Février',
  '03 - Mars',
  '04 - Avril',
  '05 - Mai',
  '06 - Juin',
  '07 - Juillet',
  '08 - Août',
  '09 - Septembre',
  '10 - Octobre',
  '11 - Novembre',
  '12 - Décembre',
];

function assertCompanyRow(companyId: number): {
  id: number;
  company_name: string;
  if_number: string;
} {
  const db = getDb();
  const row = db
    .prepare('SELECT id, company_name, if_number FROM companies WHERE id = ?')
    .get(companyId) as
    | { id: number; company_name: string; if_number: string }
    | undefined;
  if (!row) {
    throw new DocumentServiceError('Entreprise cible introuvable.', 404);
  }
  return row;
}

// ================= GED CATEGORIES & SUBCATEGORIES =================

export function listGedCategories(options?: {
  includeInactive?: boolean;
}): GedCategoryDto[] {
  const db = getDb();
  const where = options?.includeInactive ? '' : 'WHERE is_active = 1';
  const rows = db
    .prepare(
      `SELECT id, parent_id, name, description, sort_order, is_default, is_active, created_at, updated_at
       FROM ged_categories
       ${where}
       ORDER BY COALESCE(parent_id, 0) ASC, sort_order ASC, name ASC`
    )
    .all() as Array<{
    id: number;
    parent_id: number | null;
    name: string;
    description: string | null;
    sort_order: number;
    is_default: number;
    is_active: number;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    parentId: r.parent_id,
    name: r.name,
    description: r.description,
    sortOrder: r.sort_order,
    isDefault: r.is_default === 1,
    isActive: r.is_active === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function createGedCategory(params: {
  name: string;
  parentId?: number | null;
  description?: string | null;
  sortOrder?: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): GedCategoryDto {
  const db = getDb();
  const name = params.name.trim();
  if (name.length < 2 || name.length > 90) {
    throw new DocumentServiceError(
      'Le nom de la catégorie doit contenir entre 2 et 90 caractères.',
      400
    );
  }

  let parentId: number | null = params.parentId ?? null;
  if (parentId !== null) {
    const parent = db
      .prepare('SELECT id FROM ged_categories WHERE id = ?')
      .get(parentId) as { id: number } | undefined;
    if (!parent) {
      throw new DocumentServiceError('Catégorie parente introuvable.', 404);
    }
  }

  const dup = db
    .prepare(
      `SELECT id FROM ged_categories
       WHERE COALESCE(parent_id, 0) = COALESCE(?, 0) AND lower(name) = lower(?)`
    )
    .get(parentId, name) as { id: number } | undefined;
  if (dup) {
    throw new DocumentServiceError(
      'Une catégorie ou sous-catégorie du même nom existe déjà à ce niveau.',
      409
    );
  }

  const sortOrder = Number.isFinite(params.sortOrder)
    ? Math.floor(Number(params.sortOrder))
    : 50;
  const description = params.description?.trim() || null;

  const info = db
    .prepare(
      `INSERT INTO ged_categories (parent_id, name, description, sort_order, is_default, is_active)
       VALUES (?, ?, ?, ?, 0, 1)`
    )
    .run(parentId, name, description, sortOrder);

  // Also keep Phase 3 document_categories synced for top-level categories
  if (parentId === null) {
    db.prepare(
      'INSERT OR IGNORE INTO document_categories (name, is_default) VALUES (?, 0)'
    ).run(name);
  }

  const createdId = Number(info.lastInsertRowid);
  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'GED_CATEGORY_CREATE',
    targetType: 'ged_category',
    targetId: createdId,
    details: { name, parentId },
    ipAddress: params.ipAddress,
  });

  const all = listGedCategories({ includeInactive: true });
  const created = all.find((c) => c.id === createdId);
  if (!created) {
    throw new DocumentServiceError('Catégorie créée introuvable.', 500);
  }
  return created;
}

export function updateGedCategory(params: {
  categoryId: number;
  name?: string;
  parentId?: number | null;
  description?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): GedCategoryDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM ged_categories WHERE id = ?')
    .get(params.categoryId) as
    | {
        id: number;
        parent_id: number | null;
        name: string;
        description: string | null;
        sort_order: number;
        is_default: number;
        is_active: number;
      }
    | undefined;

  if (!existing) {
    throw new DocumentServiceError('Catégorie GED introuvable.', 404);
  }

  const nextName = params.name !== undefined ? params.name.trim() : existing.name;
  if (nextName.length < 2 || nextName.length > 90) {
    throw new DocumentServiceError(
      'Le nom de la catégorie doit contenir entre 2 et 90 caractères.',
      400
    );
  }

  const nextParentId =
    params.parentId !== undefined ? params.parentId : existing.parent_id;
  if (nextParentId === params.categoryId) {
    throw new DocumentServiceError(
      'Une catégorie ne peut pas être son propre parent.',
      400
    );
  }
  if (nextParentId !== null) {
    const parent = db
      .prepare('SELECT id FROM ged_categories WHERE id = ?')
      .get(nextParentId) as { id: number } | undefined;
    if (!parent) {
      throw new DocumentServiceError('Catégorie parente introuvable.', 404);
    }
  }

  const dup = db
    .prepare(
      `SELECT id FROM ged_categories
       WHERE COALESCE(parent_id, 0) = COALESCE(?, 0)
         AND lower(name) = lower(?)
         AND id != ?`
    )
    .get(nextParentId, nextName, params.categoryId) as { id: number } | undefined;
  if (dup) {
    throw new DocumentServiceError(
      'Une catégorie du même nom existe déjà à ce niveau.',
      409
    );
  }

  const nextDesc =
    params.description !== undefined
      ? params.description?.trim() || null
      : existing.description;
  const nextSort =
    params.sortOrder !== undefined
      ? Math.floor(Number(params.sortOrder))
      : existing.sort_order;
  const nextActive =
    params.isActive !== undefined ? (params.isActive ? 1 : 0) : existing.is_active;

  db.transaction(() => {
    db.prepare(
      `UPDATE ged_categories
       SET parent_id = ?, name = ?, description = ?, sort_order = ?, is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextParentId, nextName, nextDesc, nextSort, nextActive, params.categoryId);

    if (nextName !== existing.name) {
      db.prepare(
        `UPDATE documents SET category = ?, updated_at = datetime('now') WHERE category = ?`
      ).run(nextName, existing.name);
      db.prepare(
        `UPDATE document_folders SET category_name = ?, name = CASE WHEN folder_type = 'CATEGORY' THEN ? ELSE name END WHERE category_name = ?`
      ).run(nextName, nextName, existing.name);
    }
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'GED_CATEGORY_UPDATE',
    targetType: 'ged_category',
    targetId: params.categoryId,
    details: { previousName: existing.name, name: nextName, isActive: nextActive === 1 },
    ipAddress: params.ipAddress,
  });

  const all = listGedCategories({ includeInactive: true });
  return all.find((c) => c.id === params.categoryId)!;
}

export function deleteGedCategory(params: {
  categoryId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, name, is_default FROM ged_categories WHERE id = ?')
    .get(params.categoryId) as
    | { id: number; name: string; is_default: number }
    | undefined;

  if (!existing) {
    throw new DocumentServiceError('Catégorie GED introuvable.', 404);
  }
  if (existing.is_default === 1) {
    throw new DocumentServiceError(
      'Les catégories initiales du cabinet ne peuvent pas être supprimées (vous pouvez les renommer ou les désactiver).',
      400
    );
  }

  const used = db
    .prepare('SELECT COUNT(*) as total FROM documents WHERE category = ?')
    .get(existing.name) as { total: number };
  if ((used.total ?? 0) > 0) {
    throw new DocumentServiceError(
      'Impossible de supprimer une catégorie contenant déjà des documents.',
      400
    );
  }

  db.prepare('DELETE FROM ged_categories WHERE id = ?').run(params.categoryId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'GED_CATEGORY_DELETE',
    targetType: 'ged_category',
    targetId: params.categoryId,
    details: { name: existing.name },
    ipAddress: params.ipAddress,
  });
}

// ================= DIGITAL FOLDERS PER COMPANY =================

function getFolderByIdRaw(folderId: number): {
  id: number;
  company_id: number;
  parent_id: number | null;
  name: string;
  folder_type: DocumentFolderType;
  year: number | null;
  month: number | null;
  category_name: string | null;
  is_system: number;
  created_at: string;
  updated_at: string;
} | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM document_folders WHERE id = ?')
    .get(folderId) as any;
  return row || null;
}

export function getOrCreateCompanyRootFolder(
  companyId: number,
  actorId: number | null = null
): number {
  const db = getDb();
  const company = assertCompanyRow(companyId);

  const existing = db
    .prepare(
      `SELECT id FROM document_folders
       WHERE company_id = ? AND parent_id IS NULL AND folder_type = 'COMPANY_ROOT'`
    )
    .get(companyId) as { id: number } | undefined;

  if (existing) {
    return existing.id;
  }

  const res = db
    .prepare(
      `INSERT OR IGNORE INTO document_folders (
        company_id, parent_id, name, folder_type, is_system, created_by_admin_id
      ) VALUES (?, NULL, ?, 'COMPANY_ROOT', 1, ?)`
    )
    .run(companyId, `Dossier ${company.company_name}`, actorId);

  if (res.changes > 0) {
    return Number(res.lastInsertRowid);
  }

  const retry = db
    .prepare(
      `SELECT id FROM document_folders
       WHERE company_id = ? AND parent_id IS NULL AND folder_type = 'COMPANY_ROOT'`
    )
    .get(companyId) as { id: number };
  return retry.id;
}

export function ensureCompanyDigitalFolderTree(params: {
  companyId: number;
  year?: number;
  includeMonths?: boolean;
  includeCategories?: boolean;
  actorId?: number | null;
  actorLabel?: string;
  ipAddress?: string | null;
}): DocumentFolderDto[] {
  const db = getDb();
  assertCompanyRow(params.companyId);
  const targetYear =
    params.year && params.year >= 2000 && params.year <= 2100
      ? Math.floor(params.year)
      : new Date().getUTCFullYear();

  const includeMonths = params.includeMonths !== false;
  const includeCategories = params.includeCategories !== false;

  db.transaction(() => {
    const rootId = getOrCreateCompanyRootFolder(
      params.companyId,
      params.actorId ?? null
    );

    // Ensure Year folder
    let yearRow = db
      .prepare(
        `SELECT id FROM document_folders
         WHERE company_id = ? AND parent_id = ? AND folder_type = 'YEAR' AND year = ?`
      )
      .get(params.companyId, rootId, targetYear) as { id: number } | undefined;

    if (!yearRow) {
      const yRes = db
        .prepare(
          `INSERT OR IGNORE INTO document_folders (
            company_id, parent_id, name, folder_type, year, is_system, created_by_admin_id
          ) VALUES (?, ?, ?, 'YEAR', ?, 1, ?)`
        )
        .run(
          params.companyId,
          rootId,
          String(targetYear),
          targetYear,
          params.actorId ?? null
        );
      if (yRes.changes > 0) {
        yearRow = { id: Number(yRes.lastInsertRowid) };
      } else {
        yearRow = db
          .prepare(
            `SELECT id FROM document_folders
             WHERE company_id = ? AND parent_id = ? AND lower(name) = lower(?)`
          )
          .get(params.companyId, rootId, String(targetYear)) as { id: number };
      }
    }

    if (includeMonths && yearRow) {
      const insMonth = db.prepare(
        `INSERT OR IGNORE INTO document_folders (
          company_id, parent_id, name, folder_type, year, month, is_system, created_by_admin_id
        ) VALUES (?, ?, ?, 'MONTH', ?, ?, 0, ?)`
      );
      FRENCH_MONTHS.forEach((label, idx) => {
        insMonth.run(
          params.companyId,
          yearRow!.id,
          label,
          targetYear,
          idx + 1,
          params.actorId ?? null
        );
      });
    }

    if (includeCategories && yearRow) {
      const categories = listGedCategories();
      const insCat = db.prepare(
        `INSERT OR IGNORE INTO document_folders (
          company_id, parent_id, name, folder_type, year, category_name, is_system, created_by_admin_id
        ) VALUES (?, ?, ?, 'CATEGORY', ?, ?, 0, ?)`
      );
      for (const cat of categories) {
        if (cat.parentId === null) {
          insCat.run(
            params.companyId,
            yearRow.id,
            cat.name,
            targetYear,
            cat.name,
            params.actorId ?? null
          );
        }
      }
    }
  })();

  if (params.actorLabel) {
    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: params.actorId ?? null,
      actorLabel: params.actorLabel,
      action: 'DOCUMENT_FOLDER_INIT',
      targetType: 'company',
      targetId: params.companyId,
      details: { year: targetYear, includeMonths, includeCategories },
      ipAddress: params.ipAddress ?? null,
    });
  }

  return listCompanyFolderTree(params.companyId);
}

export function resolveOrCreateAutoFolderForDocument(params: {
  companyId: number;
  year: number;
  month?: number | null;
  category: string;
  actorId?: number | null;
}): number {
  const db = getDb();
  const rootId = getOrCreateCompanyRootFolder(
    params.companyId,
    params.actorId ?? null
  );

  // 1. Year folder
  let yearFolder = db
    .prepare(
      `SELECT id FROM document_folders
       WHERE company_id = ? AND parent_id = ? AND lower(name) = lower(?)`
    )
    .get(params.companyId, rootId, String(params.year)) as
    | { id: number }
    | undefined;

  if (!yearFolder) {
    const yRes = db
      .prepare(
        `INSERT OR IGNORE INTO document_folders (
          company_id, parent_id, name, folder_type, year, is_system, created_by_admin_id
        ) VALUES (?, ?, ?, 'YEAR', ?, 1, ?)`
      )
      .run(
        params.companyId,
        rootId,
        String(params.year),
        params.year,
        params.actorId ?? null
      );
    yearFolder =
      yRes.changes > 0
        ? { id: Number(yRes.lastInsertRowid) }
        : (db
            .prepare(
              `SELECT id FROM document_folders
               WHERE company_id = ? AND parent_id = ? AND lower(name) = lower(?)`
            )
            .get(params.companyId, rootId, String(params.year)) as {
            id: number;
          });
  }

  // 2. Category folder inside the Year folder
  const catName = params.category.trim();
  let catFolder = db
    .prepare(
      `SELECT id FROM document_folders
       WHERE company_id = ? AND parent_id = ? AND lower(name) = lower(?)`
    )
    .get(params.companyId, yearFolder.id, catName) as
    | { id: number }
    | undefined;

  if (!catFolder) {
    const cRes = db
      .prepare(
        `INSERT OR IGNORE INTO document_folders (
          company_id, parent_id, name, folder_type, year, category_name, is_system, created_by_admin_id
        ) VALUES (?, ?, ?, 'CATEGORY', ?, ?, 0, ?)`
      )
      .run(
        params.companyId,
        yearFolder.id,
        catName,
        params.year,
        catName,
        params.actorId ?? null
      );
    catFolder =
      cRes.changes > 0
        ? { id: Number(cRes.lastInsertRowid) }
        : (db
            .prepare(
              `SELECT id FROM document_folders
               WHERE company_id = ? AND parent_id = ? AND lower(name) = lower(?)`
            )
            .get(params.companyId, yearFolder.id, catName) as {
            id: number;
          });
  }

  return catFolder.id;
}

export function listCompanyFolderTree(
  companyId: number,
  options?: { includeArchivedDocs?: boolean }
): DocumentFolderDto[] {
  const db = getDb();
  assertCompanyRow(companyId);

  const archivedFilter = options?.includeArchivedDocs
    ? ''
    : 'AND d.is_archived = 0';

  const rows = db
    .prepare(
      `SELECT f.id, f.company_id, f.parent_id, f.name, f.folder_type,
              f.year, f.month, f.category_name, f.is_system, f.created_at, f.updated_at,
              COUNT(d.id) as document_count
       FROM document_folders f
       LEFT JOIN documents d ON d.folder_id = f.id ${archivedFilter}
       WHERE f.company_id = ?
       GROUP BY f.id
       ORDER BY COALESCE(f.parent_id, 0) ASC, f.year DESC, f.month ASC, f.name ASC`
    )
    .all(companyId) as Array<{
    id: number;
    company_id: number;
    parent_id: number | null;
    name: string;
    folder_type: DocumentFolderType;
    year: number | null;
    month: number | null;
    category_name: string | null;
    is_system: number;
    created_at: string;
    updated_at: string;
    document_count: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    parentId: r.parent_id,
    name: r.name,
    folderType: r.folder_type,
    year: r.year,
    month: r.month,
    categoryName: r.category_name,
    isSystem: r.is_system === 1,
    documentCount: r.document_count ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function createDocumentFolder(params: {
  companyId: number;
  parentId?: number | null;
  name: string;
  folderType?: DocumentFolderType;
  year?: number | null;
  month?: number | null;
  categoryName?: string | null;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentFolderDto {
  const db = getDb();
  assertCompanyRow(params.companyId);

  const name = params.name.trim();
  if (name.length < 1 || name.length > 120) {
    throw new DocumentServiceError(
      'Le nom du dossier doit contenir entre 1 et 120 caractères.',
      400
    );
  }
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new DocumentServiceError(
      'Le nom du dossier contient des caractères interdits.',
      400
    );
  }

  let parentId: number | null = params.parentId ?? null;
  if (parentId !== null) {
    const parent = getFolderByIdRaw(parentId);
    if (!parent || parent.company_id !== params.companyId) {
      throw new DocumentServiceError(
        'Dossier parent introuvable pour cette entreprise.',
        404
      );
    }
  } else {
    parentId = getOrCreateCompanyRootFolder(params.companyId, params.actorId);
  }

  const dup = db
    .prepare(
      `SELECT id FROM document_folders
       WHERE company_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0) AND lower(name) = lower(?)`
    )
    .get(params.companyId, parentId, name) as { id: number } | undefined;
  if (dup) {
    throw new DocumentServiceError(
      'Un dossier portant ce nom existe déjà à cet emplacement.',
      409
    );
  }

  const folderType: DocumentFolderType = params.folderType || 'CUSTOM';
  const res = db
    .prepare(
      `INSERT INTO document_folders (
        company_id, parent_id, name, folder_type, year, month, category_name, is_system, created_by_admin_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      params.companyId,
      parentId,
      name,
      folderType,
      params.year ?? null,
      params.month ?? null,
      params.categoryName?.trim() || null,
      params.actorId
    );

  const createdId = Number(res.lastInsertRowid);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_FOLDER_CREATE',
    targetType: 'company',
    targetId: params.companyId,
    details: { folderId: createdId, parentId, name, folderType },
    ipAddress: params.ipAddress,
  });

  const tree = listCompanyFolderTree(params.companyId, {
    includeArchivedDocs: true,
  });
  return tree.find((f) => f.id === createdId)!;
}

export function renameDocumentFolder(params: {
  folderId: number;
  name: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): DocumentFolderDto {
  const db = getDb();
  const existing = getFolderByIdRaw(params.folderId);
  if (!existing) {
    throw new DocumentServiceError('Dossier introuvable.', 404);
  }

  const name = params.name.trim();
  if (name.length < 1 || name.length > 120) {
    throw new DocumentServiceError(
      'Le nom du dossier doit contenir entre 1 et 120 caractères.',
      400
    );
  }
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new DocumentServiceError(
      'Le nom du dossier contient des caractères interdits.',
      400
    );
  }

  const dup = db
    .prepare(
      `SELECT id FROM document_folders
       WHERE company_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0)
         AND lower(name) = lower(?) AND id != ?`
    )
    .get(existing.company_id, existing.parent_id, name, params.folderId) as
    | { id: number }
    | undefined;
  if (dup) {
    throw new DocumentServiceError(
      'Un dossier du même nom existe déjà à cet emplacement.',
      409
    );
  }

  db.prepare(
    `UPDATE document_folders
     SET name = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(name, params.folderId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_FOLDER_RENAME',
    targetType: 'company',
    targetId: existing.company_id,
    details: { folderId: params.folderId, previousName: existing.name, name },
    ipAddress: params.ipAddress,
  });

  const tree = listCompanyFolderTree(existing.company_id, {
    includeArchivedDocs: true,
  });
  return tree.find((f) => f.id === params.folderId)!;
}

export function deleteDocumentFolder(params: {
  folderId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = getFolderByIdRaw(params.folderId);
  if (!existing) {
    throw new DocumentServiceError('Dossier introuvable.', 404);
  }
  if (existing.folder_type === 'COMPANY_ROOT') {
    throw new DocumentServiceError(
      'Le dossier racine de l’entreprise ne peut pas être supprimé.',
      400
    );
  }

  const childDocs = db
    .prepare('SELECT COUNT(*) as total FROM documents WHERE folder_id = ?')
    .get(params.folderId) as { total: number };
  if ((childDocs.total ?? 0) > 0) {
    throw new DocumentServiceError(
      'Impossible de supprimer un dossier contenant des documents. Déplacez-les d’abord.',
      400
    );
  }

  const childFolders = db
    .prepare('SELECT COUNT(*) as total FROM document_folders WHERE parent_id = ?')
    .get(params.folderId) as { total: number };
  if ((childFolders.total ?? 0) > 0) {
    throw new DocumentServiceError(
      'Impossible de supprimer un dossier contenant des sous-dossiers.',
      400
    );
  }

  db.prepare('DELETE FROM document_folders WHERE id = ?').run(params.folderId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'DOCUMENT_FOLDER_DELETE',
    targetType: 'company',
    targetId: existing.company_id,
    details: { folderId: params.folderId, name: existing.name },
    ipAddress: params.ipAddress,
  });
}

export function buildFolderPathLabel(
  folderId: number | null,
  companyId: number
): string | null {
  if (!folderId) return null;
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, parent_id, name FROM document_folders WHERE company_id = ?'
    )
    .all(companyId) as Array<{
    id: number;
    parent_id: number | null;
    name: string;
  }>;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const parts: string[] = [];
  let cursor = byId.get(folderId);
  let guard = 0;
  while (cursor && guard < 15) {
    parts.unshift(cursor.name);
    cursor = cursor.parent_id ? byId.get(cursor.parent_id) : undefined;
    guard++;
  }
  return parts.length > 0 ? parts.join(' / ') : null;
}
