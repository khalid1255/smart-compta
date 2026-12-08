import { getAsyncDb, getDb } from '../database/connection.ts';
import { sqlLowerLike } from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import {
  amountToCents,
  assertFiniteRange,
  centsToAmount,
  FinanceServiceError,
} from './financialSettings.service.ts';

export type FeeBillingFrequency =
  | 'MONTHLY'
  | 'QUARTERLY'
  | 'ANNUAL'
  | 'PONCTUEL'
  | 'CUSTOM';

export const FEE_BILLING_FREQUENCIES: readonly FeeBillingFrequency[] = [
  'MONTHLY',
  'QUARTERLY',
  'ANNUAL',
  'PONCTUEL',
  'CUSTOM',
];

export interface ClientFeeDto {
  id: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  label: string;
  description: string | null;
  billingFrequency: FeeBillingFrequency;
  amountHt: number;
  amountHtCents: number;
  tvaRate: number;
  isTvaExempt: boolean;
  amountTtc: number;
  amountTtcCents: number;
  startDate: string;
  endDate: string | null;
  internalNotes: string | null;
  isActive: boolean;
  createdByAdminId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientFeeHistoryDto {
  id: number;
  feeId: number;
  companyId: number;
  action: string;
  snapshot: Record<string, unknown>;
  changedByAdminId: number | null;
  changedByLabel: string;
  createdAt: string;
}

interface ClientFeeRow {
  id: number;
  company_id: number;
  company_name: string;
  if_number: string;
  label: string;
  description: string | null;
  billing_frequency: FeeBillingFrequency;
  amount_ht_cents: number;
  tva_rate: number;
  is_tva_exempt: number;
  start_date: string;
  end_date: string | null;
  internal_notes: string | null;
  is_active: number;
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

function computeFeeTtcCents(
  amountHtCents: number,
  tvaRate: number,
  isTvaExempt: boolean
): number {
  if (isTvaExempt || tvaRate <= 0) return amountHtCents;
  const tvaCents = Math.round((amountHtCents * tvaRate) / 100);
  return amountHtCents + tvaCents;
}

function mapFeeRow(row: ClientFeeRow): ClientFeeDto {
  const isTvaExempt = Number(row.is_tva_exempt) === 1;
  const amountHtCents = Number(row.amount_ht_cents || 0);
  const tvaRate = isTvaExempt ? 0 : Number(row.tva_rate ?? 20);
  const amountTtcCents = computeFeeTtcCents(
    amountHtCents,
    tvaRate,
    isTvaExempt
  );

  return {
    id: Number(row.id),
    companyId: Number(row.company_id),
    companyName: row.company_name,
    companyIf: row.if_number,
    label: row.label,
    description: row.description,
    billingFrequency: row.billing_frequency,
    amountHt: centsToAmount(amountHtCents),
    amountHtCents,
    tvaRate,
    isTvaExempt,
    amountTtc: centsToAmount(amountTtcCents),
    amountTtcCents,
    startDate: row.start_date,
    endDate: row.end_date,
    internalNotes: row.internal_notes,
    isActive: Number(row.is_active) === 1,
    createdByAdminId:
      row.created_by_admin_id !== null && row.created_by_admin_id !== undefined
        ? Number(row.created_by_admin_id)
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertCompanyExists(companyId: number): {
  id: number;
  company_name: string;
  is_archived: number;
} {
  const db = getDb();
  const company = db
    .prepare(
      'SELECT id, company_name, is_archived FROM companies WHERE id = ?'
    )
    .get(companyId) as
    | { id: number; company_name: string; is_archived: number }
    | undefined;
  if (!company) {
    throw new FinanceServiceError('Entreprise introuvable.', 404);
  }
  return company;
}

async function assertCompanyExistsAsync(
  companyId: number,
  queryable?: DbQueryable
): Promise<{
  id: number;
  company_name: string;
  is_archived: number;
}> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const company = await executor.queryOne<{
    id: number;
    company_name: string;
    is_archived: number;
  }>('SELECT id, company_name, is_archived FROM companies WHERE id = ?', [
    companyId,
  ]);
  if (!company) {
    throw new FinanceServiceError('Entreprise introuvable.', 404);
  }
  return company;
}

function recordFeeHistory(params: {
  feeId: number;
  companyId: number;
  action: 'CREATE' | 'UPDATE' | 'ARCHIVE' | 'RESTORE';
  snapshot: ClientFeeDto;
  actorId: number | null;
  actorLabel: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO client_fee_history (
      fee_id, company_id, action, snapshot_json, changed_by_admin_id, changed_by_label
    ) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.feeId,
    params.companyId,
    params.action,
    JSON.stringify({
      label: params.snapshot.label,
      billingFrequency: params.snapshot.billingFrequency,
      amountHt: params.snapshot.amountHt,
      amountHtCents: params.snapshot.amountHtCents,
      tvaRate: params.snapshot.tvaRate,
      isTvaExempt: params.snapshot.isTvaExempt,
      amountTtc: params.snapshot.amountTtc,
      startDate: params.snapshot.startDate,
      endDate: params.snapshot.endDate,
      isActive: params.snapshot.isActive,
      description: params.snapshot.description,
    }),
    params.actorId,
    params.actorLabel
  );
}

async function recordFeeHistoryAsync(
  params: {
    feeId: number;
    companyId: number;
    action: 'CREATE' | 'UPDATE' | 'ARCHIVE' | 'RESTORE';
    snapshot: ClientFeeDto;
    actorId: number | null;
    actorLabel: string;
  },
  queryable?: DbQueryable
): Promise<void> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await executor.execute(
    `INSERT INTO client_fee_history (
      fee_id, company_id, action, snapshot_json, changed_by_admin_id, changed_by_label
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      params.feeId,
      params.companyId,
      params.action,
      JSON.stringify({
        label: params.snapshot.label,
        billingFrequency: params.snapshot.billingFrequency,
        amountHt: params.snapshot.amountHt,
        amountHtCents: params.snapshot.amountHtCents,
        tvaRate: params.snapshot.tvaRate,
        isTvaExempt: params.snapshot.isTvaExempt,
        amountTtc: params.snapshot.amountTtc,
        startDate: params.snapshot.startDate,
        endDate: params.snapshot.endDate,
        isActive: params.snapshot.isActive,
        description: params.snapshot.description,
      }),
      params.actorId,
      params.actorLabel,
    ]
  );
}

export function listClientFees(params: {
  companyId?: number;
  frequency?: string;
  activeOnly?: boolean;
  search?: string;
}): ClientFeeDto[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (params.companyId && params.companyId > 0) {
    conditions.push('cf.company_id = ?');
    queryParams.push(params.companyId);
  }
  if (
    params.frequency &&
    params.frequency !== 'ALL' &&
    FEE_BILLING_FREQUENCIES.includes(params.frequency as FeeBillingFrequency)
  ) {
    conditions.push('cf.billing_frequency = ?');
    queryParams.push(params.frequency);
  }
  if (params.activeOnly !== undefined) {
    conditions.push('cf.is_active = ?');
    queryParams.push(params.activeOnly ? 1 : 0);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      '(cf.label LIKE ? OR COALESCE(cf.description, \'\') LIKE ? OR c.company_name LIKE ? OR c.if_number LIKE ?)'
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT
        cf.*,
        c.company_name,
        c.if_number
       FROM client_fees cf
       INNER JOIN companies c ON c.id = cf.company_id
       ${whereClause}
       ORDER BY cf.is_active DESC, c.company_name ASC, cf.id DESC`
    )
    .all(...queryParams) as ClientFeeRow[];

  return rows.map(mapFeeRow);
}

export async function listClientFeesAsync(
  params: {
    companyId?: number;
    frequency?: string;
    activeOnly?: boolean;
    search?: string;
  },
  queryable?: DbQueryable
): Promise<ClientFeeDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (params.companyId && params.companyId > 0) {
    conditions.push('cf.company_id = ?');
    queryParams.push(params.companyId);
  }
  if (
    params.frequency &&
    params.frequency !== 'ALL' &&
    FEE_BILLING_FREQUENCIES.includes(params.frequency as FeeBillingFrequency)
  ) {
    conditions.push('cf.billing_frequency = ?');
    queryParams.push(params.frequency);
  }
  if (params.activeOnly !== undefined) {
    conditions.push('cf.is_active = ?');
    queryParams.push(params.activeOnly ? 1 : 0);
  }
  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      `(${sqlLowerLike('cf.label')} OR ${sqlLowerLike("COALESCE(cf.description, '')")} OR ${sqlLowerLike('c.company_name')} OR ${sqlLowerLike('c.if_number')})`
    );
    queryParams.push(q, q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await executor.queryAll<ClientFeeRow>(
    `SELECT
      cf.*,
      c.company_name,
      c.if_number
     FROM client_fees cf
     INNER JOIN companies c ON c.id = cf.company_id
     ${whereClause}
     ORDER BY cf.is_active DESC, c.company_name ASC, cf.id DESC`,
    queryParams
  );

  return rows.map(mapFeeRow);
}

export function getClientFeeById(feeId: number): ClientFeeDto {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT cf.*, c.company_name, c.if_number
       FROM client_fees cf
       INNER JOIN companies c ON c.id = cf.company_id
       WHERE cf.id = ?`
    )
    .get(feeId) as ClientFeeRow | undefined;
  if (!row) {
    throw new FinanceServiceError('Honoraire client introuvable.', 404);
  }
  return mapFeeRow(row);
}

export async function getClientFeeByIdAsync(
  feeId: number,
  queryable?: DbQueryable
): Promise<ClientFeeDto> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const row = await executor.queryOne<ClientFeeRow>(
    `SELECT cf.*, c.company_name, c.if_number
     FROM client_fees cf
     INNER JOIN companies c ON c.id = cf.company_id
     WHERE cf.id = ?`,
    [feeId]
  );
  if (!row) {
    throw new FinanceServiceError('Honoraire client introuvable.', 404);
  }
  return mapFeeRow(row);
}

export function getClientFeeHistory(feeId: number): ClientFeeHistoryDto[] {
  getClientFeeById(feeId);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, fee_id, company_id, action, snapshot_json, changed_by_admin_id, changed_by_label, created_at
       FROM client_fee_history
       WHERE fee_id = ?
       ORDER BY id DESC`
    )
    .all(feeId) as Array<{
    id: number;
    fee_id: number;
    company_id: number;
    action: string;
    snapshot_json: string;
    changed_by_admin_id: number | null;
    changed_by_label: string;
    created_at: string;
  }>;

