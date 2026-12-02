import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ArrowRight } from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { StatCard } from '../components/StatCard';
import { StatusText } from '../components/StatusBadge';
import {
  formatAuditAction,
  formatDateCasablanca,
  formatDateTimeCasablanca,
  formatMad,
} from '../utils/format';
import type { DeadlinesSubTab } from './DeadlinesPage';
import type { FinanceTabId } from './FinancePage';

interface AuditLogEntry {
  id: number;
  actor_role: string;
  actor_label: string;
  action: string;
  target_type: string | null;
  target_id: number | null;
  ip_address: string | null;
  created_at: string;
}

interface DashboardDeadlineRow {
  id: number;
  title: string;
  taxCategory: string;
  dueDate: string;
  status: string;
  isGlobal: boolean;
  companyName: string | null;
  companyIf: string | null;
}

interface MonthlyTrendPoint {
  month: string;
  label: string;
  total: number;
  completed: number;
  overdue: number;
}

interface AdminDashboardData {
  totalClients: number;
  activeClients: number;
  suspendedClients: number;
  documentsUploaded: number;
  upcomingDeadlines: number;
  overdueDeadlines: number;
  quotationsGenerated: number;
  pendingReminders: number;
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
  monthlyDeadlinesTrend: MonthlyTrendPoint[];
  urgentDeadlines: DashboardDeadlineRow[];
  upcomingDeadlinesList: DashboardDeadlineRow[];
  clientsByRegime: Array<{ regime: string; count: number }>;
  deadlinesByCategory: Array<{ category: string; count: number }>;
  quotationsByStatus: Array<{ status: string; count: number; totalTtc: number }>;
  recentActivities: AuditLogEntry[];
  financialSummary: {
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
  };
}

