import { getAsyncDb, getDb } from '../database/connection.ts';
import { sqlLowerLike } from '../database/sqlHelpers.ts';
import {
  getActiveTransactionQueryable,
  type DbQueryable,
} from '../database/types.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  amountToCents,
  assertFiniteRange,
  centsToAmount,
  FinanceServiceError,
  getFinancialSettings,
  getFinancialSettingsAsync,
} from './financialSettings.service.ts';
import { PAYMENT_METHODS, type PaymentMethod } from './payments.service.ts';

export interface CashMovementDto {
  id: number;
  movementType: 'INFLOW' | 'OUTFLOW' | 'CORRECTION';
  direction: 'IN' | 'OUT';
  sourceType: 'PAYMENT' | 'EXPENSE' | 'MANUAL_ADJUSTMENT';
  sourceId: number | null;
  companyId: number | null;
  companyName: string | null;
  amount: number;
  amountCents: number;
  signedAmount: number;
  movementDate: string;
  paymentMethod: string | null;
  reference: string | null;
  label: string;
  notes: string | null;
  createdByAdminId: number | null;
  createdAt: string;
}

export interface TreasuryOverviewDto {
  initialBalance: number;
  initialBalanceCents: number;
  totalInflows: number;
  totalInflowsCents: number;
  totalOutflows: number;
  totalOutflowsCents: number;
  theoreticalBalance: number;
  theoreticalBalanceCents: number;
  periodInflows: number;
  periodOutflows: number;
  periodNetChange: number;
  movements: CashMovementDto[];
}

interface CashMovementRow {
  id: number;
  movement_type: 'INFLOW' | 'OUTFLOW' | 'CORRECTION';
  direction: 'IN' | 'OUT';
  source_type: 'PAYMENT' | 'EXPENSE' | 'MANUAL_ADJUSTMENT';
  source_id: number | null;
  company_id: number | null;
  company_name?: string | null;
  amount_cents: number | string;
  movement_date: string;
  payment_method: string | null;
  reference: string | null;
  label: string;
  notes: string | null;
  created_by_admin_id: number | null;
  created_at: string;
}

function mapCashMovementRow(r: CashMovementRow): CashMovementDto {
  const amountCents = Number(r.amount_cents || 0);
  const amount = centsToAmount(amountCents);
  return {
    id: Number(r.id),
    movementType: r.movement_type,
    direction: r.direction,
    sourceType: r.source_type,
    sourceId: r.source_id !== null && r.source_id !== undefined ? Number(r.source_id) : null,
    companyId: r.company_id !== null && r.company_id !== undefined ? Number(r.company_id) : null,
    companyName: r.company_name ?? null,
    amount,
    amountCents,
    signedAmount: r.direction === 'IN' ? amount : -amount,
    movementDate: r.movement_date,
    paymentMethod: r.payment_method,
    reference: r.reference,
    label: r.label,
    notes: r.notes,
    createdByAdminId:
      r.created_by_admin_id !== null && r.created_by_admin_id !== undefined
        ? Number(r.created_by_admin_id)
        : null,
    createdAt: r.created_at,
  };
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

export function getTreasuryOverview(params?: {
  dateFrom?: string;
  dateTo?: string;
  direction?: string;
  search?: string;
}): TreasuryOverviewDto {
  const db = getDb();
  const settings = getFinancialSettings();

  const globalTotals = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN direction = 'IN' THEN amount_cents ELSE 0 END), 0) AS total_in_cents,
        COALESCE(SUM(CASE WHEN direction = 'OUT' THEN amount_cents ELSE 0 END), 0) AS total_out_cents
       FROM cash_movements`
    )
    .get() as { total_in_cents: number; total_out_cents: number };

  const totalInflowsCents = Number(globalTotals.total_in_cents || 0);
  const totalOutflowsCents = Number(globalTotals.total_out_cents || 0);
  const theoreticalBalanceCents =
    settings.initialCashBalanceCents + totalInflowsCents - totalOutflowsCents;

  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (params?.dateFrom) {
    conditions.push('cm.movement_date >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params?.dateTo) {
    conditions.push('cm.movement_date <= ?');
    queryParams.push(params.dateTo);
  }
  if (params?.direction && ['IN', 'OUT'].includes(params.direction)) {
    conditions.push('cm.direction = ?');
    queryParams.push(params.direction);
  }
  if (params?.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      '(cm.label LIKE ? OR COALESCE(cm.reference, \'\') LIKE ? OR COALESCE(c.company_name, \'\') LIKE ?)'
    );
    queryParams.push(q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT
        cm.*,
        c.company_name
       FROM cash_movements cm
       LEFT JOIN companies c ON c.id = cm.company_id
       ${whereClause}
       ORDER BY cm.movement_date DESC, cm.id DESC`
    )
    .all(...queryParams) as CashMovementRow[];

  let periodInCents = 0;
  let periodOutCents = 0;

  const movements: CashMovementDto[] = rows.map((r) => {
    const mapped = mapCashMovementRow(r);
    if (mapped.direction === 'IN') periodInCents += mapped.amountCents;
    else periodOutCents += mapped.amountCents;
    return mapped;
  });

  return {
    initialBalance: settings.initialCashBalance,
    initialBalanceCents: settings.initialCashBalanceCents,
    totalInflows: centsToAmount(totalInflowsCents),
    totalInflowsCents,
    totalOutflows: centsToAmount(totalOutflowsCents),
    totalOutflowsCents,
    theoreticalBalance: centsToAmount(theoreticalBalanceCents),
    theoreticalBalanceCents,
    periodInflows: centsToAmount(periodInCents),
    periodOutflows: centsToAmount(periodOutCents),
    periodNetChange: centsToAmount(periodInCents - periodOutCents),
    movements,
  };
}