  return rows.map((r) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(r.snapshot_json) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    return {
      id: r.id,
      feeId: r.fee_id,
      companyId: r.company_id,
      action: r.action,
      snapshot: parsed,
      changedByAdminId: r.changed_by_admin_id,
      changedByLabel: r.changed_by_label,
      createdAt: r.created_at,
    };
  });
}

export async function getClientFeeHistoryAsync(
  feeId: number,
  queryable?: DbQueryable
): Promise<ClientFeeHistoryDto[]> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  await getClientFeeByIdAsync(feeId, executor);
  const rows = await executor.queryAll<{
    id: number;
    fee_id: number;
    company_id: number;
    action: string;
    snapshot_json: string;
    changed_by_admin_id: number | null;
    changed_by_label: string;
    created_at: string;
  }>(
    `SELECT id, fee_id, company_id, action, snapshot_json, changed_by_admin_id, changed_by_label, created_at
     FROM client_fee_history
     WHERE fee_id = ?
     ORDER BY id DESC`,
    [feeId]
  );

  return rows.map((r) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(r.snapshot_json) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    return {
      id: Number(r.id),
      feeId: Number(r.fee_id),
      companyId: Number(r.company_id),
      action: r.action,
      snapshot: parsed,
      changedByAdminId:
        r.changed_by_admin_id !== null && r.changed_by_admin_id !== undefined
          ? Number(r.changed_by_admin_id)
          : null,
      changedByLabel: r.changed_by_label,
      createdAt: r.created_at,
    };
  });
}

