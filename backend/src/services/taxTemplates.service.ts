import { getAsyncDb, getDb } from '../database/connection.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import {
  addDaysIso,
  DeadlineServiceError,
  getCasablancaToday,
  type TaxDeadlineStatus,
} from './deadlines.service.ts';

export type TemplateFrequency = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'CUSTOM';
export type TemplateScopeType = 'GLOBAL' | 'MULTI_COMPANY' | 'SINGLE_COMPANY';

export interface TaxCalendarTemplateDto {
  id: number;
  title: string;
  taxCategory: string;
  description: string | null;
  frequency: TemplateFrequency;
  customIntervalDays: number | null;
  dueDay: number;
  startDate: string;
  endDate: string | null;
  scopeType: TemplateScopeType;
  companyId: number | null;
  companyName: string | null;
  targetCompanyIds: number[];
  responsiblePerson: string | null;
  defaultStatus: 'À venir' | 'À traiter';
  isActive: boolean;
  generatedCount: number;
  createdAt: string;
  updatedAt: string;
}

const FRENCH_MONTHS = [
  'Janvier',
  'Février',
  'Mars',
  'Avril',
  'Mai',
  'Juin',
  'Juillet',
  'Août',
  'Septembre',
  'Octobre',
  'Novembre',
  'Décembre',
];

function parseJsonIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .map((x) => Number(x))
          .filter((x) => Number.isInteger(x) && x > 0)
      )
    );
  } catch {
    return [];
  }
}

function mapTemplateRow(row: {
  id: number;
  title: string;
  tax_category: string;
  description: string | null;
  frequency: TemplateFrequency;
  custom_interval_days: number | null;
  due_day: number;
  start_date: string;
  end_date: string | null;
  scope_type: TemplateScopeType;
  company_id: number | null;
  company_name: string | null;
  target_company_ids_json: string | null;
  responsible_person: string | null;
  default_status: 'À venir' | 'À traiter';
  is_active: number;
  generated_count: number;
  created_at: string;
  updated_at: string;
}): TaxCalendarTemplateDto {
  return {
    id: Number(row.id),
    title: row.title,
    taxCategory: row.tax_category,
    description: row.description,
    frequency: row.frequency,
    customIntervalDays:
      row.custom_interval_days !== null && row.custom_interval_days !== undefined
        ? Number(row.custom_interval_days)
        : null,
    dueDay: Number(row.due_day),
    startDate: row.start_date,
    endDate: row.end_date,
    scopeType: row.scope_type,
    companyId:
      row.company_id !== null && row.company_id !== undefined
        ? Number(row.company_id)
        : null,
    companyName: row.company_name,
    targetCompanyIds: parseJsonIds(row.target_company_ids_json),
    responsiblePerson: row.responsible_person,
    defaultStatus: row.default_status,
    isActive: Number(row.is_active) === 1,
    generatedCount: Number(row.generated_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listTaxTemplates(): TaxCalendarTemplateDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT t.*, c.company_name,
              (SELECT COUNT(*) FROM tax_deadlines td WHERE td.template_id = t.id) as generated_count
       FROM tax_calendar_templates t
       LEFT JOIN companies c ON c.id = t.company_id
       ORDER BY t.is_active DESC, t.id DESC`
    )
    .all() as Array<any>;

  return rows.map(mapTemplateRow);
}

export async function listTaxTemplatesAsync(
  queryable?: DbQueryable
): Promise<TaxCalendarTemplateDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const rows = await executor.queryAll<any>(
    `SELECT t.*, c.company_name,
            (SELECT COUNT(*) FROM tax_deadlines td WHERE td.template_id = t.id) as generated_count
     FROM tax_calendar_templates t
     LEFT JOIN companies c ON c.id = t.company_id
     ORDER BY t.is_active DESC, t.id DESC`
  );
  return rows.map(mapTemplateRow);
}

export function getTaxTemplateById(
  id: number
): TaxCalendarTemplateDto | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT t.*, c.company_name,
              (SELECT COUNT(*) FROM tax_deadlines td WHERE td.template_id = t.id) as generated_count
       FROM tax_calendar_templates t
       LEFT JOIN companies c ON c.id = t.company_id
       WHERE t.id = ?`
    )
    .get(id) as any;

  return row ? mapTemplateRow(row) : null;
}

export async function getTaxTemplateByIdAsync(
  id: number,
  queryable?: DbQueryable
): Promise<TaxCalendarTemplateDto | null> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const row = await executor.queryOne<any>(
    `SELECT t.*, c.company_name,
            (SELECT COUNT(*) FROM tax_deadlines td WHERE td.template_id = t.id) as generated_count
     FROM tax_calendar_templates t
     LEFT JOIN companies c ON c.id = t.company_id
     WHERE t.id = ?`,
    [id]
  );
  return row ? mapTemplateRow(row) : null;
}

