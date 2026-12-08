import { getAsyncDb, getDb } from '../database/connection.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  centsToAmount,
  FinanceServiceError,
} from './financialSettings.service.ts';
import {
  syncOverdueInvoices,
  syncOverdueInvoicesAsync,
} from './invoices.service.ts';
import {
  getTreasuryOverview,
  getTreasuryOverviewAsync,
} from './treasury.service.ts';

export type FinancialPeriodPreset =
  | 'TODAY'
  | 'WEEK'
  | 'MONTH'
  | 'QUARTER'
  | 'YEAR'
  | 'ALL'
  | 'CUSTOM';

export interface FinancialDashboardDto {
  period: {
    preset: FinancialPeriodPreset;
    dateFrom: string | null;
    dateTo: string | null;
  };
  kpis: {
    collectedRevenue: number;
    collectedRevenueCents: number;
    invoicedTotal: number;
    invoicedTotalCents: number;
    paymentsReceivedTotal: number;
    paymentsReceivedCents: number;
    clientReceivables: number;
    clientReceivablesCents: number;
    totalExpenses: number;
    totalExpensesCents: number;
    paidExpenses: number;
    unpaidExpenses: number;
    simplifiedResult: number;
    simplifiedResultCents: number;
    unpaidInvoicesCount: number;
    partiallyPaidInvoicesCount: number;
    overdueClientsCount: number;
    overdueInvoicesCount: number;
    theoreticalCashBalance: number;
  };
  charts: {
    monthlySeries: Array<{
      month: string; // YYYY-MM
      label: string;
      collectedRevenue: number;
      invoicedTotal: number;
      expensesTotal: number;
    }>;
    expensesByCategory: Array<{
      categoryName: string;
      amount: number;
      amountCents: number;
      sharePercent: number;
    }>;
    paymentsByClient: Array<{
      companyId: number;
      companyName: string;
      amount: number;
      amountCents: number;
    }>;
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  const months = [
    'Jan',
    'Fév',
    'Mar',
    'Avr',
    'Mai',
    'Juin',
    'Juil',
    'Août',
    'Sep',
    'Oct',
    'Nov',
    'Déc',
  ];
  const idx = Number(m) - 1;
  return idx >= 0 && idx < 12 ? `${months[idx]} ${y}` : ym;
}

export function resolvePeriodRange(params: {
  preset?: string;
  dateFrom?: string;
  dateTo?: string;
  referenceDate?: string;
}): {
  preset: FinancialPeriodPreset;
  dateFrom: string | null;
  dateTo: string | null;
} {
  const today = getCasablancaToday(params.referenceDate);
  const [y, m, d] = today.split('-').map(Number);

  const rawPreset = (params.preset || 'MONTH').toUpperCase();
  const preset: FinancialPeriodPreset = [
    'TODAY',
    'WEEK',
    'MONTH',
    'QUARTER',
    'YEAR',
    'ALL',
    'CUSTOM',
  ].includes(rawPreset)
    ? (rawPreset as FinancialPeriodPreset)
    : 'MONTH';

  if (preset === 'TODAY') {
    return { preset, dateFrom: today, dateTo: today };
  }

  if (preset === 'WEEK') {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayOfWeek = dt.getUTCDay(); // 0=Sun..6=Sat
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = addDaysIso(today, diffToMonday);
    const sunday = addDaysIso(monday, 6);
    return { preset, dateFrom: monday, dateTo: sunday };
  }

  if (preset === 'MONTH') {
    const monthPrefix = today.slice(0, 7);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      preset,
      dateFrom: `${monthPrefix}-01`,
      dateTo: `${monthPrefix}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  if (preset === 'QUARTER') {
    const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
    const qEndMonth = qStartMonth + 2;
    const lastDay = new Date(Date.UTC(y, qEndMonth, 0)).getUTCDate();
    return {
      preset,
      dateFrom: `${y}-${String(qStartMonth).padStart(2, '0')}-01`,
      dateTo: `${y}-${String(qEndMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  if (preset === 'YEAR') {
    return { preset, dateFrom: `${y}-01-01`, dateTo: `${y}-12-31` };
  }

  if (preset === 'ALL') {
    return { preset, dateFrom: null, dateTo: null };
  }

  const df = params.dateFrom?.trim() || null;
  const dt = params.dateTo?.trim() || null;
  if (df && !/^\d{4}-\d{2}-\d{2}$/.test(df)) {
    throw new FinanceServiceError('Date de début invalide (AAAA-MM-JJ).', 400);
  }
  if (dt && !/^\d{4}-\d{2}-\d{2}$/.test(dt)) {
    throw new FinanceServiceError('Date de fin invalide (AAAA-MM-JJ).', 400);
  }
  if (df && dt && dt < df) {
    throw new FinanceServiceError(
      'La date de fin ne peut pas être antérieure à la date de début.',
      400
    );
  }
  return { preset: 'CUSTOM', dateFrom: df, dateTo: dt };
}

export function getFinancialDashboard(params: {
  preset?: string;
  dateFrom?: string;
  dateTo?: string;
  referenceDate?: string;
}): FinancialDashboardDto {
  syncOverdueInvoices(params.referenceDate);
  const db = getDb();
  const range = resolvePeriodRange(params);

  const paymentConditions = ['is_voided = 0'];
  const paymentParams: unknown[] = [];
  if (range.dateFrom) {
    paymentConditions.push('payment_date >= ?');
    paymentParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    paymentConditions.push('payment_date <= ?');
    paymentParams.push(range.dateTo);
  }

  const collectedRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM payments
       WHERE ${paymentConditions.join(' AND ')}`
    )
    .get(...paymentParams) as { total_cents: number };
  const collectedRevenueCents = Number(collectedRow.total_cents || 0);

  // Issued invoices (excluding Brouillon & Annulée) over the selected period
  const invoiceConditions = ["status NOT IN ('Brouillon', 'Annulée')"];
  const invoiceParams: unknown[] = [];
  if (range.dateFrom) {
    invoiceConditions.push('issue_date >= ?');
    invoiceParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    invoiceConditions.push('issue_date <= ?');
    invoiceParams.push(range.dateTo);
  }

  const invoicedRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_ttc_cents), 0) AS total_cents
       FROM invoices
       WHERE ${invoiceConditions.join(' AND ')}`
    )
    .get(...invoiceParams) as { total_cents: number };
  const invoicedTotalCents = Number(invoicedRow.total_cents || 0);

  // Current live receivables & overdue counts (all open non-cancelled/non-draft invoices)
  const receivablesRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(remaining_cents), 0) AS receivables_cents,
        SUM(CASE WHEN status IN ('Émise', 'Envoyée', 'En retard') AND amount_paid_cents = 0 AND remaining_cents > 0 THEN 1 ELSE 0 END) AS unpaid_count,
        SUM(CASE WHEN status = 'Partiellement payée' OR (amount_paid_cents > 0 AND remaining_cents > 0) THEN 1 ELSE 0 END) AS partial_count,
        SUM(CASE WHEN status = 'En retard' THEN 1 ELSE 0 END) AS overdue_count,
        COUNT(DISTINCT CASE WHEN status = 'En retard' THEN company_id END) AS overdue_clients_count
       FROM invoices
       WHERE status IN ('Émise', 'Envoyée', 'Partiellement payée', 'En retard')
         AND remaining_cents > 0`
    )
    .get() as {
    receivables_cents: number;
    unpaid_count: number;
    partial_count: number;
    overdue_count: number;
    overdue_clients_count: number;
  };

  // Cabinet expenses over selected period
  const expenseConditions: string[] = [];
  const expenseParams: unknown[] = [];
  if (range.dateFrom) {
    expenseConditions.push('expense_date >= ?');
    expenseParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    expenseConditions.push('expense_date <= ?');
    expenseParams.push(range.dateTo);
  }
  const expenseWhere =
    expenseConditions.length > 0 ? `WHERE ${expenseConditions.join(' AND ')}` : '';

  const expenseTotalsRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(amount_cents), 0) AS total_cents,
        COALESCE(SUM(CASE WHEN payment_status = 'PAYÉE' THEN amount_cents ELSE 0 END), 0) AS paid_cents,
        COALESCE(SUM(CASE WHEN payment_status = 'NON PAYÉE' THEN amount_cents ELSE 0 END), 0) AS unpaid_cents
       FROM expenses
       ${expenseWhere}`
    )
    .get(...expenseParams) as {
    total_cents: number;
    paid_cents: number;
    unpaid_cents: number;
  };

  const totalExpensesCents = Number(expenseTotalsRow.total_cents || 0);
  const simplifiedResultCents = collectedRevenueCents - totalExpensesCents;

  // Monthly charts (last 12 months or all months in selected range)
  const monthlyPayments = db
    .prepare(
      `SELECT substr(payment_date, 1, 7) AS ym, COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM payments
       WHERE ${paymentConditions.join(' AND ')}
       GROUP BY ym`
    )
    .all(...paymentParams) as Array<{ ym: string; total_cents: number }>;

  const monthlyInvoices = db
    .prepare(
      `SELECT substr(issue_date, 1, 7) AS ym, COALESCE(SUM(total_ttc_cents), 0) AS total_cents
       FROM invoices
       WHERE ${invoiceConditions.join(' AND ')}
       GROUP BY ym`
    )
    .all(...invoiceParams) as Array<{ ym: string; total_cents: number }>;

  const monthlyExpenses = db
    .prepare(
      `SELECT substr(expense_date, 1, 7) AS ym, COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM expenses
       ${expenseWhere}
       GROUP BY ym`
    )
    .all(...expenseParams) as Array<{ ym: string; total_cents: number }>;

  const monthSet = new Set<string>();
  for (const r of monthlyPayments) monthSet.add(r.ym);
  for (const r of monthlyInvoices) monthSet.add(r.ym);
  for (const r of monthlyExpenses) monthSet.add(r.ym);

  const payMap = new Map(monthlyPayments.map((r) => [r.ym, Number(r.total_cents)]));
  const invMap = new Map(monthlyInvoices.map((r) => [r.ym, Number(r.total_cents)]));
  const expMap = new Map(monthlyExpenses.map((r) => [r.ym, Number(r.total_cents)]));

  const monthlySeries = Array.from(monthSet)
    .sort()
    .slice(-12)
    .map((ym) => ({
      month: ym,
      label: formatMonthLabel(ym),
      collectedRevenue: centsToAmount(payMap.get(ym) || 0),
      invoicedTotal: centsToAmount(invMap.get(ym) || 0),
      expensesTotal: centsToAmount(expMap.get(ym) || 0),
    }));

  // Expenses by category
  const catRows = db
    .prepare(
      `SELECT category_name, COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM expenses
       ${expenseWhere}
       GROUP BY category_name
       ORDER BY total_cents DESC`
    )
    .all(...expenseParams) as Array<{ category_name: string; total_cents: number }>;

  const expensesByCategory = catRows.map((c) => {
    const cents = Number(c.total_cents || 0);
    const sharePercent =
      totalExpensesCents > 0
        ? Math.round((cents / totalExpensesCents) * 1000) / 10
        : 0;
    return {
      categoryName: c.category_name,
      amount: centsToAmount(cents),
      amountCents: cents,
      sharePercent,
    };
  });

  // Payments by client
  const clientPayConditions = ['p.is_voided = 0'];
  const clientPayParams: unknown[] = [];
  if (range.dateFrom) {
    clientPayConditions.push('p.payment_date >= ?');
    clientPayParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    clientPayConditions.push('p.payment_date <= ?');
    clientPayParams.push(range.dateTo);
  }

  const clientPayRows = db
    .prepare(
      `SELECT p.company_id, c.company_name, COALESCE(SUM(p.amount_cents), 0) AS total_cents
       FROM payments p
       INNER JOIN companies c ON c.id = p.company_id
       WHERE ${clientPayConditions.join(' AND ')}
       GROUP BY p.company_id
       ORDER BY total_cents DESC
       LIMIT 10`
    )
    .all(...clientPayParams) as Array<{
    company_id: number;
    company_name: string;
    total_cents: number;
  }>;

  const paymentsByClient = clientPayRows.map((r) => ({
    companyId: r.company_id,
    companyName: r.company_name,
    amount: centsToAmount(Number(r.total_cents || 0)),
    amountCents: Number(r.total_cents || 0),
  }));

  const treasury = getTreasuryOverview();

  return {
    period: range,
    kpis: {
      collectedRevenue: centsToAmount(collectedRevenueCents),
      collectedRevenueCents,
      invoicedTotal: centsToAmount(invoicedTotalCents),
      invoicedTotalCents,
      paymentsReceivedTotal: centsToAmount(collectedRevenueCents),
      paymentsReceivedCents: collectedRevenueCents,
      clientReceivables: centsToAmount(Number(receivablesRow.receivables_cents || 0)),
      clientReceivablesCents: Number(receivablesRow.receivables_cents || 0),
      totalExpenses: centsToAmount(totalExpensesCents),
      totalExpensesCents,
      paidExpenses: centsToAmount(Number(expenseTotalsRow.paid_cents || 0)),
      unpaidExpenses: centsToAmount(Number(expenseTotalsRow.unpaid_cents || 0)),
      simplifiedResult: centsToAmount(simplifiedResultCents),
      simplifiedResultCents,
      unpaidInvoicesCount: Number(receivablesRow.unpaid_count || 0),
      partiallyPaidInvoicesCount: Number(receivablesRow.partial_count || 0),
      overdueClientsCount: Number(receivablesRow.overdue_clients_count || 0),
      overdueInvoicesCount: Number(receivablesRow.overdue_count || 0),
      theoreticalCashBalance: treasury.theoreticalBalance,
    },
    charts: {
      monthlySeries,
      expensesByCategory,
      paymentsByClient,
    },
  };
}

export async function getFinancialDashboardAsync(params: {
  preset?: string;
  dateFrom?: string;
  dateTo?: string;
  referenceDate?: string;
}): Promise<FinancialDashboardDto> {
  await syncOverdueInvoicesAsync(params.referenceDate);
  const db = await getAsyncDb();
  const range = resolvePeriodRange(params);

  const paymentConditions = ['is_voided = 0'];
  const paymentParams: unknown[] = [];
  if (range.dateFrom) {
    paymentConditions.push('payment_date >= ?');
    paymentParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    paymentConditions.push('payment_date <= ?');
    paymentParams.push(range.dateTo);
  }

  const collectedRow = await db.queryOne<{ total_cents: number | string }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
     FROM payments
     WHERE ${paymentConditions.join(' AND ')}`,
    paymentParams
  );
  const collectedRevenueCents = Number(collectedRow?.total_cents || 0);

  const invoiceConditions = ["status NOT IN ('Brouillon', 'Annulée')"];
  const invoiceParams: unknown[] = [];
  if (range.dateFrom) {
    invoiceConditions.push('issue_date >= ?');
    invoiceParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    invoiceConditions.push('issue_date <= ?');
    invoiceParams.push(range.dateTo);
  }

  const invoicedRow = await db.queryOne<{ total_cents: number | string }>(
    `SELECT COALESCE(SUM(total_ttc_cents), 0) AS total_cents
     FROM invoices
     WHERE ${invoiceConditions.join(' AND ')}`,
    invoiceParams
  );
  const invoicedTotalCents = Number(invoicedRow?.total_cents || 0);

  const receivablesRow = await db.queryOne<{
    receivables_cents: number | string;
    unpaid_count: number | string;
    partial_count: number | string;
    overdue_count: number | string;
    overdue_clients_count: number | string;
  }>(
    `SELECT
      COALESCE(SUM(remaining_cents), 0) AS receivables_cents,
      SUM(CASE WHEN status IN ('Émise', 'Envoyée', 'En retard') AND amount_paid_cents = 0 AND remaining_cents > 0 THEN 1 ELSE 0 END) AS unpaid_count,
      SUM(CASE WHEN status = 'Partiellement payée' OR (amount_paid_cents > 0 AND remaining_cents > 0) THEN 1 ELSE 0 END) AS partial_count,
      SUM(CASE WHEN status = 'En retard' THEN 1 ELSE 0 END) AS overdue_count,
      COUNT(DISTINCT CASE WHEN status = 'En retard' THEN company_id END) AS overdue_clients_count
     FROM invoices
     WHERE status IN ('Émise', 'Envoyée', 'Partiellement payée', 'En retard')
       AND remaining_cents > 0`
  );

  const expenseConditions: string[] = [];
  const expenseParams: unknown[] = [];
  if (range.dateFrom) {
    expenseConditions.push('expense_date >= ?');
    expenseParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    expenseConditions.push('expense_date <= ?');
    expenseParams.push(range.dateTo);
  }
  const expenseWhere =
    expenseConditions.length > 0 ? `WHERE ${expenseConditions.join(' AND ')}` : '';

  const expenseTotalsRow = await db.queryOne<{
    total_cents: number | string;
    paid_cents: number | string;
    unpaid_cents: number | string;
  }>(
    `SELECT
      COALESCE(SUM(amount_cents), 0) AS total_cents,
      COALESCE(SUM(CASE WHEN payment_status = 'PAYÉE' THEN amount_cents ELSE 0 END), 0) AS paid_cents,
      COALESCE(SUM(CASE WHEN payment_status = 'NON PAYÉE' THEN amount_cents ELSE 0 END), 0) AS unpaid_cents
     FROM expenses
     ${expenseWhere}`,
    expenseParams
  );

  const totalExpensesCents = Number(expenseTotalsRow?.total_cents || 0);
  const simplifiedResultCents = collectedRevenueCents - totalExpensesCents;

  const monthlyPayments = await db.queryAll<{
    ym: string;
    total_cents: number | string;
  }>(
    `SELECT substr(payment_date, 1, 7) AS ym, COALESCE(SUM(amount_cents), 0) AS total_cents
     FROM payments
     WHERE ${paymentConditions.join(' AND ')}
     GROUP BY substr(payment_date, 1, 7)`,
    paymentParams
  );

  const monthlyInvoices = await db.queryAll<{
    ym: string;
    total_cents: number | string;
  }>(
    `SELECT substr(issue_date, 1, 7) AS ym, COALESCE(SUM(total_ttc_cents), 0) AS total_cents
     FROM invoices
     WHERE ${invoiceConditions.join(' AND ')}
     GROUP BY substr(issue_date, 1, 7)`,
    invoiceParams
  );

  const monthlyExpenses = await db.queryAll<{
    ym: string;
    total_cents: number | string;
  }>(
    `SELECT substr(expense_date, 1, 7) AS ym, COALESCE(SUM(amount_cents), 0) AS total_cents
     FROM expenses
     ${expenseWhere}
     GROUP BY substr(expense_date, 1, 7)`,
    expenseParams
  );

  const monthSet = new Set<string>();
  for (const r of monthlyPayments) monthSet.add(r.ym);
  for (const r of monthlyInvoices) monthSet.add(r.ym);
  for (const r of monthlyExpenses) monthSet.add(r.ym);

  const payMap = new Map(monthlyPayments.map((r) => [r.ym, Number(r.total_cents || 0)]));
  const invMap = new Map(monthlyInvoices.map((r) => [r.ym, Number(r.total_cents || 0)]));
  const expMap = new Map(monthlyExpenses.map((r) => [r.ym, Number(r.total_cents || 0)]));

  const monthlySeries = Array.from(monthSet)
    .sort()
    .slice(-12)
    .map((ym) => ({
      month: ym,
      label: formatMonthLabel(ym),
      collectedRevenue: centsToAmount(payMap.get(ym) || 0),
      invoicedTotal: centsToAmount(invMap.get(ym) || 0),
      expensesTotal: centsToAmount(expMap.get(ym) || 0),
    }));

  const catRows = await db.queryAll<{
    category_name: string;
    total_cents: number | string;
  }>(
    `SELECT category_name, COALESCE(SUM(amount_cents), 0) AS total_cents
     FROM expenses
     ${expenseWhere}
     GROUP BY category_name
     ORDER BY total_cents DESC`,
    expenseParams
  );

  const expensesByCategory = catRows.map((c) => {
    const cents = Number(c.total_cents || 0);
    const sharePercent =
      totalExpensesCents > 0
        ? Math.round((cents / totalExpensesCents) * 1000) / 10
        : 0;
    return {
      categoryName: c.category_name,
      amount: centsToAmount(cents),
      amountCents: cents,
      sharePercent,
    };
  });

  const clientPayConditions = ['p.is_voided = 0'];
  const clientPayParams: unknown[] = [];
  if (range.dateFrom) {
    clientPayConditions.push('p.payment_date >= ?');
    clientPayParams.push(range.dateFrom);
  }
  if (range.dateTo) {
    clientPayConditions.push('p.payment_date <= ?');
    clientPayParams.push(range.dateTo);
  }

  const clientPayRows = await db.queryAll<{
    company_id: number;
    company_name: string;
    total_cents: number | string;
  }>(
    `SELECT p.company_id, c.company_name, COALESCE(SUM(p.amount_cents), 0) AS total_cents
     FROM payments p
     INNER JOIN companies c ON c.id = p.company_id
     WHERE ${clientPayConditions.join(' AND ')}
     GROUP BY p.company_id, c.company_name
     ORDER BY total_cents DESC
     LIMIT 10`,
    clientPayParams
  );

  const paymentsByClient = clientPayRows.map((r) => ({
    companyId: Number(r.company_id),
    companyName: r.company_name,
    amount: centsToAmount(Number(r.total_cents || 0)),
    amountCents: Number(r.total_cents || 0),
  }));

  const treasury = await getTreasuryOverviewAsync();

  const receivablesCents = Number(receivablesRow?.receivables_cents || 0);
  return {
    period: range,
    kpis: {
      collectedRevenue: centsToAmount(collectedRevenueCents),
      collectedRevenueCents,
      invoicedTotal: centsToAmount(invoicedTotalCents),
      invoicedTotalCents,
      paymentsReceivedTotal: centsToAmount(collectedRevenueCents),
      paymentsReceivedCents: collectedRevenueCents,
      clientReceivables: centsToAmount(receivablesCents),
      clientReceivablesCents: receivablesCents,
      totalExpenses: centsToAmount(totalExpensesCents),
      totalExpensesCents,
      paidExpenses: centsToAmount(Number(expenseTotalsRow?.paid_cents || 0)),
      unpaidExpenses: centsToAmount(Number(expenseTotalsRow?.unpaid_cents || 0)),
      simplifiedResult: centsToAmount(simplifiedResultCents),
      simplifiedResultCents,
      unpaidInvoicesCount: Number(receivablesRow?.unpaid_count || 0),
      partiallyPaidInvoicesCount: Number(receivablesRow?.partial_count || 0),
      overdueClientsCount: Number(receivablesRow?.overdue_clients_count || 0),
      overdueInvoicesCount: Number(receivablesRow?.overdue_count || 0),
      theoreticalCashBalance: treasury.theoreticalBalance,
    },
    charts: {
      monthlySeries,
      expensesByCategory,
      paymentsByClient,
    },
  };
}
