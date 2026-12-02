import { useCallback, useEffect, useState } from 'react';
import { Search, ArrowRight } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { formatDateCasablanca } from '../../utils/format';
import {
  PRIMARY_TAX_CATEGORIES,
  type CompanyTrackingItem,
} from './types';

export function CompanyComplianceTab({
  onSelectCompany,
  onNotify,
}: {
  onSelectCompany: (companyId: number) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [items, setItems] = useState<CompanyTrackingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('ALL');
  const [pendingOnly, setPendingOnly] = useState(false);

  const loadTracking = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (category !== 'ALL') qs.set('category', category);
      if (pendingOnly) qs.set('pendingOnly', 'true');

      const res = await apiRequest<{ items: CompanyTrackingItem[] }>(
        `/api/admin/deadlines/companies-tracking?${qs.toString()}`
      );
      setItems(res.items);
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger le suivi par entreprise.'
      );
    } finally {
      setLoading(false);
    }
  }, [search, category, pendingOnly, onNotify]);

  useEffect(() => {
    void loadTracking();
  }, [loadTracking]);

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">
          Suivi fiscal par entreprise cliente
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Taux de conformité, obligations en attente et prochaine date limite
          pour chaque société.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
        <div className="relative">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrer par raison sociale ou IF..."
            aria-label="Filtrer les entreprises"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
          />
        </div>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Filtrer par catégorie fiscale"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes catégories fiscales</option>
          {PRIMARY_TAX_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={pendingOnly}
            onChange={(e) => setPendingOnly(e.target.checked)}
          />
          <span>Obligations en attente uniquement</span>
        </label>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Calcul du suivi fiscal par entreprise...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucune entreprise ne correspond aux filtres sélectionnés.
          </div>
        ) : (
          <>
            {/* Mobile cards (< md) */}
            <div className="md:hidden divide-y divide-slate-200">
              {items.map((row) => (
                <div key={row.companyId} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-words">
                        {row.companyName}
                      </p>
                      <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                        IF {row.ifNumber} · {row.legalForm}
                      </p>
                    </div>
                    <span className="font-mono tabular-nums font-semibold text-navy-900 shrink-0">
                      {row.complianceRate}%
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                    <div>
                      <span className="text-slate-500 block">Total / Attente</span>
                      <span className="font-mono tabular-nums text-slate-800">
                        {row.totalCount} total ·{' '}
                        <span className="text-amber-700 font-medium">
                          {row.pendingCount} att.
                        </span>
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Soldées / Retard</span>
                      <span className="font-mono tabular-nums">
                        <span className="text-emerald-700">
                          {row.declaredCount + row.paidCount} sold.
                        </span>{' '}
                        ·{' '}
                        <span
                          className={
                            row.overdueCount > 0
                              ? 'text-red-700 font-semibold'
                              : 'text-slate-500'
                          }
                        >
                          {row.overdueCount} ret.
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-mono tabular-nums text-slate-600">
                      Prochaine :{' '}
                      {row.nextDueDate
                        ? formatDateCasablanca(row.nextDueDate)
                        : '—'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectCompany(row.companyId)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded border border-slate-200 text-navy-900 hover:bg-slate-50 font-medium"
                    >
                      <span>Voir échéances</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Entreprise</th>
                    <th className="py-3 px-4 text-right">Total</th>
                    <th className="py-3 px-4 text-right">En attente</th>
                    <th className="py-3 px-4 text-right">Déclarées / Payées</th>
                    <th className="py-3 px-4 text-right">En retard</th>
                    <th className="py-3 px-4 text-right">Conformité</th>
                    <th className="py-3 px-4">Prochaine échéance</th>
                    <th className="py-3 px-5 text-right">Calendrier</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {items.map((row) => (
                    <tr key={row.companyId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {row.companyName}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                          IF {row.ifNumber} · {row.legalForm}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                        {row.totalCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-medium text-amber-700">
                        {row.pendingCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {row.declaredCount + row.paidCount}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right font-mono tabular-nums font-semibold ${
                          row.overdueCount > 0 ? 'text-red-700' : 'text-slate-500'
                        }`}
                      >
                        {row.overdueCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-navy-900">
                        {row.complianceRate}%
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.nextDueDate
                          ? formatDateCasablanca(row.nextDueDate)
                          : '—'}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectCompany(row.companyId)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-200 text-navy-900 hover:bg-slate-50 font-medium"
                        >
                          <span>Voir échéances</span>
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
