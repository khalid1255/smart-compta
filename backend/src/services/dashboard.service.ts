import { getAsyncDb, getDb } from '../database/connection.ts';
import {
  getRecentAuditLogs,
  getRecentAuditLogsAsync,
  type AuditLogRecord,
} from './audit.service.ts';
import {
  addDaysIso,
  getCasablancaToday,
  syncOverdueDeadlines,
  syncOverdueDeadlinesAsync,
} from './deadlines.service.ts';
import {
  getFinancialDashboard,
  getFinancialDashboardAsync,
} from './financialDashboard.service.ts';
import { centsToAmount } from './financialSettings.service.ts';
import {
  getUnreadNotificationCount,
  getUnreadNotificationCountAsync,
} from './notifications.service.ts';
import {
  syncExpiredQuotations,
  syncExpiredQuotationsAsync,
} from './quotations.service.ts';
import {
  runReminderAutomation,
  runReminderAutomationAsync,
} from './taxReminders.service.ts';
import {
  getTreasuryOverview,
  getTreasuryOverviewAsync,
} from './treasury.service.ts';

export interface DashboardUrgentDeadline {
  id: number;
  title: string;
  taxCategory: string;
  dueDate: string;
  status: string;
  isGlobal: boolean;
  companyName: string | null;
  companyIf: string | null;
}

export interface MonthlyDeadlineTrendPoint {
  month: string;
  label: string;
  total: number;
  completed: number;
  overdue: number;
}

export interface AdminDashboardStats {
  totalClients: number;
  activeClients: number;
  suspendedClients: number;
  documentsUploaded: number;
  upcomingDeadlines: number;
  overdueDeadlines: number;
  quotationsGenerated: number;
  pendingReminders: number;
  // Phase 6 enrichments
  monthDeadlinesTotal: number;
  toProcessDeadlines: number;
  declaredDeadlines: number;
  paidDeadlines: number;
  remindersSentCount: number;
  unreadNotificationsCount: number;
  alerts: {
    dueTodayCount: number;
    dueNext7DaysCount: number;
    overdueCount: number;
    pendingDeclarationCount: number;
    pendingPaymentCount: number;
  };
  monthlyDeadlinesTrend: MonthlyDeadlineTrendPoint[];
  urgentDeadlines: DashboardUrgentDeadline[];
  upcomingDeadlinesList: DashboardUrgentDeadline[];
  clientsByRegime: Array<{ regime: string; count: number }>;
  deadlinesByCategory: Array<{ category: string; count: number }>;
  quotationsByStatus: Array<{ status: string; count: number; totalTtc: number }>;
  recentActivities: AuditLogRecord[];
  financialSummary: AdminDashboardFinancialSummary;
}

export interface AdminDashboardFinancialSummary {
  monthCollectedRevenue: number;
  monthCollectedRevenueCents: number;
  unpaidReceivables: number;
  unpaidReceivablesCents: number;
  unpaidInvoicesCount: number;
  partiallyPaidInvoicesCount: number;
  overdueInvoicesCount: number;
  overdueInvoicesAmount: number;
  overdueInvoicesAmountCents: number;
  treasuryBalance: number;
  treasuryBalanceCents: number;
}

export interface ClientDocumentSummary {
  id: number;
  title: string;
  category: string;
  description: string | null;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
}

export interface ClientDeadlineSummary {
  id: number;
  title: string;
  taxCategory: string;
  description: string | null;
  dueDate: string;
  periodLabel: string | null;
  declaredAt: string | null;
  paidAt: string | null;
  status: string;
  isGlobal: boolean;
}

export interface ClientActivitySummary {
  id: number;
  action: string;
  createdAt: string;
}

export interface ClientOverviewData {
  company: {
    id: number;
    companyName: string;
    legalForm: string;
    ifNumber: string;
    iceNumber: string | null;
    rcNumber: string | null;
    cnssNumber: string | null;
    address: string | null;
    city: string | null;
    phone: string | null;
    email: string | null;
    mainActivity: string | null;
    taxRegime: string | null;
    status: string;
    createdAt: string;
    lastLoginAt: string | null;
  };
  stats: {
    documentsCount: number;
    upcomingDeadlinesCount: number;
    overdueDeadlinesCount: number;
  };
  documents: ClientDocumentSummary[];
  deadlines: ClientDeadlineSummary[];
  recentActivity: ClientActivitySummary[];
}

const SHORT_FR_MONTHS = [
  'Jan',
  'Fév',
  'Mar',
  'Avr',
  'Mai',
  'Juin',
  'Juil',
  'Aoû',
  'Sep',
  'Oct',
  'Nov',
  'Déc',
];