export function createClientFee(input: {
  companyId: number;
  label: string;
  description?: string | null;
  billingFrequency: FeeBillingFrequency;
  amountHt: number;
  tvaRate?: number;
  isTvaExempt?: boolean;
  startDate: string;
  endDate?: string | null;
  internalNotes?: string | null;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ClientFeeDto {
  const db = getDb();
  const company = assertCompanyExists(input.companyId);
  if (company.is_archived === 1) {
    throw new FinanceServiceError(
      'Impossible de définir un honoraire pour une entreprise archivée.',
      400
    );
  }

  const label = input.label.trim();
  if (label.length < 2 || label.length > 200) {
    throw new FinanceServiceError(
      'Le libellé de l’honoraire doit contenir entre 2 et 200 caractères.',
      400
    );
  }

  if (!FEE_BILLING_FREQUENCIES.includes(input.billingFrequency)) {
    throw new FinanceServiceError('Fréquence de facturation invalide.', 400);
  }

  const amountHt = assertFiniteRange(
    Number(input.amountHt),
    0,
    100_000_000,
    'Le montant HT de l’honoraire doit être un nombre positif ou nul.'
  );
  const amountHtCents = amountToCents(amountHt);

  const isTvaExempt = Boolean(input.isTvaExempt);
  const tvaRate = isTvaExempt
    ? 0
    : Math.round(
        assertFiniteRange(
          Number(input.tvaRate ?? 20),
          0,
          100,
          'Le taux de TVA doit être compris entre 0 % et 100 %.'
        ) * 100
      ) / 100;

  const startDate = validateIsoDate(input.startDate, 'La date de début');
  const endDate =
    input.endDate && input.endDate.trim()
      ? validateIsoDate(input.endDate, 'La date de fin')
      : null;
  if (endDate && endDate < startDate) {
    throw new FinanceServiceError(
      'La date de fin ne peut pas être antérieure à la date de début.',
      400
    );
  }

  let createdId = 0;

  db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO client_fees (
          company_id, label, description, billing_frequency,
          amount_ht_cents, tva_rate, is_tva_exempt,
          start_date, end_date, internal_notes, is_active, created_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.companyId,
        label,
        input.description?.trim() || null,
        input.billingFrequency,
        amountHtCents,
        tvaRate,
        isTvaExempt ? 1 : 0,
        startDate,
        endDate,
        input.internalNotes?.trim() || null,
        input.isActive === false ? 0 : 1,
        input.actorId
      );

    createdId = Number(info.lastInsertRowid);
    const createdDto = getClientFeeById(createdId);

    recordFeeHistory({
      feeId: createdId,
      companyId: input.companyId,
      action: 'CREATE',
      snapshot: createdDto,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'CLIENT_FEE_CREATE',
      targetType: 'CLIENT_FEE',
      targetId: createdId,
      details: {
        companyId: input.companyId,
        label,
        billingFrequency: input.billingFrequency,
        amountHtCents,
      },
      ipAddress: input.ipAddress,
    });
  })();

  return getClientFeeById(createdId);
}