function validateScopeCompanies(params: {
  scopeType: TemplateScopeType;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
}): {
  companyId: number | null;
  targetCompanyIds: number[];
} {
  const db = getDb();
  if (params.scopeType === 'GLOBAL') {
    return { companyId: null, targetCompanyIds: [] };
  }

  if (params.scopeType === 'SINGLE_COMPANY') {
    if (!params.companyId || params.companyId <= 0) {
      throw new DeadlineServiceError(
        'Veuillez sélectionner une entreprise pour ce modèle.',
        400
      );
    }
    const comp = db
      .prepare('SELECT id FROM companies WHERE id = ?')
      .get(params.companyId) as { id: number } | undefined;
    if (!comp) {
      throw new DeadlineServiceError('Entreprise introuvable.', 404);
    }
    return { companyId: comp.id, targetCompanyIds: [comp.id] };
  }

  const ids = Array.from(
    new Set(
      (params.targetCompanyIds || []).filter(
        (id) => Number.isInteger(id) && id > 0
      )
    )
  );
  if (ids.length === 0) {
    throw new DeadlineServiceError(
      'Veuillez sélectionner au moins une entreprise cible.',
      400
    );
  }
  const placeholders = ids.map(() => '?').join(', ');
  const existing = db
    .prepare(`SELECT id FROM companies WHERE id IN (${placeholders})`)
    .all(...ids) as Array<{ id: number }>;
  if (existing.length !== ids.length) {
    throw new DeadlineServiceError(
      'Une ou plusieurs entreprises sélectionnées sont introuvables.',
      404
    );
  }
  return {
    companyId: ids.length === 1 ? ids[0] : null,
    targetCompanyIds: ids,
  };
}

async function validateScopeCompaniesAsync(
  params: {
    scopeType: TemplateScopeType;
    companyId?: number | null;
    targetCompanyIds?: number[] | null;
  },
  queryable?: DbQueryable
): Promise<{
  companyId: number | null;
  targetCompanyIds: number[];
}> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  if (params.scopeType === 'GLOBAL') {
    return { companyId: null, targetCompanyIds: [] };
  }

  if (params.scopeType === 'SINGLE_COMPANY') {
    if (!params.companyId || params.companyId <= 0) {
      throw new DeadlineServiceError(
        'Veuillez sélectionner une entreprise pour ce modèle.',
        400
      );
    }
    const comp = await executor.queryOne<{ id: number }>(
      'SELECT id FROM companies WHERE id = ?',
      [params.companyId]
    );
    if (!comp) {
      throw new DeadlineServiceError('Entreprise introuvable.', 404);
    }
    return { companyId: Number(comp.id), targetCompanyIds: [Number(comp.id)] };
  }

  const ids = Array.from(
    new Set(
      (params.targetCompanyIds || []).filter(
        (id) => Number.isInteger(id) && id > 0
      )
    )
  );
  if (ids.length === 0) {
    throw new DeadlineServiceError(
      'Veuillez sélectionner au moins une entreprise cible.',
      400
    );
  }
  const placeholders = ids.map(() => '?').join(', ');
  const existing = await executor.queryAll<{ id: number }>(
    `SELECT id FROM companies WHERE id IN (${placeholders})`,
    ids
  );
  if (existing.length !== ids.length) {
    throw new DeadlineServiceError(
      'Une ou plusieurs entreprises sélectionnées sont introuvables.',
      404
    );
  }
  return {
    companyId: ids.length === 1 ? ids[0] : null,
    targetCompanyIds: ids,
  };
}

