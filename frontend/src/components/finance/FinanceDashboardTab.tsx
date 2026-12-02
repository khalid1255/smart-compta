import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { StatCard } from '../StatCard';
import type { FinancialDashboardDto } from '../../types/finance';
import { formatMad } from '../../utils/format';

const PRESETS: Array<{ id: string; label: string }> = [
  { id: 'TODAY', label: "Aujourd'hui" },
  { id: 'WEEK', label: 'Semaine' },
  { id: 'MONTH', label: 'Mois en cours' },
  { id: 'QUARTER', label: 'Trimestre' },
  { id: 'YEAR', label: 'Année' },
  { id: 'ALL', label: 'Tout' },
  { id: 'CUSTOM', label: 'Personnalisé' },
];

export function FinanceDashboardTab({
  onOpenInvoices,
  onOpenReminders,
}: {
  onOpenInvoices: () => void;
  onOpenReminders: () => void;
}) {
  const [preset, setPreset] = useState('MONTH');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [data, setData] = useState<FinancialDashboardDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ preset });
      if (preset === 'CUSTOM') {
        if (dateFrom) qs.set('dateFrom', dateFrom);
        if (dateTo) qs.set('dateTo', dateTo);
      }
      const res = await apiRequest<FinancialDashboardDto>(
        `/api/admin/finance/dashboard?${qs.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les indicateurs financiers.'
      );
    } finally {
      setLoading(false);
    }
  }, [preset, dateFrom, dateTo]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const kpis = data?.kpis;
  const charts = data?.charts;
  const maxMonthlyVal = Math.max(
    1,
    ...(charts?.monthlySeries.flatMap((m) => [
      m.collectedRevenue,
      m.expensesTotal,
      m.invoicedTotal,
    ]) || [1])
  );
  const maxClientPay = Math.max(
    1,
    ...(charts?.paymentsByClient.map((c) => c.amount) || [1])
  );

  return (
    <div className="space-y-6">
      {/* Period Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap pb-0.5 sm:pb-0">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                preset === p.id
                  ? 'bg-navy-900 text-white'
                  : 'bg-slate-50 text-slate-700 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {preset === 'CUSTOM' && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="Date de début"
                className="w-full sm:w-auto px-2.5 py-1.5 min-h-[38px] sm:min-h-0 text-xs border border-slate-200 rounded-md"
              />
              <span className="text-xs text-slate-400 hidden sm:inline">au</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="Date de fin"
                className="w-full sm:w-auto px-2.5 py-1.5 min-h-[38px] sm:min-h-0 text-xs border border-slate-200 rounded-md"
              />
            </div>
          )}
          <button
            type="button"
            onClick={onOpenInvoices}
            className="px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium text-navy-900 bg-slate-50 border border-slate-200 hover:bg-slate-100"
          >
            Facturation
          </button>
          <button
            type="button"
            onClick={onOpenReminders}
            className="px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium text-navy-900 bg-slate-50 border border-slate-200 hover:bg-slate-100"
          >
            Voir relances
          </button>
          <button
            type="button"
            onClick={loadDashboard}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Actualiser</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Chiffre d'affaires encaissé"
          value={kpis ? formatMad(kpis.collectedRevenue) : '—'}
          detail="Paiements réellement reçus sur la période"
        />
        <StatCard
          label="Total des factures émises"
          value={kpis ? formatMad(kpis.invoicedTotal) : '—'}
          detail="Facturation TTC hors brouillons et annulées"
        />
        <StatCard
          label="Total des créances clients"
          value={kpis ? formatMad(kpis.clientReceivables) : '—'}
          detail={`${kpis?.unpaidInvoicesCount ?? 0} impayée(s) · ${kpis?.partiallyPaidInvoicesCount ?? 0} partielle(s)`}
          tone={(kpis?.clientReceivables ?? 0) > 0 ? 'gold' : 'neutral'}
        />
        <StatCard
          label="Total des dépenses cabinet"
          value={kpis ? formatMad(kpis.totalExpenses) : '—'}
          detail={
            kpis
              ? `Payées : ${formatMad(kpis.paidExpenses)} · Non payées : ${formatMad(kpis.unpaidExpenses)}`
              : 'Dépenses du cabinet sur la période'
          }
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Total paiements reçus"
          value={kpis ? formatMad(kpis.paymentsReceivedTotal) : '—'}
          detail="Encaissements validés sur la période"
        />
        <StatCard
          label="Résultat financier simplifié"
          value={kpis ? formatMad(kpis.simplifiedResult) : '—'}
          detail="Encaissements moins dépenses de la période"
          tone={(kpis?.simplifiedResult ?? 0) < 0 ? 'danger' : 'neutral'}
        />
        <StatCard
          label="Clients / factures en retard"
          value={
            kpis
              ? `${kpis.overdueClientsCount} client(s) · ${kpis.overdueInvoicesCount} fact.`
              : '—'
          }
          detail="Factures ayant dépassé leur échéance"
          tone={(kpis?.overdueInvoicesCount ?? 0) > 0 ? 'danger' : 'neutral'}
        />
        <StatCard
          label="Solde théorique de trésorerie"
          value={kpis ? formatMad(kpis.theoreticalCashBalance) : '—'}
          detail="Solde initial + entrées − sorties"
        />
      </div>

      {/* Charts: 1) Encaissements mensuels, 2) Dépenses mensuelles, 3) Comparaison Recettes/Dépenses */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Encaissements mensuels
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Paiements clients encaissés par mois (MAD)
            </p>
          </div>
          {!charts || charts.monthlySeries.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Aucun encaissement sur la période sélectionnée.
            </p>
          ) : (
            <div className="space-y-2.5">
              {charts.monthlySeries.map((m) => (
                <div key={m.month} className="space-y-1">
                  <div className="flex justify-between gap-2 text-xs">
                    <span className="text-slate-700 font-medium min-w-0 truncate">{m.label}</span>
                    <span className="font-mono tabular-nums text-navy-900 font-semibold shrink-0">
                      {formatMad(m.collectedRevenue)}
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded overflow-hidden">
                    <div
                      className="h-full bg-navy-900 rounded"
                      style={{
                        width: `${Math.min(100, (m.collectedRevenue / maxMonthlyVal) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Dépenses mensuelles
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Charges du cabinet enregistrées par mois (MAD)
            </p>
          </div>
          {!charts || charts.monthlySeries.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Aucune dépense sur la période sélectionnée.
            </p>
          ) : (
            <div className="space-y-2.5">
              {charts.monthlySeries.map((m) => (
                <div key={m.month} className="space-y-1">
                  <div className="flex justify-between gap-2 text-xs">
                    <span className="text-slate-700 font-medium min-w-0 truncate">{m.label}</span>
                    <span className="font-mono tabular-nums text-slate-900 font-semibold shrink-0">
                      {formatMad(m.expensesTotal)}
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded overflow-hidden">
                    <div
                      className="h-full bg-gold-500 rounded"
                      style={{
                        width: `${Math.min(100, (m.expensesTotal / maxMonthlyVal) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Comparaison recettes / dépenses
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Encaissements (marine) vs Dépenses (doré)
            </p>
          </div>
          {!charts || charts.monthlySeries.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Aucune donnée mensuelle disponible.
            </p>
          ) : (
            <div className="space-y-3">
              {charts.monthlySeries.map((m) => (
                <div key={m.month} className="space-y-1">
                  <div className="flex justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700 min-w-0 truncate">{m.label}</span>
                    <span className="font-mono tabular-nums text-slate-600 shrink-0">
                      Net : {formatMad(m.collectedRevenue - m.expensesTotal)}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="h-1.5 bg-slate-100 rounded overflow-hidden">
                      <div
                        className="h-full bg-navy-900"
                        style={{
                          width: `${Math.min(100, (m.collectedRevenue / maxMonthlyVal) * 100)}%`,
                        }}
                      />
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded overflow-hidden">
                      <div
                        className="h-full bg-gold-500"
                        style={{
                          width: `${Math.min(100, (m.expensesTotal / maxMonthlyVal) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Charts 4 & 5: Dépenses par catégorie & Paiements par client */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Dépenses par catégorie
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Répartition des charges du cabinet sur la période
            </p>
          </div>
          {!charts || charts.expensesByCategory.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Aucune dépense catégorisée sur cette période.
            </p>
          ) : (
            <div className="space-y-3">
              {charts.expensesByCategory.map((c) => (
                <div key={c.categoryName} className="space-y-1">
                  <div className="flex justify-between gap-2 text-xs">
                    <span className="text-slate-700 font-medium min-w-0 truncate">
                      {c.categoryName}
                    </span>
                    <span className="font-mono tabular-nums text-slate-900 shrink-0">
                      {formatMad(c.amount)} ({c.sharePercent}%)
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded overflow-hidden">
                    <div
                      className="h-full bg-navy-900 rounded"
                      style={{ width: `${Math.min(100, c.sharePercent)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Paiements par client
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Top clients par encaissements reçus sur la période
            </p>
          </div>
          {!charts || charts.paymentsByClient.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Aucun paiement client enregistré sur cette période.
            </p>
          ) : (
            <div className="space-y-3">
              {charts.paymentsByClient.map((c) => (
                <div key={c.companyId} className="space-y-1">
                  <div className="flex justify-between gap-2 text-xs">
                    <span className="text-slate-700 font-medium truncate min-w-0 flex-1">
                      {c.companyName}
                    </span>
                    <span className="font-mono tabular-nums text-navy-900 font-semibold shrink-0">
                      {formatMad(c.amount)}
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded overflow-hidden">
                    <div
                      className="h-full bg-gold-500 rounded"
                      style={{
                        width: `${Math.min(100, (c.amount / maxClientPay) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