function BarDistributionChart({
  title,
  emptyMessage,
  rows,
  accentClass = 'bg-navy-900',
}: {
  title: string;
  emptyMessage: string;
  rows: Array<{ label: string; count: number; sublabel?: string }>;
  accentClass?: string;
}) {
  const maxVal = Math.max(1, ...rows.map((r) => r.count));

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6">
      <h2 className="text-sm font-semibold text-slate-900 mb-4">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500 py-6">{emptyMessage}</p>
      ) : (
        <div className="space-y-3.5">
          {rows.map((row) => {
            const widthPct = Math.max(
              4,
              Math.round((row.count / maxVal) * 100)
            );
            return (
              <div key={row.label} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2 text-xs min-w-0">
                  <span className="text-slate-700 font-medium truncate min-w-0">
                    {row.label}
                  </span>
                  <span className="font-mono tabular-nums text-slate-600 shrink-0">
                    {row.count}
                    {row.sublabel ? ` · ${row.sublabel}` : ''}
                  </span>
                </div>
                <div className="h-2 w-full bg-slate-100 rounded-sm overflow-hidden">
                  <div
                    className={`h-full ${accentClass} rounded-sm`}
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function AdminDashboardPage({
  onOpenAuditLogs,
  onOpenDeadlines,
  onOpenFinance,
}: {
  onOpenAuditLogs: () => void;
  onOpenDeadlines?: (subTab?: DeadlinesSubTab, deadlineId?: number) => void;
  onOpenFinance?: (subTab?: FinanceTabId) => void;
}) {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result =
        await apiRequest<AdminDashboardData>('/api/admin/dashboard');
      setData(result);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les indicateurs du tableau de bord.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading && !data) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 bg-white border border-slate-200 rounded-lg p-5 animate-pulse"
            />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-white border border-red-200 rounded-lg p-6 space-y-3">
        <p className="text-sm font-medium text-red-800">{error}</p>
        <button
          type="button"
          onClick={loadDashboard}
          className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800"
        >
          Réessayer
        </button>
      </div>
    );
  }

  if (!data) return null;

  const alertsList = [
    {
      label: "Échéances aujourd'hui",
      count: data.alerts.dueTodayCount,
      tone:
        data.alerts.dueTodayCount > 0 ? 'text-amber-700' : 'text-slate-900',
      subTab: 'calendar' as DeadlinesSubTab,
    },
    {
      label: 'Dans les 7 prochains jours',
      count: data.alerts.dueNext7DaysCount,
      tone: 'text-navy-900',
      subTab: 'calendar' as DeadlinesSubTab,
    },
    {
      label: 'Échéances en retard',
      count: data.alerts.overdueCount,
      tone: data.alerts.overdueCount > 0 ? 'text-red-700' : 'text-slate-900',
      subTab: 'calendar' as DeadlinesSubTab,
    },
    {
      label: 'Déclarations en attente',
      count: data.alerts.pendingDeclarationCount,
      tone: 'text-slate-900',
      subTab: 'tracking' as DeadlinesSubTab,
    },
    {
      label: 'Paiements en attente',
      count: data.alerts.pendingPaymentCount,
      tone: 'text-slate-900',
      subTab: 'tracking' as DeadlinesSubTab,
    },
    {
      label: 'Notifications non lues',
      count: data.unreadNotificationsCount,
      tone:
        data.unreadNotificationsCount > 0
          ? 'text-gold-600'
          : 'text-slate-900',
      subTab: 'notifications' as DeadlinesSubTab,
    },
  ];

  return (
    <div className="space-y-8">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Synthèse du cabinet
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Données consolidées en temps réel depuis la base SQLite · Devise MAD
            · Africa/Casablanca
          </p>
        </div>
        <button
          type="button"
          onClick={loadDashboard}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Actualiser</span>
        </button>
      </div>

      {/* Phase 6: Dynamic Fiscal Alerts Strip */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Alertes fiscales dynamiques
          </h3>
          {onOpenDeadlines && (
            <button
              type="button"
              onClick={() => onOpenDeadlines('calendar')}
              className="inline-flex items-center gap-1 text-xs font-medium text-navy-900 hover:text-gold-600"
            >
              <span>Ouvrir le calendrier fiscal</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-slate-100">
          {alertsList.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={() => onOpenDeadlines?.(a.subTab)}
              className="p-4 text-left hover:bg-slate-50/70 transition-colors"
            >
              <span className="block text-[11px] font-medium text-slate-500">
                {a.label}
              </span>
              <span
                className={`mt-1 block text-xl font-semibold font-mono tabular-nums ${a.tone}`}
              >
                {a.count}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* KPI Row 1: Clients & Documents */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label="Nombre total de clients"
          value={data.totalClients}
          detail="Entreprises enregistrées dans la base"
        />
        <StatCard
          label="Clients actifs"
          value={data.activeClients}
          detail="Comptes disposant d'un accès actif"
          tone="success"
        />
        <StatCard
          label="Clients suspendus"
          value={data.suspendedClients}
          detail="Accès portail temporairement bloqué"
          tone={data.suspendedClients > 0 ? 'danger' : 'neutral'}
        />
        <StatCard
          label="Documents téléversés"
          value={data.documentsUploaded}
          detail="Pièces comptables et fiscales archivées"
          tone="gold"
        />
      </div>

      {/* KPI Row 2: Phase 6 Fiscal Calendar & Quotations */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label="Échéances du mois"
          value={data.monthDeadlinesTotal}
          detail={`${data.upcomingDeadlines} à venir au total · ${data.toProcessDeadlines} à traiter/en cours`}
        />
        <StatCard
          label="Déclarées / Payées"
          value={data.declaredDeadlines + data.paidDeadlines}
          detail={`${data.declaredDeadlines} déclarées · ${data.paidDeadlines} payées`}
          tone="success"
        />
        <StatCard
          label="Rappels générés"
          value={data.remindersSentCount}
          detail={`${data.pendingReminders} relance(s) ou rappel(s) en attente`}
          tone={data.pendingReminders > 0 ? 'warning' : 'neutral'}
        />
        <StatCard
          label="Devis générés"
          value={data.quotationsGenerated}
          detail="Propositions tarifaires enregistrées"
        />
      </div>

      {/* Phase 7: Financial Executive Summary */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Synthèse financière du cabinet
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Encaissements du mois en cours, créances clients, retards de
              paiement et trésorerie · Devise MAD
            </p>
          </div>
          {onOpenFinance && (
            <div className="flex flex-wrap items-center gap-3 text-xs font-medium">
              <button
                type="button"
                onClick={() => onOpenFinance('invoices')}
                className="text-slate-600 hover:text-navy-900 transition-colors"
              >
                Facturation
              </button>
              <button
                type="button"
                onClick={() => onOpenFinance('payments')}
                className="text-slate-600 hover:text-navy-900 transition-colors"
              >
                Paiements
              </button>
              <button
                type="button"
                onClick={() => onOpenFinance('reminders')}
                className="text-slate-600 hover:text-navy-900 transition-colors"
              >
                Relances
              </button>
              <button
                type="button"
                onClick={() => onOpenFinance('treasury')}
                className="text-slate-600 hover:text-navy-900 transition-colors"
              >
                Trésorerie
              </button>
              <button
                type="button"
                onClick={() => onOpenFinance('dashboard')}
                className="inline-flex items-center gap-1 text-navy-900 hover:text-gold-600 transition-colors"
              >
                <span>Ouvrir la gestion financière</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => onOpenFinance?.('payments')}
            disabled={!onOpenFinance}
            className="text-left rounded-lg transition-shadow hover:shadow-sm disabled:cursor-default focus:outline-none focus:ring-2 focus:ring-navy-900/20"
          >
            <StatCard
              label="Paiements encaissés (mois)"
              value={formatMad(data.financialSummary.monthCollectedRevenue)}
              detail="Règlements clients encaissés ce mois-ci"
              tone="success"
            />
          </button>
          <button
            type="button"
            onClick={() => onOpenFinance?.('invoices')}
            disabled={!onOpenFinance}
            className="text-left rounded-lg transition-shadow hover:shadow-sm disabled:cursor-default focus:outline-none focus:ring-2 focus:ring-navy-900/20"
          >
            <StatCard
              label="Créances clients impayées"
              value={formatMad(data.financialSummary.unpaidReceivables)}
              detail={`${data.financialSummary.unpaidInvoicesCount} impayée(s) · ${data.financialSummary.partiallyPaidInvoicesCount} partielle(s)`}
              tone={
                data.financialSummary.unpaidReceivables > 0 ? 'gold' : 'neutral'
              }
            />
          </button>
          <button
            type="button"
            onClick={() => onOpenFinance?.('reminders')}
            disabled={!onOpenFinance}
            className="text-left rounded-lg transition-shadow hover:shadow-sm disabled:cursor-default focus:outline-none focus:ring-2 focus:ring-navy-900/20"
          >
            <StatCard
              label="Factures en retard"
              value={formatMad(data.financialSummary.overdueInvoicesAmount)}
              detail={`${data.financialSummary.overdueInvoicesCount} facture(s) échue(s) non soldée(s)`}
              tone={
                data.financialSummary.overdueInvoicesCount > 0
                  ? 'danger'
                  : 'neutral'
              }
            />
          </button>
          <button
            type="button"
            onClick={() => onOpenFinance?.('treasury')}
            disabled={!onOpenFinance}
            className="text-left rounded-lg transition-shadow hover:shadow-sm disabled:cursor-default focus:outline-none focus:ring-2 focus:ring-navy-900/20"
          >
            <StatCard
              label="Solde de trésorerie actuel"
              value={formatMad(data.financialSummary.treasuryBalance)}
              detail="Solde théorique cumulé du cabinet"
              tone={
                data.financialSummary.treasuryBalance < 0
                  ? 'danger'
                  : 'neutral'
              }
            />
          </button>
        </div>
      </section>

      {/* Urgent & Upcoming Deadlines Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Échéances urgentes (retard ou J-7)
            </h3>
            {onOpenDeadlines && (
              <button
                type="button"
                onClick={() => onOpenDeadlines('calendar')}
                className="text-xs font-medium text-navy-900 hover:text-gold-600"
              >
                Tout gérer
              </button>
            )}
          </div>
          {data.urgentDeadlines.length === 0 ? (
            <div className="p-4 sm:p-6 text-xs text-slate-500">
              Aucune échéance urgente ou en retard actuellement.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {data.urgentDeadlines.map((dl) => (
                <li
                  key={dl.id}
                  className="px-4 sm:px-6 py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4 hover:bg-slate-50/70"
                >
                  <button
                    type="button"
                    onClick={() => onOpenDeadlines?.('calendar', dl.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="font-semibold text-slate-900 truncate hover:underline">
                      {dl.title}
                    </p>
                    <p className="text-slate-500 mt-0.5 truncate">
                      {dl.taxCategory} ·{' '}
                      {dl.isGlobal
                        ? 'Globale'
                        : dl.companyName || 'Entreprise'}
                    </p>
                  </button>
                  <div className="text-right shrink-0">
                    <p className="font-mono tabular-nums text-slate-800">
                      {formatDateCasablanca(dl.dueDate)}
                    </p>
                    <StatusText status={dl.status} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Prochaines obligations planifiées
            </h3>
            {onOpenDeadlines && (
              <button
                type="button"
                onClick={() => onOpenDeadlines('templates')}
                className="text-xs font-medium text-navy-900 hover:text-gold-600"
              >
                Modèles récurrents
              </button>
            )}
          </div>
          {data.upcomingDeadlinesList.length === 0 ? (
            <div className="p-4 sm:p-6 text-xs text-slate-500">
              Aucune échéance future enregistrée.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {data.upcomingDeadlinesList.map((dl) => (
                <li
                  key={dl.id}
                  className="px-4 sm:px-6 py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4 hover:bg-slate-50/70"
                >
                  <button
                    type="button"
                    onClick={() => onOpenDeadlines?.('calendar', dl.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="font-semibold text-slate-900 truncate hover:underline">
                      {dl.title}
                    </p>
                    <p className="text-slate-500 mt-0.5 truncate">
                      {dl.taxCategory} ·{' '}
                      {dl.isGlobal
                        ? 'Globale'
                        : dl.companyName || 'Entreprise'}
                    </p>
                  </button>
                  <div className="text-right shrink-0">
                    <p className="font-mono tabular-nums text-slate-800">
                      {formatDateCasablanca(dl.dueDate)}
                    </p>
                    <StatusText status={dl.status} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Analytical Distributions (4 charts cleanly arranged 2x2) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <BarDistributionChart
          title="Charge fiscale mensuelle (6 mois)"
          emptyMessage="Aucune échéance planifiée sur la période."
          rows={data.monthlyDeadlinesTrend.map((pt) => ({
            label: pt.label,
            count: pt.total,
            sublabel: `${pt.completed} soldées · ${pt.overdue} retard`,
          }))}
          accentClass="bg-navy-900"
        />
        <BarDistributionChart
          title="Échéances fiscales par catégorie"
          emptyMessage="Aucune échéance fiscale enregistrée pour le moment."
          rows={data.deadlinesByCategory.map((item) => ({
            label: item.category,
            count: item.count,
          }))}
          accentClass="bg-gold-500"
        />
        <BarDistributionChart
          title="Entreprises par régime fiscal"
          emptyMessage="Aucune entreprise enregistrée pour le moment."
          rows={data.clientsByRegime.map((item) => ({
            label: item.regime,
            count: item.count,
          }))}
          accentClass="bg-navy-800"
        />
        <BarDistributionChart
          title="Devis par statut"
          emptyMessage="Aucun devis généré pour le moment."
          rows={data.quotationsByStatus.map((item) => ({
            label: item.status,
            count: item.count,
            sublabel: formatMad(item.totalTtc),
          }))}
          accentClass="bg-navy-700"
        />
      </div>

      {/* Recent Administrative Activities */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Activités administratives récentes
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Traçabilité des connexions et opérations sensibles
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenAuditLogs}
            className="text-xs font-medium text-navy-900 hover:text-gold-600 transition-colors whitespace-nowrap"
          >
            Voir tout le journal
          </button>
        </div>

        {data.recentActivities.length === 0 ? (
          <div className="p-4 sm:p-6 text-xs text-slate-500">
            Aucune activité enregistrée pour le moment.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {data.recentActivities.map((log) => (
                <div key={log.id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-700">
                      {log.actor_role === 'ADMIN'
                        ? 'Administrateur'
                        : log.actor_role === 'CLIENT'
                        ? 'Entreprise'
                        : 'Système'}
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {formatDateTimeCasablanca(log.created_at)}
                    </span>
                  </div>
                  <p className="font-semibold text-slate-900">
                    {formatAuditAction(log.action)}
                  </p>
                  <p className="text-slate-600 truncate">{log.actor_label}</p>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Date (Casablanca)</th>
                    <th className="py-3 px-4">Rôle</th>
                    <th className="py-3 px-4">Acteur</th>
                    <th className="py-3 px-6">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {data.recentActivities.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-6 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTimeCasablanca(log.created_at)}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-700 whitespace-nowrap">
                        {log.actor_role === 'ADMIN'
                          ? 'Administrateur'
                          : log.actor_role === 'CLIENT'
                          ? 'Entreprise'
                          : 'Système'}
                      </td>
                      <td className="py-3 px-4 text-slate-700 max-w-xs truncate">
                        {log.actor_label}
                      </td>
                      <td className="py-3 px-6 text-slate-900">
                        {formatAuditAction(log.action)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