export function createTaxTemplate(params: {
  title: string;
  taxCategory: string;
  description?: string | null;
  frequency: TemplateFrequency;
  customIntervalDays?: number | null;
  dueDay: number;
  startDate: string;
  endDate?: string | null;
  scopeType: TemplateScopeType;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  responsiblePerson?: string | null;
  defaultStatus?: 'À venir' | 'À traiter';
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxCalendarTemplateDto {
  const db = getDb();

  if (params.endDate && params.endDate < params.startDate) {
    throw new DeadlineServiceError(
      'La date de fin doit être postérieure ou égale à la date de début.',
      400
    );
  }

  if (
    params.frequency === 'CUSTOM' &&
    (!params.customIntervalDays || params.customIntervalDays < 1)
  ) {
    throw new DeadlineServiceError(
      "Veuillez préciser un intervalle en jours valide pour une fréquence personnalisée.",
      400
    );
  }

  const scope = validateScopeCompanies({
    scopeType: params.scopeType,
    companyId: params.companyId,
    targetCompanyIds: params.targetCompanyIds,
  });

  const res = db
    .prepare(
      `INSERT INTO tax_calendar_templates (
        title, tax_category, description, frequency, custom_interval_days,
        due_day, start_date, end_date, scope_type, company_id, target_company_ids_json,
        responsible_person, default_status, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.title.trim(),
      params.taxCategory.trim(),
      params.description?.trim() || null,
      params.frequency,
      params.frequency === 'CUSTOM' ? params.customIntervalDays : null,
      params.dueDay,
      params.startDate,
      params.endDate?.trim() || null,
      params.scopeType,
      scope.companyId,
      scope.targetCompanyIds.length > 0
        ? JSON.stringify(scope.targetCompanyIds)
        : null,
      params.responsiblePerson?.trim() || null,
      params.defaultStatus || 'À venir',
      params.isActive === false ? 0 : 1
    );

  const createdId = Number(res.lastInsertRowid);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'TAX_TEMPLATE_CREATE',
    targetType: 'tax_calendar_template',
    targetId: createdId,
    details: {
      title: params.title.trim(),
      frequency: params.frequency,
      scopeType: params.scopeType,
    },
    ipAddress: params.ipAddress,
  });

  const created = getTaxTemplateById(createdId);
  if (!created) {
    throw new DeadlineServiceError('Erreur création modèle.', 500);
  }
  return created;
}

export async function createTaxTemplateAsync(params: {
  title: string;
  taxCategory: string;
  description?: string | null;
  frequency: TemplateFrequency;
  customIntervalDays?: number | null;
  dueDay: number;
  startDate: string;
  endDate?: string | null;
  scopeType: TemplateScopeType;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  responsiblePerson?: string | null;
  defaultStatus?: 'À venir' | 'À traiter';
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxCalendarTemplateDto> {
  if (params.endDate && params.endDate < params.startDate) {
    throw new DeadlineServiceError(
      'La date de fin doit être postérieure ou égale à la date de début.',
      400
    );
  }

  if (
    params.frequency === 'CUSTOM' &&
    (!params.customIntervalDays || params.customIntervalDays < 1)
  ) {
    throw new DeadlineServiceError(
      "Veuillez préciser un intervalle en jours valide pour une fréquence personnalisée.",
      400
    );
  }

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const scope = await validateScopeCompaniesAsync(
      {
        scopeType: params.scopeType,
        companyId: params.companyId,
        targetCompanyIds: params.targetCompanyIds,
      },
      tx
    );

    const res = await tx.execute(
      `INSERT INTO tax_calendar_templates (
        title, tax_category, description, frequency, custom_interval_days,
        due_day, start_date, end_date, scope_type, company_id, target_company_ids_json,
        responsible_person, default_status, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id`,
      [
        params.title.trim(),
        params.taxCategory.trim(),
        params.description?.trim() || null,
        params.frequency,
        params.frequency === 'CUSTOM' ? params.customIntervalDays : null,
        params.dueDay,
        params.startDate,
        params.endDate?.trim() || null,
        params.scopeType,
        scope.companyId,
        scope.targetCompanyIds.length > 0
          ? JSON.stringify(scope.targetCompanyIds)
          : null,
        params.responsiblePerson?.trim() || null,
        params.defaultStatus || 'À venir',
        params.isActive === false ? 0 : 1,
      ]
    );

    const createdId = Number(res.lastInsertId);

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'TAX_TEMPLATE_CREATE',
        targetType: 'tax_calendar_template',
        targetId: createdId,
        details: {
          title: params.title.trim(),
          frequency: params.frequency,
          scopeType: params.scopeType,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const created = await getTaxTemplateByIdAsync(createdId, tx);
    if (!created) {
      throw new DeadlineServiceError('Erreur création modèle.', 500);
    }
    return created;
  });
}

export function updateTaxTemplate(params: {
  templateId: number;
  title: string;
  taxCategory: string;
  description?: string | null;
  frequency: TemplateFrequency;
  customIntervalDays?: number | null;
  dueDay: number;
  startDate: string;
  endDate?: string | null;
  scopeType: TemplateScopeType;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  responsiblePerson?: string | null;
  defaultStatus?: 'À venir' | 'À traiter';
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): TaxCalendarTemplateDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id FROM tax_calendar_templates WHERE id = ?')
    .get(params.templateId) as { id: number } | undefined;
  if (!existing) {
    throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
  }

  if (params.endDate && params.endDate < params.startDate) {
    throw new DeadlineServiceError(
      'La date de fin doit être postérieure ou égale à la date de début.',
      400
    );
  }

  if (
    params.frequency === 'CUSTOM' &&
    (!params.customIntervalDays || params.customIntervalDays < 1)
  ) {
    throw new DeadlineServiceError(
      "Veuillez préciser un intervalle en jours valide pour une fréquence personnalisée.",
      400
    );
  }

  const scope = validateScopeCompanies({
    scopeType: params.scopeType,
    companyId: params.companyId,
    targetCompanyIds: params.targetCompanyIds,
  });

  db.prepare(
    `UPDATE tax_calendar_templates
     SET title = ?,
         tax_category = ?,
         description = ?,
         frequency = ?,
         custom_interval_days = ?,
         due_day = ?,
         start_date = ?,
         end_date = ?,
         scope_type = ?,
         company_id = ?,
         target_company_ids_json = ?,
         responsible_person = ?,
         default_status = ?,
         is_active = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    params.title.trim(),
    params.taxCategory.trim(),
    params.description?.trim() || null,
    params.frequency,
    params.frequency === 'CUSTOM' ? params.customIntervalDays : null,
    params.dueDay,
    params.startDate,
    params.endDate?.trim() || null,
    params.scopeType,
    scope.companyId,
    scope.targetCompanyIds.length > 0
      ? JSON.stringify(scope.targetCompanyIds)
      : null,
    params.responsiblePerson?.trim() || null,
    params.defaultStatus || 'À venir',
    params.isActive === false ? 0 : 1,
    params.templateId
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'TAX_TEMPLATE_UPDATE',
    targetType: 'tax_calendar_template',
    targetId: params.templateId,
    details: {
      title: params.title.trim(),
      frequency: params.frequency,
      isActive: params.isActive !== false,
    },
    ipAddress: params.ipAddress,
  });

  const updated = getTaxTemplateById(params.templateId);
  if (!updated) {
    throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
  }
  return updated;
}

export async function updateTaxTemplateAsync(params: {
  templateId: number;
  title: string;
  taxCategory: string;
  description?: string | null;
  frequency: TemplateFrequency;
  customIntervalDays?: number | null;
  dueDay: number;
  startDate: string;
  endDate?: string | null;
  scopeType: TemplateScopeType;
  companyId?: number | null;
  targetCompanyIds?: number[] | null;
  responsiblePerson?: string | null;
  defaultStatus?: 'À venir' | 'À traiter';
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<TaxCalendarTemplateDto> {
  if (params.endDate && params.endDate < params.startDate) {
    throw new DeadlineServiceError(
      'La date de fin doit être postérieure ou égale à la date de début.',
      400
    );
  }

  if (
    params.frequency === 'CUSTOM' &&
    (!params.customIntervalDays || params.customIntervalDays < 1)
  ) {
    throw new DeadlineServiceError(
      "Veuillez préciser un intervalle en jours valide pour une fréquence personnalisée.",
      400
    );
  }

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{ id: number }>(
      'SELECT id FROM tax_calendar_templates WHERE id = ?',
      [params.templateId]
    );
    if (!existing) {
      throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
    }

    const scope = await validateScopeCompaniesAsync(
      {
        scopeType: params.scopeType,
        companyId: params.companyId,
        targetCompanyIds: params.targetCompanyIds,
      },
      tx
    );

    await tx.execute(
      `UPDATE tax_calendar_templates
       SET title = ?,
           tax_category = ?,
           description = ?,
           frequency = ?,
           custom_interval_days = ?,
           due_day = ?,
           start_date = ?,
           end_date = ?,
           scope_type = ?,
           company_id = ?,
           target_company_ids_json = ?,
           responsible_person = ?,
           default_status = ?,
           is_active = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        params.title.trim(),
        params.taxCategory.trim(),
        params.description?.trim() || null,
        params.frequency,
        params.frequency === 'CUSTOM' ? params.customIntervalDays : null,
        params.dueDay,
        params.startDate,
        params.endDate?.trim() || null,
        params.scopeType,
        scope.companyId,
        scope.targetCompanyIds.length > 0
          ? JSON.stringify(scope.targetCompanyIds)
          : null,
        params.responsiblePerson?.trim() || null,
        params.defaultStatus || 'À venir',
        params.isActive === false ? 0 : 1,
        params.templateId,
      ]
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'TAX_TEMPLATE_UPDATE',
        targetType: 'tax_calendar_template',
        targetId: params.templateId,
        details: {
          title: params.title.trim(),
          frequency: params.frequency,
          isActive: params.isActive !== false,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    const updated = await getTaxTemplateByIdAsync(params.templateId, tx);
    if (!updated) {
      throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
    }
    return updated;
  });
}

export function deleteTaxTemplate(params: {
  templateId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, title FROM tax_calendar_templates WHERE id = ?')
    .get(params.templateId) as { id: number; title: string } | undefined;
  if (!existing) {
    throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
  }

  db.prepare('DELETE FROM tax_calendar_templates WHERE id = ?').run(
    params.templateId
  );

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'TAX_TEMPLATE_DELETE',
    targetType: 'tax_calendar_template',
    targetId: params.templateId,
    details: { title: existing.title },
    ipAddress: params.ipAddress,
  });
}

export async function deleteTaxTemplateAsync(params: {
  templateId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<void> {
  const db = await getAsyncDb();
  await db.transaction(async (tx) => {
    const existing = await tx.queryOne<{ id: number; title: string }>(
      'SELECT id, title FROM tax_calendar_templates WHERE id = ?',
      [params.templateId]
    );
    if (!existing) {
      throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
    }

    await tx.execute('DELETE FROM tax_calendar_templates WHERE id = ?', [
      params.templateId,
    ]);

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'TAX_TEMPLATE_DELETE',
        targetType: 'tax_calendar_template',
        targetId: params.templateId,
        details: { title: existing.title },
        ipAddress: params.ipAddress,
      },
      tx
    );
  });
}

function clampDayInMonth(year: number, monthZeroBased: number, day: number): string {
  const daysInMonth = new Date(
    Date.UTC(year, monthZeroBased + 1, 0)
  ).getUTCDate();
  const clamped = Math.min(Math.max(1, day), daysInMonth);
  return `${year}-${String(monthZeroBased + 1).padStart(2, '0')}-${String(
    clamped
  ).padStart(2, '0')}`;
}

function buildPeriodLabel(
  frequency: TemplateFrequency,
  isoDate: string
): string {
  const [yStr, mStr] = isoDate.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  if (frequency === 'MONTHLY') {
    return `${FRENCH_MONTHS[monthIdx] || mStr} ${year}`;
  }
  if (frequency === 'QUARTERLY') {
    const quarter = Math.floor(monthIdx / 3) + 1;
    return `T${quarter} ${year}`;
  }
  if (frequency === 'ANNUAL') {
    return `Exercice ${year}`;
  }
  return `Période ${isoDate}`;
}

function computeTemplateOccurrences(
  template: TaxCalendarTemplateDto,
  horizonEndDate?: string
): Array<{ dueDate: string; periodLabel: string }> {
  const [startY, startM] = template.startDate.split('-').map(Number);

  // Default generation horizon: template.endDate or +12 months from startDate
  let effectiveEnd = template.endDate || horizonEndDate;
  if (!effectiveEnd) {
    effectiveEnd = clampDayInMonth(startY + 1, startM - 1, template.dueDay);
  } else if (horizonEndDate && template.endDate) {
    effectiveEnd =
      horizonEndDate < template.endDate ? horizonEndDate : template.endDate;
  }

  if (effectiveEnd < template.startDate) {
    return [];
  }

  const occurrences: Array<{ dueDate: string; periodLabel: string }> = [];
  const maxOccurrences = 120;

  if (template.frequency === 'CUSTOM') {
    const interval = Math.max(1, template.customIntervalDays || 30);
    let current = template.startDate;
    while (current <= effectiveEnd && occurrences.length < maxOccurrences) {
      occurrences.push({
        dueDate: current,
        periodLabel: buildPeriodLabel('CUSTOM', current),
      });
      current = addDaysIso(current, interval);
    }
    return occurrences;
  }

  const monthStep =
    template.frequency === 'MONTHLY'
      ? 1
      : template.frequency === 'QUARTERLY'
      ? 3
      : 12;

  let stepIdx = 0;
  while (occurrences.length < maxOccurrences) {
    const totalMonths = startM - 1 + stepIdx * monthStep;
    const year = startY + Math.floor(totalMonths / 12);
    const monthZero = totalMonths % 12;
    const candidate = clampDayInMonth(year, monthZero, template.dueDay);

    if (candidate > effectiveEnd) {
      break;
    }
    if (candidate >= template.startDate) {
      occurrences.push({
        dueDate: candidate,
        periodLabel: buildPeriodLabel(template.frequency, candidate),
      });
    }
    stepIdx++;
  }

  return occurrences;
}

export function generateDeadlinesFromTemplate(params: {
  templateId: number;
  horizonEndDate?: string;
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): {
  templateId: number;
  createdCount: number;
  skippedCount: number;
  createdIds: number[];
} {
  const db = getDb();
  const template = getTaxTemplateById(params.templateId);
  if (!template) {
    throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
  }

  const occurrences = computeTemplateOccurrences(
    template,
    params.horizonEndDate
  );

  const today = getCasablancaToday(params.referenceDate);
  const isGlobal = template.scopeType === 'GLOBAL';
  const primaryCompanyId =
    template.scopeType === 'SINGLE_COMPANY'
      ? template.companyId
      : template.scopeType === 'MULTI_COMPANY' &&
        template.targetCompanyIds.length === 1
      ? template.targetCompanyIds[0]
      : null;

  const junctionIds =
    template.scopeType === 'MULTI_COMPANY' &&
    template.targetCompanyIds.length > 1
      ? template.targetCompanyIds
      : [];

  let createdCount = 0;
  let skippedCount = 0;
  const createdIds: number[] = [];

  db.transaction(() => {
    const checkExists = db.prepare(
      'SELECT id FROM tax_deadlines WHERE recurrence_key = ?'
    );
    const insertDeadline = db.prepare(
      `INSERT INTO tax_deadlines (
        company_id, is_global, title, tax_category, description, due_date,
        period_label, responsible_person, template_id, recurrence_key, status, source_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CUSTOM')`
    );
    const insertJunction = db.prepare(
      `INSERT OR IGNORE INTO tax_deadline_companies (deadline_id, company_id) VALUES (?, ?)`
    );

    for (const occ of occurrences) {
      const recurrenceKey = `tpl:${template.id}:${occ.dueDate}`;
      const existing = checkExists.get(recurrenceKey) as
        | { id: number }
        | undefined;
      if (existing) {
        skippedCount++;
        continue;
      }

      const initialStatus: TaxDeadlineStatus =
        occ.dueDate < today ? 'En retard' : template.defaultStatus;

      const res = insertDeadline.run(
        primaryCompanyId,
        isGlobal ? 1 : 0,
        template.title,
        template.taxCategory,
        template.description,
        occ.dueDate,
        occ.periodLabel,
        template.responsiblePerson,
        template.id,
        recurrenceKey,
        initialStatus
      );
      const newId = Number(res.lastInsertRowid);
      for (const cid of junctionIds) {
        insertJunction.run(newId, cid);
      }
      createdCount++;
      createdIds.push(newId);
    }
  })();

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: params.actorId,
    actorLabel: params.actorLabel,
    action: 'TAX_TEMPLATE_GENERATE',
    targetType: 'tax_calendar_template',
    targetId: template.id,
    details: {
      title: template.title,
      createdCount,
      skippedCount,
    },
    ipAddress: params.ipAddress,
  });

  return {
    templateId: template.id,
    createdCount,
    skippedCount,
    createdIds,
  };
}

export async function generateDeadlinesFromTemplateAsync(params: {
  templateId: number;
  horizonEndDate?: string;
  referenceDate?: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<{
  templateId: number;
  createdCount: number;
  skippedCount: number;
  createdIds: number[];
}> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const template = await getTaxTemplateByIdAsync(params.templateId, tx);
    if (!template) {
      throw new DeadlineServiceError('Modèle récurrent introuvable.', 404);
    }

    const occurrences = computeTemplateOccurrences(
      template,
      params.horizonEndDate
    );

    const today = getCasablancaToday(params.referenceDate);
    const isGlobal = template.scopeType === 'GLOBAL';
    const primaryCompanyId =
      template.scopeType === 'SINGLE_COMPANY'
        ? template.companyId
        : template.scopeType === 'MULTI_COMPANY' &&
          template.targetCompanyIds.length === 1
        ? template.targetCompanyIds[0]
        : null;

    const junctionIds =
      template.scopeType === 'MULTI_COMPANY' &&
      template.targetCompanyIds.length > 1
        ? template.targetCompanyIds
        : [];

    let createdCount = 0;
    let skippedCount = 0;
    const createdIds: number[] = [];

    for (const occ of occurrences) {
      const recurrenceKey = `tpl:${template.id}:${occ.dueDate}`;
      const existing = await tx.queryOne<{ id: number }>(
        'SELECT id FROM tax_deadlines WHERE recurrence_key = ?',
        [recurrenceKey]
      );
      if (existing) {
        skippedCount++;
        continue;
      }

      const initialStatus: TaxDeadlineStatus =
        occ.dueDate < today ? 'En retard' : template.defaultStatus;

      const res = await tx.execute(
        `INSERT INTO tax_deadlines (
          company_id, is_global, title, tax_category, description, due_date,
          period_label, responsible_person, template_id, recurrence_key, status, source_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CUSTOM')
        ON CONFLICT DO NOTHING
        RETURNING id`,
        [
          primaryCompanyId,
          isGlobal ? 1 : 0,
          template.title,
          template.taxCategory,
          template.description,
          occ.dueDate,
          occ.periodLabel,
          template.responsiblePerson,
          template.id,
          recurrenceKey,
          initialStatus,
        ]
      );

      if (res.rowCount === 0 || !res.lastInsertId) {
        skippedCount++;
        continue;
      }

      const newId = Number(res.lastInsertId);
      for (const cid of junctionIds) {
        await tx.execute(
          `INSERT INTO tax_deadline_companies (deadline_id, company_id)
           VALUES (?, ?)
           ON CONFLICT (deadline_id, company_id) DO NOTHING`,
          [newId, cid]
        );
      }
      createdCount++;
      createdIds.push(newId);
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: params.actorId,
        actorLabel: params.actorLabel,
        action: 'TAX_TEMPLATE_GENERATE',
        targetType: 'tax_calendar_template',
        targetId: template.id,
        details: {
          title: template.title,
          createdCount,
          skippedCount,
        },
        ipAddress: params.ipAddress,
      },
      tx
    );

    return {
      templateId: template.id,
      createdCount,
      skippedCount,
      createdIds,
    };
  });
}