function buildMonthWindow(
  todayIso: string
): Array<{ month: string; label: string }> {
  const [y, m] = todayIso.split('-').map(Number);
  const points: Array<{ month: string; label: string }> = [];
  for (let delta = -2; delta <= 3; delta++) {
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
    const yy = dt.getUTCFullYear();
    const mm = dt.getUTCMonth();
    const monthStr = `${yy}-${String(mm + 1).padStart(2, '0')}`;
    points.push({
      month: monthStr,
      label: `${SHORT_FR_MONTHS[mm]} ${String(yy).slice(2)}`,
    });
  }
  return points;
}

function mapSummaryRow(r: any): DashboardUrgentDeadline {
  return {
    id: Number(r.id),
    title: r.title,
    taxCategory: r.tax_category,
    dueDate: r.due_date,
    status: r.status,
    isGlobal: Number(r.is_global) === 1,
    companyName: r.company_name ?? null,
    companyIf: r.if_number ?? null,
  };
}

export function getAdminDashboardStats(): AdminDashboardStats {
  runReminderAutomation();
  syncExpiredQuotations();
  const db = getDb();
  const today = getCasablancaToday();
  const currentMonth = today.slice(0, 7);
  const in7Days = addDaysIso(today, 7);

  const clientCounts = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active,
         SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) as suspended
       FROM companies
       WHERE is_archived = 0`
    )
    .get() as {
    total: number;
    active: number | null;
    suspended: number | null;
  };

  const docsCount = db
    .prepare('SELECT COUNT(*) as total FROM documents')
    .get() as { total: number };

  const deadlineCounts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours') AND due_date >= ? THEN 1 ELSE 0 END) as upcoming,
         SUM(CASE WHEN status = 'En retard' OR (status IN ('À venir', 'À traiter', 'En cours') AND due_date < ?) THEN 1 ELSE 0 END) as overdue,
         SUM(CASE WHEN substr(due_date, 1, 7) = ? AND status != 'Annulée' THEN 1 ELSE 0 END) as month_total,
         SUM(CASE WHEN status IN ('À traiter', 'En cours') THEN 1 ELSE 0 END) as to_process,
         SUM(CASE WHEN status = 'Déclarée' THEN 1 ELSE 0 END) as declared_count,
         SUM(CASE WHEN status = 'Payée' THEN 1 ELSE 0 END) as paid_count,
         SUM(CASE WHEN due_date = ? AND status NOT IN ('Déclarée', 'Payée', 'Annulée') THEN 1 ELSE 0 END) as due_today,
         SUM(CASE WHEN due_date >= ? AND due_date <= ? AND status NOT IN ('Déclarée', 'Payée', 'Annulée') THEN 1 ELSE 0 END) as due_next_7,
         SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours', 'En retard') THEN 1 ELSE 0 END) as pending_declaration,
         SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours', 'En retard', 'Déclarée') THEN 1 ELSE 0 END) as pending_payment
       FROM tax_deadlines`
    )
    .get(today, today, currentMonth, today, today, in7Days) as {
    upcoming: number | null;
    overdue: number | null;
    month_total: number | null;
    to_process: number | null;
    declared_count: number | null;
    paid_count: number | null;
    due_today: number | null;
    due_next_7: number | null;
    pending_declaration: number | null;
    pending_payment: number | null;
  };

  const quotesCount = db
    .prepare('SELECT COUNT(*) as total FROM quotations')
    .get() as { total: number };

  const legacyRemindersCount = db
    .prepare(
      `SELECT COUNT(*) as total FROM reminders WHERE status = 'PENDING'`
    )
    .get() as { total: number };

  const reminderLogStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN dispatch_status = 'DELIVERED' THEN 1 ELSE 0 END) as delivered_total,
         SUM(CASE WHEN is_treated = 0 THEN 1 ELSE 0 END) as untreated_total
       FROM tax_reminder_logs`
    )
    .get() as {
    delivered_total: number | null;
    untreated_total: number | null;
  };

  const unreadNotificationsCount = getUnreadNotificationCount('ADMIN');

  const monthWindow = buildMonthWindow(today);
  const monthRows = db
    .prepare(
      `SELECT substr(due_date, 1, 7) as ym,
              COUNT(*) as total,
              SUM(CASE WHEN status IN ('Déclarée', 'Payée') THEN 1 ELSE 0 END) as completed,
              SUM(CASE WHEN status = 'En retard' THEN 1 ELSE 0 END) as overdue
       FROM tax_deadlines
       WHERE status != 'Annulée'
         AND substr(due_date, 1, 7) BETWEEN ? AND ?
       GROUP BY ym`
    )
    .all(
      monthWindow[0].month,
      monthWindow[monthWindow.length - 1].month
    ) as Array<{
    ym: string;
    total: number;
    completed: number | null;
    overdue: number | null;
  }>;

  const monthMap = new Map(monthRows.map((r) => [r.ym, r]));
  const monthlyDeadlinesTrend: MonthlyDeadlineTrendPoint[] = monthWindow.map(
    (m) => {
      const hit = monthMap.get(m.month);
      return {
        month: m.month,
        label: m.label,
        total: Number(hit?.total ?? 0),
        completed: Number(hit?.completed ?? 0),
        overdue: Number(hit?.overdue ?? 0),
      };
    }
  );

  const urgentRows = db
    .prepare(
      `SELECT td.id, td.title, td.tax_category, td.due_date, td.status, td.is_global,
              c.company_name, c.if_number
       FROM tax_deadlines td
       LEFT JOIN companies c ON c.id = td.company_id
       WHERE td.status NOT IN ('Déclarée', 'Payée', 'Annulée')
         AND (td.status = 'En retard' OR td.due_date <= ?)
       ORDER BY td.due_date ASC, td.id DESC
       LIMIT 8`
    )
    .all(in7Days) as Array<any>;

  const upcomingRows = db
    .prepare(
      `SELECT td.id, td.title, td.tax_category, td.due_date, td.status, td.is_global,
              c.company_name, c.if_number
       FROM tax_deadlines td
       LEFT JOIN companies c ON c.id = td.company_id
       WHERE td.status IN ('À venir', 'À traiter', 'En cours')
         AND td.due_date >= ?
       ORDER BY td.due_date ASC, td.id DESC
       LIMIT 8`
    )
    .all(today) as Array<any>;

  const clientsByRegime = db
    .prepare(
      `SELECT COALESCE(NULLIF(trim(tax_regime), ''), 'Non défini') as regime, COUNT(*) as count
       FROM companies
       WHERE is_archived = 0
       GROUP BY regime
       ORDER BY count DESC`
    )
    .all() as Array<{ regime: string; count: number }>;

  const deadlinesByCategory = db
    .prepare(
      `SELECT tax_category as category, COUNT(*) as count
       FROM tax_deadlines
       GROUP BY tax_category
       ORDER BY count DESC`
    )
    .all() as Array<{ category: string; count: number }>;

  const quotationsByStatusRows = db
    .prepare(
      `SELECT status, COUNT(*) as count, COALESCE(SUM(total_ttc), 0) as total_ttc
       FROM quotations
       GROUP BY status
       ORDER BY count DESC`
    )
    .all() as Array<{ status: string; count: number; total_ttc: number }>;

  const recentActivities = getRecentAuditLogs(15);

  const combinedPendingReminders =
    Number(legacyRemindersCount.total ?? 0) +
    Number(reminderLogStats.untreated_total ?? 0);

  const monthFinancials = getFinancialDashboard({ preset: 'MONTH' });
  const treasury = getTreasuryOverview();
  const overdueInvoicesRow = db
    .prepare(
      `SELECT
         COUNT(*) AS overdue_count,
         COALESCE(SUM(remaining_cents), 0) AS overdue_amount_cents
       FROM invoices
       WHERE status = 'En retard'
         AND remaining_cents > 0`
    )
    .get() as { overdue_count: number; overdue_amount_cents: number };

  const overdueInvoicesCount = Number(overdueInvoicesRow.overdue_count || 0);
  const overdueInvoicesAmountCents = Number(
    overdueInvoicesRow.overdue_amount_cents || 0
  );

  return {
    totalClients: Number(clientCounts.total ?? 0),
    activeClients: Number(clientCounts.active ?? 0),
    suspendedClients: Number(clientCounts.suspended ?? 0),
    documentsUploaded: Number(docsCount.total ?? 0),
    upcomingDeadlines: Number(deadlineCounts.upcoming ?? 0),
    overdueDeadlines: Number(deadlineCounts.overdue ?? 0),
    quotationsGenerated: Number(quotesCount.total ?? 0),
    pendingReminders: combinedPendingReminders,
    monthDeadlinesTotal: Number(deadlineCounts.month_total ?? 0),
    toProcessDeadlines: Number(deadlineCounts.to_process ?? 0),
    declaredDeadlines: Number(deadlineCounts.declared_count ?? 0),
    paidDeadlines: Number(deadlineCounts.paid_count ?? 0),
    remindersSentCount: Number(reminderLogStats.delivered_total ?? 0),
    unreadNotificationsCount,
    alerts: {
      dueTodayCount: Number(deadlineCounts.due_today ?? 0),
      dueNext7DaysCount: Number(deadlineCounts.due_next_7 ?? 0),
      overdueCount: Number(deadlineCounts.overdue ?? 0),
      pendingDeclarationCount: Number(deadlineCounts.pending_declaration ?? 0),
      pendingPaymentCount: Number(deadlineCounts.pending_payment ?? 0),
    },
    monthlyDeadlinesTrend,
    urgentDeadlines: urgentRows.map(mapSummaryRow),
    upcomingDeadlinesList: upcomingRows.map(mapSummaryRow),
    clientsByRegime: clientsByRegime.map((r) => ({
      regime: r.regime,
      count: Number(r.count ?? 0),
    })),
    deadlinesByCategory: deadlinesByCategory.map((d) => ({
      category: d.category,
      count: Number(d.count ?? 0),
    })),
    quotationsByStatus: quotationsByStatusRows.map((q) => ({
      status: q.status,
      count: Number(q.count ?? 0),
      totalTtc: Number(q.total_ttc ?? 0),
    })),
    recentActivities,
    financialSummary: {
      monthCollectedRevenue: monthFinancials.kpis.collectedRevenue,
      monthCollectedRevenueCents: monthFinancials.kpis.collectedRevenueCents,
      unpaidReceivables: monthFinancials.kpis.clientReceivables,
      unpaidReceivablesCents: monthFinancials.kpis.clientReceivablesCents,
      unpaidInvoicesCount: monthFinancials.kpis.unpaidInvoicesCount,
      partiallyPaidInvoicesCount:
        monthFinancials.kpis.partiallyPaidInvoicesCount,
      overdueInvoicesCount,
      overdueInvoicesAmount: centsToAmount(overdueInvoicesAmountCents),
      overdueInvoicesAmountCents,
      treasuryBalance: treasury.theoreticalBalance,
      treasuryBalanceCents: treasury.theoreticalBalanceCents,
    },
  };
}

export async function getAdminDashboardStatsAsync(): Promise<AdminDashboardStats> {
  await runReminderAutomationAsync();
  await syncExpiredQuotationsAsync();
  const db = await getAsyncDb();
  const today = getCasablancaToday();
  const currentMonth = today.slice(0, 7);
  const in7Days = addDaysIso(today, 7);

  const clientCounts = await db.queryOne<{
    total: number;
    active: number | null;
    suspended: number | null;
  }>(
    `SELECT
       COUNT(*) as total,
       SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active,
       SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) as suspended
     FROM companies
     WHERE is_archived = 0`
  );

  const docsCount = await db.queryOne<{ total: number }>(
    'SELECT COUNT(*) as total FROM documents'
  );

  const deadlineCounts = await db.queryOne<{
    upcoming: number | null;
    overdue: number | null;
    month_total: number | null;
    to_process: number | null;
    declared_count: number | null;
    paid_count: number | null;
    due_today: number | null;
    due_next_7: number | null;
    pending_declaration: number | null;
    pending_payment: number | null;
  }>(
    `SELECT
       SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours') AND due_date >= ? THEN 1 ELSE 0 END) as upcoming,
       SUM(CASE WHEN status = 'En retard' OR (status IN ('À venir', 'À traiter', 'En cours') AND due_date < ?) THEN 1 ELSE 0 END) as overdue,
       SUM(CASE WHEN substr(due_date, 1, 7) = ? AND status != 'Annulée' THEN 1 ELSE 0 END) as month_total,
       SUM(CASE WHEN status IN ('À traiter', 'En cours') THEN 1 ELSE 0 END) as to_process,
       SUM(CASE WHEN status = 'Déclarée' THEN 1 ELSE 0 END) as declared_count,
       SUM(CASE WHEN status = 'Payée' THEN 1 ELSE 0 END) as paid_count,
       SUM(CASE WHEN due_date = ? AND status NOT IN ('Déclarée', 'Payée', 'Annulée') THEN 1 ELSE 0 END) as due_today,
       SUM(CASE WHEN due_date >= ? AND due_date <= ? AND status NOT IN ('Déclarée', 'Payée', 'Annulée') THEN 1 ELSE 0 END) as due_next_7,
       SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours', 'En retard') THEN 1 ELSE 0 END) as pending_declaration,
       SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours', 'En retard', 'Déclarée') THEN 1 ELSE 0 END) as pending_payment
     FROM tax_deadlines`,
    [today, today, currentMonth, today, today, in7Days]
  );

  const quotesCount = await db.queryOne<{ total: number }>(
    'SELECT COUNT(*) as total FROM quotations'
  );

  const legacyRemindersCount = await db.queryOne<{ total: number }>(
    `SELECT COUNT(*) as total FROM reminders WHERE status = 'PENDING'`
  );

  const reminderLogStats = await db.queryOne<{
    delivered_total: number | null;
    untreated_total: number | null;
  }>(
    `SELECT
       SUM(CASE WHEN dispatch_status = 'DELIVERED' THEN 1 ELSE 0 END) as delivered_total,
       SUM(CASE WHEN is_treated = 0 THEN 1 ELSE 0 END) as untreated_total
     FROM tax_reminder_logs`
  );

  const unreadNotificationsCount = await getUnreadNotificationCountAsync(
    'ADMIN'
  );

  const monthWindow = buildMonthWindow(today);
  const monthRows = await db.queryAll<{
    ym: string;
    total: number;
    completed: number | null;
    overdue: number | null;
  }>(
    `SELECT substr(due_date, 1, 7) as ym,
            COUNT(*) as total,
            SUM(CASE WHEN status IN ('Déclarée', 'Payée') THEN 1 ELSE 0 END) as completed,
            SUM(CASE WHEN status = 'En retard' THEN 1 ELSE 0 END) as overdue
     FROM tax_deadlines
     WHERE status != 'Annulée'
       AND substr(due_date, 1, 7) BETWEEN ? AND ?
     GROUP BY ym`,
    [monthWindow[0].month, monthWindow[monthWindow.length - 1].month]
  );

  const monthMap = new Map(monthRows.map((r) => [r.ym, r]));
  const monthlyDeadlinesTrend: MonthlyDeadlineTrendPoint[] = monthWindow.map(
    (m) => {
      const hit = monthMap.get(m.month);
      return {
        month: m.month,
        label: m.label,
        total: Number(hit?.total ?? 0),
        completed: Number(hit?.completed ?? 0),
        overdue: Number(hit?.overdue ?? 0),
      };
    }
  );

  const urgentRows = await db.queryAll<any>(
    `SELECT td.id, td.title, td.tax_category, td.due_date, td.status, td.is_global,
            c.company_name, c.if_number
     FROM tax_deadlines td
     LEFT JOIN companies c ON c.id = td.company_id
     WHERE td.status NOT IN ('Déclarée', 'Payée', 'Annulée')
       AND (td.status = 'En retard' OR td.due_date <= ?)
     ORDER BY td.due_date ASC, td.id DESC
     LIMIT 8`,
    [in7Days]
  );

  const upcomingRows = await db.queryAll<any>(
    `SELECT td.id, td.title, td.tax_category, td.due_date, td.status, td.is_global,
            c.company_name, c.if_number
     FROM tax_deadlines td
     LEFT JOIN companies c ON c.id = td.company_id
     WHERE td.status IN ('À venir', 'À traiter', 'En cours')
       AND td.due_date >= ?
     ORDER BY td.due_date ASC, td.id DESC
     LIMIT 8`,
    [today]
  );

  const clientsByRegime = await db.queryAll<{ regime: string; count: number }>(
    `SELECT COALESCE(NULLIF(trim(tax_regime), ''), 'Non défini') as regime, COUNT(*) as count
     FROM companies
     WHERE is_archived = 0
     GROUP BY regime
     ORDER BY count DESC`
  );

  const deadlinesByCategory = await db.queryAll<{
    category: string;
    count: number;
  }>(
    `SELECT tax_category as category, COUNT(*) as count
     FROM tax_deadlines
     GROUP BY tax_category
     ORDER BY count DESC`
  );

  const quotationsByStatusRows = await db.queryAll<{
    status: string;
    count: number;
    total_ttc: number;
  }>(
    `SELECT status, COUNT(*) as count, COALESCE(SUM(total_ttc), 0) as total_ttc
     FROM quotations
     GROUP BY status
     ORDER BY count DESC`
  );

  const recentActivities = await getRecentAuditLogsAsync(15);

  const combinedPendingReminders =
    Number(legacyRemindersCount?.total ?? 0) +
    Number(reminderLogStats?.untreated_total ?? 0);

  const monthFinancials = await getFinancialDashboardAsync({ preset: 'MONTH' });
  const treasury = await getTreasuryOverviewAsync();
  const overdueInvoicesRow = await db.queryOne<{
    overdue_count: number;
    overdue_amount_cents: number;
  }>(
    `SELECT
       COUNT(*) AS overdue_count,
       COALESCE(SUM(remaining_cents), 0) AS overdue_amount_cents
     FROM invoices
     WHERE status = 'En retard'
       AND remaining_cents > 0`
  );

  const overdueInvoicesCount = Number(overdueInvoicesRow?.overdue_count ?? 0);
  const overdueInvoicesAmountCents = Number(
    overdueInvoicesRow?.overdue_amount_cents ?? 0
  );

  return {
    totalClients: Number(clientCounts?.total ?? 0),
    activeClients: Number(clientCounts?.active ?? 0),
    suspendedClients: Number(clientCounts?.suspended ?? 0),
    documentsUploaded: Number(docsCount?.total ?? 0),
    upcomingDeadlines: Number(deadlineCounts?.upcoming ?? 0),
    overdueDeadlines: Number(deadlineCounts?.overdue ?? 0),
    quotationsGenerated: Number(quotesCount?.total ?? 0),
    pendingReminders: combinedPendingReminders,
    monthDeadlinesTotal: Number(deadlineCounts?.month_total ?? 0),
    toProcessDeadlines: Number(deadlineCounts?.to_process ?? 0),
    declaredDeadlines: Number(deadlineCounts?.declared_count ?? 0),
    paidDeadlines: Number(deadlineCounts?.paid_count ?? 0),
    remindersSentCount: Number(reminderLogStats?.delivered_total ?? 0),
    unreadNotificationsCount,
    alerts: {
      dueTodayCount: Number(deadlineCounts?.due_today ?? 0),
      dueNext7DaysCount: Number(deadlineCounts?.due_next_7 ?? 0),
      overdueCount: Number(deadlineCounts?.overdue ?? 0),
      pendingDeclarationCount: Number(
        deadlineCounts?.pending_declaration ?? 0
      ),
      pendingPaymentCount: Number(deadlineCounts?.pending_payment ?? 0),
    },
    monthlyDeadlinesTrend,
    urgentDeadlines: urgentRows.map(mapSummaryRow),
    upcomingDeadlinesList: upcomingRows.map(mapSummaryRow),
    clientsByRegime: clientsByRegime.map((r) => ({
      regime: r.regime,
      count: Number(r.count ?? 0),
    })),
    deadlinesByCategory: deadlinesByCategory.map((d) => ({
      category: d.category,
      count: Number(d.count ?? 0),
    })),
    quotationsByStatus: quotationsByStatusRows.map((q) => ({
      status: q.status,
      count: Number(q.count ?? 0),
      totalTtc: Number(q.total_ttc ?? 0),
    })),
    recentActivities,
    financialSummary: {
      monthCollectedRevenue: monthFinancials.kpis.collectedRevenue,
      monthCollectedRevenueCents: monthFinancials.kpis.collectedRevenueCents,
      unpaidReceivables: monthFinancials.kpis.clientReceivables,
      unpaidReceivablesCents: monthFinancials.kpis.clientReceivablesCents,
      unpaidInvoicesCount: monthFinancials.kpis.unpaidInvoicesCount,
      partiallyPaidInvoicesCount:
        monthFinancials.kpis.partiallyPaidInvoicesCount,
      overdueInvoicesCount,
      overdueInvoicesAmount: centsToAmount(overdueInvoicesAmountCents),
      overdueInvoicesAmountCents,
      treasuryBalance: treasury.theoreticalBalance,
      treasuryBalanceCents: treasury.theoreticalBalanceCents,
    },
  };
}

export function getClientOverview(companyId: number): ClientOverviewData | null {
  syncOverdueDeadlines();
  const db = getDb();
  const today = getCasablancaToday();

  // Strictly select public/client-safe columns; NEVER select accounting_notes or access_code_hash
  const company = db
    .prepare(
      `SELECT id, company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
              address, city, phone, email, main_activity, tax_regime, status, created_at, last_login_at
       FROM companies
       WHERE id = ? AND is_archived = 0`
    )
    .get(companyId) as
    | {
        id: number;
        company_name: string;
        legal_form: string;
        if_number: string;
        ice_number: string | null;
        rc_number: string | null;
        cnss_number: string | null;
        address: string | null;
        city: string | null;
        phone: string | null;
        email: string | null;
        main_activity: string | null;
        tax_regime: string | null;
        status: string;
        created_at: string;
        last_login_at: string | null;
      }
    | undefined;

  if (!company) {
    return null;
  }

  const docsCount = db
    .prepare('SELECT COUNT(*) as total FROM documents WHERE company_id = ?')
    .get(companyId) as { total: number };

  const deadlineStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours') AND due_date >= ? THEN 1 ELSE 0 END) as upcoming,
         SUM(CASE WHEN status = 'En retard' OR (status IN ('À venir', 'À traiter', 'En cours') AND due_date < ?) THEN 1 ELSE 0 END) as overdue
       FROM tax_deadlines
       WHERE is_global = 1
          OR company_id = ?
          OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = tax_deadlines.id AND tdc.company_id = ?)`
    )
    .get(today, today, companyId, companyId) as {
    upcoming: number | null;
    overdue: number | null;
  };

  const docRows = db
    .prepare(
      `SELECT id, title, category, description, original_filename, mime_type, file_size, created_at
       FROM documents
       WHERE company_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 20`
    )
    .all(companyId) as Array<{
    id: number;
    title: string;
    category: string;
    description: string | null;
    original_filename: string;
    mime_type: string;
    file_size: number;
    created_at: string;
  }>;

  const deadlineRows = db
    .prepare(
      `SELECT id, title, tax_category, description, due_date, period_label, declared_at, paid_at, status, is_global
       FROM tax_deadlines
       WHERE is_global = 1
          OR company_id = ?
          OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = tax_deadlines.id AND tdc.company_id = ?)
       ORDER BY due_date ASC, id DESC
       LIMIT 20`
    )
    .all(companyId, companyId) as Array<{
    id: number;
    title: string;
    tax_category: string;
    description: string | null;
    due_date: string;
    period_label: string | null;
    declared_at: string | null;
    paid_at: string | null;
    status: string;
    is_global: number;
  }>;

  // Client-only relevant session activity; NEVER expose admin audit logs or other companies' events
  const activityRows = db
    .prepare(
      `SELECT id, action, created_at
       FROM audit_logs
       WHERE actor_role = 'CLIENT'
         AND actor_id = ?
         AND action IN ('CLIENT_LOGIN_SUCCESS', 'LOGOUT')
       ORDER BY id DESC
       LIMIT 10`
    )
    .all(companyId) as Array<{
    id: number;
    action: string;
    created_at: string;
  }>;

  return {
    company: {
      id: Number(company.id),
      companyName: company.company_name,
      legalForm: company.legal_form,
      ifNumber: company.if_number,
      iceNumber: company.ice_number,
      rcNumber: company.rc_number,
      cnssNumber: company.cnss_number,
      address: company.address,
      city: company.city,
      phone: company.phone,
      email: company.email,
      mainActivity: company.main_activity,
      taxRegime: company.tax_regime,
      status: company.status,
      createdAt: company.created_at,
      lastLoginAt: company.last_login_at,
    },
    stats: {
      documentsCount: Number(docsCount.total ?? 0),
      upcomingDeadlinesCount: Number(deadlineStats.upcoming ?? 0),
      overdueDeadlinesCount: Number(deadlineStats.overdue ?? 0),
    },
    documents: docRows.map((d) => ({
      id: Number(d.id),
      title: d.title,
      category: d.category,
      description: d.description,
      originalFilename: d.original_filename,
      mimeType: d.mime_type,
      fileSize: Number(d.file_size),
      createdAt: d.created_at,
    })),
    deadlines: deadlineRows.map((dl) => ({
      id: Number(dl.id),
      title: dl.title,
      taxCategory: dl.tax_category,
      description: dl.description,
      dueDate: dl.due_date,
      periodLabel: dl.period_label,
      declaredAt: dl.declared_at,
      paidAt: dl.paid_at,
      status: dl.status,
      isGlobal: Number(dl.is_global) === 1,
    })),
    recentActivity: activityRows.map((a) => ({
      id: Number(a.id),
      action: a.action,
      createdAt: a.created_at,
    })),
  };
}