export async function getTreasuryOverviewAsync(
  params?: {
    dateFrom?: string;
    dateTo?: string;
    direction?: string;
    search?: string;
  },
  queryable?: DbQueryable
): Promise<TreasuryOverviewDto> {
  const executor =
    queryable ?? getActiveTransactionQueryable() ?? (await getAsyncDb());
  const settings = await getFinancialSettingsAsync(executor);

  const globalTotals = await executor.queryOne<{
    total_in_cents: number | string;
    total_out_cents: number | string;
  }>(
    `SELECT
      COALESCE(SUM(CASE WHEN direction = 'IN' THEN amount_cents ELSE 0 END), 0) AS total_in_cents,
      COALESCE(SUM(CASE WHEN direction = 'OUT' THEN amount_cents ELSE 0 END), 0) AS total_out_cents
     FROM cash_movements`
  );

  const totalInflowsCents = Number(globalTotals?.total_in_cents || 0);
  const totalOutflowsCents = Number(globalTotals?.total_out_cents || 0);
  const theoreticalBalanceCents =
    settings.initialCashBalanceCents + totalInflowsCents - totalOutflowsCents;

  const conditions: string[] = [];
  const queryParams: unknown[] = [];

  if (params?.dateFrom) {
    conditions.push('cm.movement_date >= ?');
    queryParams.push(params.dateFrom);
  }
  if (params?.dateTo) {
    conditions.push('cm.movement_date <= ?');
    queryParams.push(params.dateTo);
  }
  if (params?.direction && ['IN', 'OUT'].includes(params.direction)) {
    conditions.push('cm.direction = ?');
    queryParams.push(params.direction);
  }
  if (params?.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      `(${sqlLowerLike('cm.label')} OR ${sqlLowerLike("COALESCE(cm.reference, '')")} OR ${sqlLowerLike("COALESCE(c.company_name, '')")})`
    );
    queryParams.push(q, q, q);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await executor.queryAll<CashMovementRow>(
    `SELECT
      cm.*,
      c.company_name
     FROM cash_movements cm
     LEFT JOIN companies c ON c.id = cm.company_id
     ${whereClause}
     ORDER BY cm.movement_date DESC, cm.id DESC`,
    queryParams
  );

  let periodInCents = 0;
  let periodOutCents = 0;

  const movements: CashMovementDto[] = rows.map((r) => {
    const mapped = mapCashMovementRow(r);
    if (mapped.direction === 'IN') periodInCents += mapped.amountCents;
    else periodOutCents += mapped.amountCents;
    return mapped;
  });

  return {
    initialBalance: settings.initialCashBalance,
    initialBalanceCents: settings.initialCashBalanceCents,
    totalInflows: centsToAmount(totalInflowsCents),
    totalInflowsCents,
    totalOutflows: centsToAmount(totalOutflowsCents),
    totalOutflowsCents,
    theoreticalBalance: centsToAmount(theoreticalBalanceCents),
    theoreticalBalanceCents,
    periodInflows: centsToAmount(periodInCents),
    periodOutflows: centsToAmount(periodOutCents),
    periodNetChange: centsToAmount(periodInCents - periodOutCents),
    movements,
  };
}

