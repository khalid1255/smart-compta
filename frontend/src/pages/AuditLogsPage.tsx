import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { formatAuditAction, formatDateTimeCasablanca } from '../utils/format';

interface AuditLogRecord {
  id: number;
  actor_role: string;
  actor_id: number | null;
  actor_label: string;
  action: string;
  target_type: string | null;
  target_id: number | null;
  details_json: string | null;
  ip_address: string | null;
  created_at: string;
}

export function AuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'ADMIN' | 'CLIENT' | 'SYSTEM'>('ALL');
  const [search, setSearch] = useState('');

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ logs: AuditLogRecord[] }>(
        '/api/admin/audit-logs?limit=100'
      );
      setLogs(res.logs);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Impossible de charger le journal d'audit."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (roleFilter !== 'ALL' && entry.actor_role !== roleFilter) {
        return false;
      }
      if (!q) return true;
      const actionLabel = formatAuditAction(entry.action).toLowerCase();
      return (
        entry.actor_label.toLowerCase().includes(q) ||
        entry.action.toLowerCase().includes(q) ||
        actionLabel.includes(q) ||
        (entry.ip_address || '').toLowerCase().includes(q)
      );
    });
  }, [logs, roleFilter, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Journal d'audit et sécurité
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Historique immuable des connexions, tentatives échouées et actions
            administratives
          </p>
        </div>
        <button
          type="button"
          onClick={loadLogs}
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

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md overflow-x-auto no-scrollbar max-w-full self-start">
          {(
            [
              { id: 'ALL', label: 'Tous' },
              { id: 'ADMIN', label: 'Cabinet' },
              { id: 'CLIENT', label: 'Entreprises' },
              { id: 'SYSTEM', label: 'Système' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setRoleFilter(tab.id)}
              className={`px-3 py-1.5 min-h-[38px] sm:min-h-0 shrink-0 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                roleFilter === tab.id
                  ? 'bg-white text-navy-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher acteur, action, IP..."
            aria-label="Rechercher dans le journal d'audit"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800"
        >
          {error}
        </div>
      )}

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Aucun événement d'audit ne correspond aux critères sélectionnés.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {filteredLogs.map((log) => (
                <div key={log.id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">
                      {log.actor_role}
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {formatDateTimeCasablanca(log.created_at)}
                    </span>
                  </div>
                  <p className="font-semibold text-slate-900">
                    {formatAuditAction(log.action)}
                  </p>
                  <div className="flex items-center justify-between gap-2 text-slate-600">
                    <span className="truncate">{log.actor_label}</span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                      {log.ip_address || '—'}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Horodatage (Casablanca)</th>
                    <th className="py-3 px-4">Rôle</th>
                    <th className="py-3 px-4">Acteur</th>
                    <th className="py-3 px-4">Événement</th>
                    <th className="py-3 px-5 text-right">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTimeCasablanca(log.created_at)}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-700 whitespace-nowrap">
                        {log.actor_role}
                      </td>
                      <td className="py-3 px-4 text-slate-800">
                        {log.actor_label}
                      </td>
                      <td className="py-3 px-4 text-slate-900">
                        {formatAuditAction(log.action)}
                      </td>
                      <td className="py-3 px-5 font-mono tabular-nums text-slate-500 text-right whitespace-nowrap">
                        {log.ip_address || '—'}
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
