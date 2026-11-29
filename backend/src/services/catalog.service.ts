import { getDb } from '../database/connection.ts';
import { recordAuditLog } from './audit.service.ts';

export class CatalogServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CatalogServiceError';
    this.statusCode = statusCode;
  }
}

export type PricingMode = 'FIXED' | 'VARIABLE' | 'MANUAL' | 'ON_REQUEST';

export const PRICING_MODE_LABELS: Record<PricingMode, string> = {
  FIXED: 'Prix fixe',
  VARIABLE: 'Prix variable',
  ON_REQUEST: 'Prix sur demande',
  MANUAL: 'Prix personnalisé par devis',
};

export interface ServiceCategoryDto {
  id: number;
  code: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  servicesCount: number;
  activeServicesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceItemDto {
  id: number;
  categoryId: number | null;
  categoryName: string | null;
  name: string;
  description: string | null;
  pricingMode: PricingMode;
  defaultPrice: number | null;
  unitLabel: string;
  isActive: boolean;
  isArchived: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListServicesParams {
  categoryId?: number;
  pricingMode?: string;
  status?: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface ListServicesResult {
  items: ServiceItemDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function slugifyCode(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'CATEGORIE';
}

function normalizePrice(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value < 0 || value > 100_000_000) {
    throw new CatalogServiceError(
      'Prix invalide : le montant doit être un nombre positif valide.',
      400
    );
  }
  return Math.round(value * 100) / 100;
}

function mapCategoryRow(row: {
  id: number;
  code: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_active: number;
  services_count: number;
  active_services_count: number;
  created_at: string;
  updated_at: string;
}): ServiceCategoryDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    sortOrder: row.sort_order,
    isActive: row.is_active === 1,
    servicesCount: row.services_count ?? 0,
    activeServicesCount: row.active_services_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapServiceRow(row: {
  id: number;
  category_id: number | null;
  category_name: string | null;
  name: string;
  description: string | null;
  pricing_mode: PricingMode;
  default_price: number | null;
  unit_label: string | null;
  is_active: number;
  is_archived: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}): ServiceItemDto {
  return {
    id: row.id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    name: row.name,
    description: row.description,
    pricingMode: row.pricing_mode,
    defaultPrice: row.default_price,
    unitLabel: row.unit_label || 'Forfait',
    isActive: row.is_active === 1,
    isArchived: row.is_archived === 1,
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listCategories(options?: {
  includeInactive?: boolean;
}): ServiceCategoryDto[] {
  const db = getDb();
  const where = options?.includeInactive ? '' : 'WHERE c.is_active = 1';
  const rows = db
    .prepare(
      `SELECT c.id, c.code, c.name, c.description, c.sort_order, c.is_active,
              c.created_at, c.updated_at,
              COUNT(CASE WHEN s.is_archived = 0 THEN 1 END) as services_count,
              COUNT(CASE WHEN s.is_archived = 0 AND s.is_active = 1 THEN 1 END) as active_services_count
       FROM service_categories c
       LEFT JOIN service_catalog s ON s.category_id = c.id
       ${where}
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.name ASC`
    )
    .all() as Array<any>;

  return rows.map(mapCategoryRow);
}

export function createCategory(params: {
  name: string;
  description?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ServiceCategoryDto {
  const db = getDb();
  const cleanName = params.name.trim();
  if (cleanName.length < 2) {
    throw new CatalogServiceError(
      'Le nom de la catégorie doit contenir au moins 2 caractères.',
      400
    );
  }

  const duplicate = db
    .prepare('SELECT id FROM service_categories WHERE lower(name) = lower(?)')
    .get(cleanName) as { id: number } | undefined;
  if (duplicate) {
    throw new CatalogServiceError('Une catégorie portant ce nom existe déjà.', 409);
  }

  let code = slugifyCode(cleanName);
  const codeExists = db
    .prepare('SELECT id FROM service_categories WHERE code = ?')
    .get(code) as { id: number } | undefined;
  if (codeExists) {
    code = `${code}_${Date.now().toString().slice(-4)}`;
  }

  const maxSortRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) as maxSort FROM service_categories')
    .get() as { maxSort: number };
  const sortOrder =
    params.sortOrder !== undefined && Number.isFinite(params.sortOrder)
      ? Math.max(0, Math.floor(params.sortOrder))
      : maxSortRow.maxSort + 1;

  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  const res = db
    .prepare(
      `INSERT INTO service_categories (code, name, description, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(code, cleanName, cleanDesc, sortOrder, params.isActive === false ? 0 : 1);

  const id = Number(res.lastInsertRowid);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CATALOG_CATEGORY_CREATE',
    targetType: 'service_category',
    targetId: id,
    details: { name: cleanName },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(
      `SELECT c.id, c.code, c.name, c.description, c.sort_order, c.is_active,
              c.created_at, c.updated_at, 0 as services_count, 0 as active_services_count
       FROM service_categories c
       WHERE c.id = ?`
    )
    .get(id) as any;

  return mapCategoryRow(row);
}

export function updateCategory(params: {
  id: number;
  name: string;
  description?: string | null;
  sortOrder?: number;
  isActive: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ServiceCategoryDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, sort_order FROM service_categories WHERE id = ?')
    .get(params.id) as { id: number; sort_order: number } | undefined;

  if (!existing) {
    throw new CatalogServiceError('Catégorie de service introuvable.', 404);
  }

  const cleanName = params.name.trim();
  const duplicate = db
    .prepare(
      'SELECT id FROM service_categories WHERE lower(name) = lower(?) AND id != ?'
    )
    .get(cleanName, params.id) as { id: number } | undefined;
  if (duplicate) {
    throw new CatalogServiceError('Une autre catégorie porte déjà ce nom.', 409);
  }

  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;
  const sortOrder =
    params.sortOrder !== undefined && Number.isFinite(params.sortOrder)
      ? Math.max(0, Math.floor(params.sortOrder))
      : existing.sort_order;

  db.prepare(
    `UPDATE service_categories
     SET name = ?,
         description = ?,
         sort_order = ?,
         is_active = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(cleanName, cleanDesc, sortOrder, params.isActive ? 1 : 0, params.id);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CATALOG_CATEGORY_UPDATE',
    targetType: 'service_category',
    targetId: params.id,
    details: { name: cleanName, isActive: params.isActive },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(
      `SELECT c.id, c.code, c.name, c.description, c.sort_order, c.is_active,
              c.created_at, c.updated_at,
              COUNT(CASE WHEN s.is_archived = 0 THEN 1 END) as services_count,
              COUNT(CASE WHEN s.is_archived = 0 AND s.is_active = 1 THEN 1 END) as active_services_count
       FROM service_categories c
       LEFT JOIN service_catalog s ON s.category_id = c.id
       WHERE c.id = ?
       GROUP BY c.id`
    )
    .get(params.id) as any;

  return mapCategoryRow(row);
}

export function deleteCategory(params: {
  id: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, name FROM service_categories WHERE id = ?')
    .get(params.id) as { id: number; name: string } | undefined;
  if (!existing) {
    throw new CatalogServiceError('Catégorie introuvable.', 404);
  }

  const linked = db
    .prepare('SELECT COUNT(*) as cnt FROM service_catalog WHERE category_id = ?')
    .get(params.id) as { cnt: number };

  if (linked.cnt > 0) {
    throw new CatalogServiceError(
      'Impossible de supprimer une catégorie contenant encore des prestations. Réaffectez ou supprimez ses prestations au préalable.',
      409
    );
  }

  db.prepare('DELETE FROM service_categories WHERE id = ?').run(params.id);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CATALOG_CATEGORY_DELETE',
    targetType: 'service_category',
    targetId: params.id,
    details: { name: existing.name },
    ipAddress: params.ipAddress,
  });
}

export function listServices(params: ListServicesParams): ListServicesResult {
  const db = getDb();
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(params.pageSize || 50)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.status === 'ARCHIVED') {
    where.push('s.is_archived = 1');
  } else if (params.status === 'ACTIVE') {
    where.push('s.is_archived = 0 AND s.is_active = 1');
  } else if (params.status === 'INACTIVE') {
    where.push('s.is_archived = 0 AND s.is_active = 0');
  } else {
    where.push('s.is_archived = 0');
  }

  if (params.categoryId && params.categoryId > 0) {
    where.push('s.category_id = ?');
    sqlParams.push(params.categoryId);
  }

  if (params.pricingMode && params.pricingMode !== 'ALL') {
    where.push('s.pricing_mode = ?');
    sqlParams.push(params.pricingMode);
  }

  const search = params.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(s.name LIKE ? OR COALESCE(s.description, '') LIKE ? OR COALESCE(c.name, '') LIKE ?)`
    );
    sqlParams.push(pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM service_catalog s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${whereSql}`
    )
    .get(...sqlParams) as { total: number };

  const rows = db
    .prepare(
      `SELECT s.id, s.category_id, c.name as category_name, s.name, s.description,
              s.pricing_mode, s.default_price, s.unit_label, s.is_active,
              s.is_archived, s.sort_order, s.created_at, s.updated_at
       FROM service_catalog s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${whereSql}
       ORDER BY COALESCE(c.sort_order, 999) ASC, s.sort_order ASC, s.name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, pageSize, offset) as Array<any>;

  const total = totalRow.total ?? 0;

  return {
    items: rows.map(mapServiceRow),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export function createService(params: {
  categoryId: number;
  name: string;
  description?: string | null;
  pricingMode: PricingMode;
  defaultPrice?: number | null;
  unitLabel?: string | null;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ServiceItemDto {
  const db = getDb();

  const category = db
    .prepare('SELECT id, name FROM service_categories WHERE id = ?')
    .get(params.categoryId) as { id: number; name: string } | undefined;
  if (!category) {
    throw new CatalogServiceError('Catégorie cible introuvable.', 404);
  }

  const cleanName = params.name.trim();
  if (cleanName.length < 2) {
    throw new CatalogServiceError(
      'Le nom de la prestation doit contenir au moins 2 caractères.',
      400
    );
  }

  const validatedPrice = normalizePrice(params.defaultPrice);
  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;
  const cleanUnit =
    params.unitLabel && params.unitLabel.trim().length > 0
      ? params.unitLabel.trim()
      : 'Forfait';

  const maxSort = db
    .prepare(
      'SELECT COALESCE(MAX(sort_order), 0) as m FROM service_catalog WHERE category_id = ?'
    )
    .get(params.categoryId) as { m: number };

  const res = db
    .prepare(
      `INSERT INTO service_catalog (
        category_id, name, description, pricing_mode, default_price, unit_label, is_active, is_archived, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      params.categoryId,
      cleanName,
      cleanDesc,
      params.pricingMode,
      validatedPrice,
      cleanUnit,
      params.isActive === false ? 0 : 1,
      maxSort.m + 1
    );

  const id = Number(res.lastInsertRowid);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CATALOG_SERVICE_CREATE',
    targetType: 'service_catalog',
    targetId: id,
    details: {
      name: cleanName,
      category: category.name,
      pricingMode: params.pricingMode,
      defaultPrice: validatedPrice,
    },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(
      `SELECT s.id, s.category_id, c.name as category_name, s.name, s.description,
              s.pricing_mode, s.default_price, s.unit_label, s.is_active,
              s.is_archived, s.sort_order, s.created_at, s.updated_at
       FROM service_catalog s
       LEFT JOIN service_categories c ON c.id = s.category_id
       WHERE s.id = ?`
    )
    .get(id) as any;

  return mapServiceRow(row);
}

export function updateService(params: {
  id: number;
  categoryId: number;
  name: string;
  description?: string | null;
  pricingMode: PricingMode;
  defaultPrice?: number | null;
  unitLabel?: string | null;
  isActive: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ServiceItemDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id FROM service_catalog WHERE id = ?')
    .get(params.id) as { id: number } | undefined;
  if (!existing) {
    throw new CatalogServiceError('Prestation introuvable.', 404);
  }

  const category = db
    .prepare('SELECT id, name FROM service_categories WHERE id = ?')
    .get(params.categoryId) as { id: number; name: string } | undefined;
  if (!category) {
    throw new CatalogServiceError('Catégorie cible introuvable.', 404);
  }

  const cleanName = params.name.trim();
  const validatedPrice = normalizePrice(params.defaultPrice);
  const cleanDesc =
    params.description && params.description.trim().length > 0
      ? params.description.trim()
      : null;
  const cleanUnit =
    params.unitLabel && params.unitLabel.trim().length > 0
      ? params.unitLabel.trim()
      : 'Forfait';

  db.prepare(
    `UPDATE service_catalog
     SET category_id = ?,
         name = ?,
         description = ?,
         pricing_mode = ?,
         default_price = ?,
         unit_label = ?,
         is_active = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    params.categoryId,
    cleanName,
    cleanDesc,
    params.pricingMode,
    validatedPrice,
    cleanUnit,
    params.isActive ? 1 : 0,
    params.id
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CATALOG_SERVICE_UPDATE',
    targetType: 'service_catalog',
    targetId: params.id,
    details: {
      name: cleanName,
      category: category.name,
      pricingMode: params.pricingMode,
      defaultPrice: validatedPrice,
      isActive: params.isActive,
    },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(
      `SELECT s.id, s.category_id, c.name as category_name, s.name, s.description,
              s.pricing_mode, s.default_price, s.unit_label, s.is_active,
              s.is_archived, s.sort_order, s.created_at, s.updated_at
       FROM service_catalog s
       LEFT JOIN service_categories c ON c.id = s.category_id
       WHERE s.id = ?`
    )
    .get(params.id) as any;

  return mapServiceRow(row);
}

export function archiveService(params: {
  id: number;
  archived: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ServiceItemDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, name FROM service_catalog WHERE id = ?')
    .get(params.id) as { id: number; name: string } | undefined;
  if (!existing) {
    throw new CatalogServiceError('Prestation introuvable.', 404);
  }

  db.prepare(
    `UPDATE service_catalog
     SET is_archived = ?,
         is_active = CASE WHEN ? = 1 THEN 0 ELSE 1 END,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(params.archived ? 1 : 0, params.archived ? 1 : 0, params.id);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: params.archived ? 'CATALOG_SERVICE_ARCHIVE' : 'CATALOG_SERVICE_RESTORE',
    targetType: 'service_catalog',
    targetId: params.id,
    details: { name: existing.name },
    ipAddress: params.ipAddress,
  });

  const row = db
    .prepare(
      `SELECT s.id, s.category_id, c.name as category_name, s.name, s.description,
              s.pricing_mode, s.default_price, s.unit_label, s.is_active,
              s.is_archived, s.sort_order, s.created_at, s.updated_at
       FROM service_catalog s
       LEFT JOIN service_categories c ON c.id = s.category_id
       WHERE s.id = ?`
    )
    .get(params.id) as any;

  return mapServiceRow(row);
}

export function deleteService(params: {
  id: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, name FROM service_catalog WHERE id = ?')
    .get(params.id) as { id: number; name: string } | undefined;
  if (!existing) {
    throw new CatalogServiceError('Prestation introuvable.', 404);
  }

  const usedInQuotes = db
    .prepare('SELECT COUNT(*) as cnt FROM quotation_items WHERE service_id = ?')
    .get(params.id) as { cnt: number };

  if (usedInQuotes.cnt > 0) {
    throw new CatalogServiceError(
      'Cette prestation est liée à des devis existants. Veuillez l’archiver afin de préserver l’historique des devis.',
      409
    );
  }

  db.prepare('DELETE FROM service_catalog WHERE id = ?').run(params.id);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'CATALOG_SERVICE_DELETE',
    targetType: 'service_catalog',
    targetId: params.id,
    details: { name: existing.name },
    ipAddress: params.ipAddress,
  });
}