export async function getClientOverviewAsync(
  companyId: number
): Promise<ClientOverviewData | null> {
  await syncOverdueDeadlinesAsync();
  const db = await getAsyncDb();
  const today = getCasablancaToday();

  // Strictly select public/client-safe columns; NEVER select accounting_notes or access_code_hash
  const company = await db.queryOne<{
    id: number;
    company_name: string;
    legal_form: string;
    if_number: string;
    ice_number: string | null;
    rc_number: string | null;
    cnss_number: string | null;
    address: string | null;
    city: string | null;
    phone: string | null;
    email: string | null;
    main_activity: string | null;
    tax_regime: string | null;
    status: string;
    created_at: string;
    last_login_at: string | null;
  }>(
    `SELECT id, company_name, legal_form, if_number, ice_number, rc_number, cnss_number,
            address, city, phone, email, main_activity, tax_regime, status, created_at, last_login_at
     FROM companies
     WHERE id = ? AND is_archived = 0`,
    [companyId]
  );

  if (!company) {
    return null;
  }

  const docsCount = await db.queryOne<{ total: number }>(
    'SELECT COUNT(*) as total FROM documents WHERE company_id = ?',
    [companyId]
  );

  const deadlineStats = await db.queryOne<{
    upcoming: number | null;
    overdue: number | null;
  }>(
    `SELECT
       SUM(CASE WHEN status IN ('À venir', 'À traiter', 'En cours') AND due_date >= ? THEN 1 ELSE 0 END) as upcoming,
       SUM(CASE WHEN status = 'En retard' OR (status IN ('À venir', 'À traiter', 'En cours') AND due_date < ?) THEN 1 ELSE 0 END) as overdue
     FROM tax_deadlines
     WHERE is_global = 1
        OR company_id = ?
        OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = tax_deadlines.id AND tdc.company_id = ?)`,
    [today, today, companyId, companyId]
  );

  const docRows = await db.queryAll<{
    id: number;
    title: string;
    category: string;
    description: string | null;
    original_filename: string;
    mime_type: string;
    file_size: number;
    created_at: string;
  }>(
    `SELECT id, title, category, description, original_filename, mime_type, file_size, created_at
     FROM documents
     WHERE company_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 20`,
    [companyId]
  );

  const deadlineRows = await db.queryAll<{
    id: number;
    title: string;
    tax_category: string;
    description: string | null;
    due_date: string;
    period_label: string | null;
    declared_at: string | null;
    paid_at: string | null;
    status: string;
    is_global: number;
  }>(
    `SELECT id, title, tax_category, description, due_date, period_label, declared_at, paid_at, status, is_global
     FROM tax_deadlines
     WHERE is_global = 1
        OR company_id = ?
        OR EXISTS (SELECT 1 FROM tax_deadline_companies tdc WHERE tdc.deadline_id = tax_deadlines.id AND tdc.company_id = ?)
     ORDER BY due_date ASC, id DESC
     LIMIT 20`,
    [companyId, companyId]
  );

  // Client-only relevant session activity; NEVER expose admin audit logs or other companies' events
  const activityRows = await db.queryAll<{
    id: number;
    action: string;
    created_at: string;
  }>(
    `SELECT id, action, created_at
     FROM audit_logs
     WHERE actor_role = 'CLIENT'
       AND actor_id = ?
       AND action IN ('CLIENT_LOGIN_SUCCESS', 'LOGOUT')
     ORDER BY id DESC
     LIMIT 10`,
    [companyId]
  );

  return {
    company: {
      id: Number(company.id),
      companyName: company.company_name,
      legalForm: company.legal_form,
      ifNumber: company.if_number,
      iceNumber: company.ice_number,
      rcNumber: company.rc_number,
      cnssNumber: company.cnss_number,
      address: company.address,
      city: company.city,
      phone: company.phone,
      email: company.email,
      mainActivity: company.main_activity,
      taxRegime: company.tax_regime,
      status: company.status,
      createdAt: company.created_at,
      lastLoginAt: company.last_login_at,
    },
    stats: {
      documentsCount: Number(docsCount?.total ?? 0),
      upcomingDeadlinesCount: Number(deadlineStats?.upcoming ?? 0),
      overdueDeadlinesCount: Number(deadlineStats?.overdue ?? 0),
    },
    documents: docRows.map((d) => ({
      id: Number(d.id),
      title: d.title,
      category: d.category,
      description: d.description,
      originalFilename: d.original_filename,
      mimeType: d.mime_type,
      fileSize: Number(d.file_size),
      createdAt: d.created_at,
    })),
    deadlines: deadlineRows.map((dl) => ({
      id: Number(dl.id),
      title: dl.title,
      taxCategory: dl.tax_category,
      description: dl.description,
      dueDate: dl.due_date,
      periodLabel: dl.period_label,
      declaredAt: dl.declared_at,
      paidAt: dl.paid_at,
      status: dl.status,
      isGlobal: Number(dl.is_global) === 1,
    })),
    recentActivity: activityRows.map((a) => ({
      id: Number(a.id),
      action: a.action,
      createdAt: a.created_at,
    })),
  };
}