export async function createClientFeeAsync(input: {
  companyId: number;
  label: string;
  description?: string | null;
  billingFrequency: FeeBillingFrequency;
  amountHt: number;
  tvaRate?: number;
  isTvaExempt?: boolean;
  startDate: string;
  endDate?: string | null;
  internalNotes?: string | null;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<ClientFeeDto> {
  const label = input.label.trim();
  if (label.length < 2 || label.length > 200) {
    throw new FinanceServiceError(
      'Le libellé de l’honoraire doit contenir entre 2 et 200 caractères.',
      400
    );
  }

  if (!FEE_BILLING_FREQUENCIES.includes(input.billingFrequency)) {
    throw new FinanceServiceError('Fréquence de facturation invalide.', 400);
  }

  const amountHt = assertFiniteRange(
    Number(input.amountHt),
    0,
    100_000_000,
    'Le montant HT de l’honoraire doit être un nombre positif ou nul.'
  );
  const amountHtCents = amountToCents(amountHt);

  const isTvaExempt = Boolean(input.isTvaExempt);
  const tvaRate = isTvaExempt
    ? 0
    : Math.round(
        assertFiniteRange(
          Number(input.tvaRate ?? 20),
          0,
          100,
          'Le taux de TVA doit être compris entre 0 % et 100 %.'
        ) * 100
      ) / 100;

  const startDate = validateIsoDate(input.startDate, 'La date de début');
  const endDate =
    input.endDate && input.endDate.trim()
      ? validateIsoDate(input.endDate, 'La date de fin')
      : null;
  if (endDate && endDate < startDate) {
    throw new FinanceServiceError(
      'La date de fin ne peut pas être antérieure à la date de début.',
      400
    );
  }

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const company = await assertCompanyExistsAsync(input.companyId, tx);
    if (Number(company.is_archived) === 1) {
      throw new FinanceServiceError(
        'Impossible de définir un honoraire pour une entreprise archivée.',
        400
      );
    }

    const res = await tx.execute(
      `INSERT INTO client_fees (
        company_id, label, description, billing_frequency,
        amount_ht_cents, tva_rate, is_tva_exempt,
        start_date, end_date, internal_notes, is_active, created_by_admin_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [
        input.companyId,
        label,
        input.description?.trim() || null,
        input.billingFrequency,
        amountHtCents,
        tvaRate,
        isTvaExempt ? 1 : 0,
        startDate,
        endDate,
        input.internalNotes?.trim() || null,
        input.isActive === false ? 0 : 1,
        input.actorId,
      ]
    );

    const createdId = res.lastInsertId;
    if (!createdId) {
      throw new FinanceServiceError(
        'Impossible de créer l’honoraire client.',
        500
      );
    }

    const createdDto = await getClientFeeByIdAsync(createdId, tx);

    await recordFeeHistoryAsync(
      {
        feeId: createdId,
        companyId: input.companyId,
        action: 'CREATE',
        snapshot: createdDto,
        actorId: input.actorId,
        actorLabel: input.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'CLIENT_FEE_CREATE',
        targetType: 'CLIENT_FEE',
        targetId: createdId,
        details: {
          companyId: input.companyId,
          label,
          billingFrequency: input.billingFrequency,
          amountHtCents,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );

    return createdDto;
  });
}

export function updateClientFee(input: {
  feeId: number;
  label?: string;
  description?: string | null;
  billingFrequency?: FeeBillingFrequency;
  amountHt?: number;
  tvaRate?: number;
  isTvaExempt?: boolean;
  startDate?: string;
  endDate?: string | null;
  internalNotes?: string | null;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): ClientFeeDto {
  const db = getDb();
  const current = getClientFeeById(input.feeId);

  const label =
    input.label !== undefined ? input.label.trim() : current.label;
  if (label.length < 2 || label.length > 200) {
    throw new FinanceServiceError(
      'Le libellé de l’honoraire doit contenir entre 2 et 200 caractères.',
      400
    );
  }

  const billingFrequency = input.billingFrequency ?? current.billingFrequency;
  if (!FEE_BILLING_FREQUENCIES.includes(billingFrequency)) {
    throw new FinanceServiceError('Fréquence de facturation invalide.', 400);
  }

  const amountHtCents =
    input.amountHt !== undefined
      ? amountToCents(
          assertFiniteRange(
            Number(input.amountHt),
            0,
            100_000_000,
            'Le montant HT de l’honoraire doit être un nombre positif ou nul.'
          )
        )
      : current.amountHtCents;

  const isTvaExempt =
    input.isTvaExempt !== undefined ? input.isTvaExempt : current.isTvaExempt;
  const tvaRate = isTvaExempt
    ? 0
    : input.tvaRate !== undefined
      ? Math.round(
          assertFiniteRange(
            Number(input.tvaRate),
            0,
            100,
            'Le taux de TVA doit être compris entre 0 % et 100 %.'
          ) * 100
        ) / 100
      : current.tvaRate;

  const startDate =
    input.startDate !== undefined
      ? validateIsoDate(input.startDate, 'La date de début')
      : current.startDate;
  const endDate =
    input.endDate !== undefined
      ? input.endDate && input.endDate.trim()
        ? validateIsoDate(input.endDate, 'La date de fin')
        : null
      : current.endDate;
  if (endDate && endDate < startDate) {
    throw new FinanceServiceError(
      'La date de fin ne peut pas être antérieure à la date de début.',
      400
    );
  }

  const isActive =
    input.isActive !== undefined ? input.isActive : current.isActive;

  db.transaction(() => {
    db.prepare(
      `UPDATE client_fees SET
        label = ?,
        description = ?,
        billing_frequency = ?,
        amount_ht_cents = ?,
        tva_rate = ?,
        is_tva_exempt = ?,
        start_date = ?,
        end_date = ?,
        internal_notes = ?,
        is_active = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      label,
      input.description !== undefined
        ? input.description?.trim() || null
        : current.description,
      billingFrequency,
      amountHtCents,
      tvaRate,
      isTvaExempt ? 1 : 0,
      startDate,
      endDate,
      input.internalNotes !== undefined
        ? input.internalNotes?.trim() || null
        : current.internalNotes,
      isActive ? 1 : 0,
      input.feeId
    );

    const updated = getClientFeeById(input.feeId);
    let historyAction: 'UPDATE' | 'ARCHIVE' | 'RESTORE' = 'UPDATE';
    if (current.isActive && !updated.isActive) historyAction = 'ARCHIVE';
    if (!current.isActive && updated.isActive) historyAction = 'RESTORE';

    recordFeeHistory({
      feeId: input.feeId,
      companyId: current.companyId,
      action: historyAction,
      snapshot: updated,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
    });

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'CLIENT_FEE_UPDATE',
      targetType: 'CLIENT_FEE',
      targetId: input.feeId,
      details: {
        companyId: current.companyId,
        previousAmountHtCents: current.amountHtCents,
        newAmountHtCents: amountHtCents,
        isActive,
      },
      ipAddress: input.ipAddress,
    });
  })();

  return getClientFeeById(input.feeId);
}