export function addCashCorrection(input: {
  direction: 'IN' | 'OUT';
  amount: number;
  movementDate?: string;
  paymentMethod?: PaymentMethod | null;
  reference?: string | null;
  label: string;
  notes: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): CashMovementDto {
  const db = getDb();

  if (!['IN', 'OUT'].includes(input.direction)) {
    throw new FinanceServiceError('Sens du mouvement invalide (IN ou OUT).', 400);
  }

  const amountCents = amountToCents(
    assertFiniteRange(
      Number(input.amount),
      0.01,
      100_000_000,
      'Le montant de correction doit être strictement positif.'
    )
  );

  const label = input.label.trim();
  if (label.length < 3 || label.length > 200) {
    throw new FinanceServiceError(
      'Le libellé de la correction doit contenir entre 3 et 200 caractères.',
      400
    );
  }

  const notes = input.notes.trim();
  if (notes.length < 3 || notes.length > 1000) {
    throw new FinanceServiceError(
      'Une justification détaillée (au moins 3 caractères) est obligatoire pour toute correction manuelle de trésorerie.',
      400
    );
  }

  const movementDate = input.movementDate
    ? validateIsoDate(input.movementDate, 'La date du mouvement')
    : getCasablancaToday();

  const paymentMethod =
    input.paymentMethod && PAYMENT_METHODS.includes(input.paymentMethod)
      ? input.paymentMethod
      : 'Autre';

  let createdId = 0;

  db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO cash_movements (
          movement_type, direction, source_type, source_id, company_id,
          amount_cents, movement_date, payment_method, reference, label, notes,
          created_by_admin_id
        ) VALUES ('CORRECTION', ?, 'MANUAL_ADJUSTMENT', NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.direction,
        amountCents,
        movementDate,
        paymentMethod,
        input.reference?.trim() || null,
        label,
        notes,
        input.actorId
      );

    createdId = Number(info.lastInsertRowid);

    recordAuditLog({
      actorRole: 'ADMIN',
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      action: 'CASH_CORRECTION',
      targetType: 'CASH_MOVEMENT',
      targetId: createdId,
      details: {
        direction: input.direction,
        amountCents,
        movementDate,
        label,
        notes,
      },
      ipAddress: input.ipAddress,
    });
  })();

  const created = db
    .prepare('SELECT * FROM cash_movements WHERE id = ?')
    .get(createdId) as {
    id: number;
    movement_type: 'INFLOW' | 'OUTFLOW' | 'CORRECTION';
    direction: 'IN' | 'OUT';
    source_type: 'PAYMENT' | 'EXPENSE' | 'MANUAL_ADJUSTMENT';
    source_id: number | null;
    company_id: number | null;
    amount_cents: number;
    movement_date: string;
    payment_method: string | null;
    reference: string | null;
    label: string;
    notes: string | null;
    created_by_admin_id: number | null;
    created_at: string;
  };

  const amount = centsToAmount(Number(created.amount_cents || 0));
  return {
    id: Number(created.id),
    movementType: created.movement_type,
    direction: created.direction,
    sourceType: created.source_type,
    sourceId: created.source_id !== null ? Number(created.source_id) : null,
    companyId: created.company_id !== null ? Number(created.company_id) : null,
    companyName: null,
    amount,
    amountCents: Number(created.amount_cents || 0),
    signedAmount: created.direction === 'IN' ? amount : -amount,
    movementDate: created.movement_date,
    paymentMethod: created.payment_method,
    reference: created.reference,
    label: created.label,
    notes: created.notes,
    createdByAdminId:
      created.created_by_admin_id !== null
        ? Number(created.created_by_admin_id)
        : null,
    createdAt: created.created_at,
  };
}

export async function addCashCorrectionAsync(input: {
  direction: 'IN' | 'OUT';
  amount: number;
  movementDate?: string;
  paymentMethod?: PaymentMethod | null;
  reference?: string | null;
  label: string;
  notes: string;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<CashMovementDto> {
  if (!['IN', 'OUT'].includes(input.direction)) {
    throw new FinanceServiceError('Sens du mouvement invalide (IN ou OUT).', 400);
  }

  const amountCents = amountToCents(
    assertFiniteRange(
      Number(input.amount),
      0.01,
      100_000_000,
      'Le montant de correction doit être strictement positif.'
    )
  );

  const label = input.label.trim();
  if (label.length < 3 || label.length > 200) {
    throw new FinanceServiceError(
      'Le libellé de la correction doit contenir entre 3 et 200 caractères.',
      400
    );
  }

  const notes = input.notes.trim();
  if (notes.length < 3 || notes.length > 1000) {
    throw new FinanceServiceError(
      'Une justification détaillée (au moins 3 caractères) est obligatoire pour toute correction manuelle de trésorerie.',
      400
    );
  }

  const movementDate = input.movementDate
    ? validateIsoDate(input.movementDate, 'La date du mouvement')
    : getCasablancaToday();

  const paymentMethod =
    input.paymentMethod && PAYMENT_METHODS.includes(input.paymentMethod)
      ? input.paymentMethod
      : 'Autre';

  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const res = await tx.execute(
      `INSERT INTO cash_movements (
        movement_type, direction, source_type, source_id, company_id,
        amount_cents, movement_date, payment_method, reference, label, notes,
        created_by_admin_id
      ) VALUES ('CORRECTION', ?, 'MANUAL_ADJUSTMENT', NULL, NULL, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id`,
      [
        input.direction,
        amountCents,
        movementDate,
        paymentMethod,
        input.reference?.trim() || null,
        label,
        notes,
        input.actorId,
      ]
    );

    if (!res.lastInsertId) {
      throw new FinanceServiceError(
        'Impossible d’enregistrer la correction de trésorerie.',
        500
      );
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'CASH_CORRECTION',
        targetType: 'CASH_MOVEMENT',
        targetId: res.lastInsertId,
        details: {
          direction: input.direction,
          amountCents,
          movementDate,
          label,
          notes,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );

    const created = await tx.queryOne<CashMovementRow>(
      'SELECT * FROM cash_movements WHERE id = ?',
      [res.lastInsertId]
    );
    if (!created) {
      throw new FinanceServiceError(
        'Mouvement de trésorerie créé introuvable.',
        500
      );
    }

    return mapCashMovementRow(created);
  });
}