export async function updateClientFeeAsync(input: {
  feeId: number;
  label?: string;
  description?: string | null;
  billingFrequency?: FeeBillingFrequency;
  amountHt?: number;
  tvaRate?: number;
  isTvaExempt?: boolean;
  startDate?: string;
  endDate?: string | null;
  internalNotes?: string | null;
  isActive?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<ClientFeeDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const current = await getClientFeeByIdAsync(input.feeId, tx);

    const label =
      input.label !== undefined ? input.label.trim() : current.label;
    if (label.length < 2 || label.length > 200) {
      throw new FinanceServiceError(
        'Le libellé de l’honoraire doit contenir entre 2 et 200 caractères.',
        400
      );
    }

    const billingFrequency = input.billingFrequency ?? current.billingFrequency;
    if (!FEE_BILLING_FREQUENCIES.includes(billingFrequency)) {
      throw new FinanceServiceError('Fréquence de facturation invalide.', 400);
    }

    const amountHtCents =
      input.amountHt !== undefined
        ? amountToCents(
            assertFiniteRange(
              Number(input.amountHt),
              0,
              100_000_000,
              'Le montant HT de l’honoraire doit être un nombre positif ou nul.'
            )
          )
        : current.amountHtCents;

    const isTvaExempt =
      input.isTvaExempt !== undefined ? input.isTvaExempt : current.isTvaExempt;
    const tvaRate = isTvaExempt
      ? 0
      : input.tvaRate !== undefined
        ? Math.round(
            assertFiniteRange(
              Number(input.tvaRate),
              0,
              100,
              'Le taux de TVA doit être compris entre 0 % et 100 %.'
            ) * 100
          ) / 100
        : current.tvaRate;

    const startDate =
      input.startDate !== undefined
        ? validateIsoDate(input.startDate, 'La date de début')
        : current.startDate;
    const endDate =
      input.endDate !== undefined
        ? input.endDate && input.endDate.trim()
          ? validateIsoDate(input.endDate, 'La date de fin')
          : null
        : current.endDate;
    if (endDate && endDate < startDate) {
      throw new FinanceServiceError(
        'La date de fin ne peut pas être antérieure à la date de début.',
        400
      );
    }

    const isActive =
      input.isActive !== undefined ? input.isActive : current.isActive;

    await tx.execute(
      `UPDATE client_fees SET
        label = ?,
        description = ?,
        billing_frequency = ?,
        amount_ht_cents = ?,
        tva_rate = ?,
        is_tva_exempt = ?,
        start_date = ?,
        end_date = ?,
        internal_notes = ?,
        is_active = ?,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        label,
        input.description !== undefined
          ? input.description?.trim() || null
          : current.description,
        billingFrequency,
        amountHtCents,
        tvaRate,
        isTvaExempt ? 1 : 0,
        startDate,
        endDate,
        input.internalNotes !== undefined
          ? input.internalNotes?.trim() || null
          : current.internalNotes,
        isActive ? 1 : 0,
        input.feeId,
      ]
    );

    const updated = await getClientFeeByIdAsync(input.feeId, tx);
    let historyAction: 'UPDATE' | 'ARCHIVE' | 'RESTORE' = 'UPDATE';
    if (current.isActive && !updated.isActive) historyAction = 'ARCHIVE';
    if (!current.isActive && updated.isActive) historyAction = 'RESTORE';

    await recordFeeHistoryAsync(
      {
        feeId: input.feeId,
        companyId: current.companyId,
        action: historyAction,
        snapshot: updated,
        actorId: input.actorId,
        actorLabel: input.actorLabel,
      },
      tx
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'CLIENT_FEE_UPDATE',
        targetType: 'CLIENT_FEE',
        targetId: input.feeId,
        details: {
          companyId: current.companyId,
          previousAmountHtCents: current.amountHtCents,
          newAmountHtCents: amountHtCents,
          isActive,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );

    return updated;
  });
}
