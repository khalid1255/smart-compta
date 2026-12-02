import { useCallback, useEffect, useState } from 'react';
import { Check, CheckCheck, ExternalLink } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { formatDateTimeCasablanca } from '../../utils/format';
import type { AdminNotification } from './types';

export function NotificationsTab({
  onOpenDeadline,
  onUnreadCountChange,
  onNotify,
}: {
  onOpenDeadline: (deadlineId: number) => void;
  onUnreadCountChange?: (count: number) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [items, setItems] = useState<AdminNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [severityFilter, setSeverityFilter] = useState('ALL');

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (unreadOnly) qs.set('unreadOnly', 'true');
      if (severityFilter !== 'ALL') qs.set('severity', severityFilter);

      const res = await apiRequest<{
        items: AdminNotification[];
        unreadCount: number;
      }>(`/api/admin/notifications?${qs.toString()}`);
      setItems(res.items);
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les notifications.'
      );
    } finally {
      setLoading(false);
    }
  }, [unreadOnly, severityFilter, onUnreadCountChange, onNotify]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleMarkRead = async (id: number) => {
    try {
      const res = await apiRequest<{ unreadCount: number }>(
        `/api/admin/notifications/${id}/read`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isRead: true }),
        }
      );
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
      void loadNotifications();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de marquer comme lue.'
      );
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/api/admin/notifications/read-all', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setUnreadCount(0);
      onUnreadCountChange?.(0);
      onNotify('success', 'Toutes les notifications ont été marquées lues.');
      void loadNotifications();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de tout marquer comme lu.'
      );
    }
  };

  function severityLabel(sev: AdminNotification['severity']) {
    if (sev === 'URGENT') {
      return <span className="font-semibold text-red-700">Urgent</span>;
    }
    if (sev === 'WARNING') {
      return <span className="font-semibold text-amber-700">Attention</span>;
    }
    return <span className="font-medium text-slate-600">Information</span>;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Centre de notifications fiscales ({unreadCount} non lue
            {unreadCount > 1 ? 's' : ''})
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Alertes internes générées automatiquement avant les échéances et en
            cas de retard.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            aria-label="Filtrer par niveau d'urgence"
            className="w-full sm:w-auto px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous niveaux</option>
            <option value="URGENT">Urgent</option>
            <option value="WARNING">Attention</option>
            <option value="INFO">Information</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => setUnreadOnly(e.target.checked)}
            />
            <span>Non lues uniquement</span>
          </label>

          {unreadCount > 0 && (
            <button
              type="button"
              onClick={handleMarkAllRead}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
            >
              <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tout marquer lu</span>
            </button>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des notifications...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucune notification correspondante pour le moment.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((n) => (
              <div
                key={n.id}
                className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs ${
                  n.isRead ? 'bg-white' : 'bg-amber-50/30'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {severityLabel(n.severity)}
                    <span className="text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-semibold text-slate-900">
                      {n.title}
                    </span>
                    {!n.isRead && (
                      <span className="font-semibold text-gold-600">
                        (Non lue)
                      </span>
                    )}
                  </div>
                  <p className="text-slate-700">{n.message}</p>
                  <p className="text-slate-500 font-mono tabular-nums">
                    {formatDateTimeCasablanca(n.createdAt)}
                    {n.companyName ? ` · ${n.companyName}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {n.deadlineId && (
                    <button
                      type="button"
                      onClick={() => onOpenDeadline(n.deadlineId!)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-navy-900 hover:bg-slate-50 font-medium"
                    >
                      <span>Ouvrir l'échéance</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => handleMarkRead(n.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded border border-emerald-200 text-emerald-800 bg-emerald-50 hover:bg-emerald-100"
                    >
                      <Check className="h-3 w-3" aria-hidden="true" />
                      <span>Marquer lue</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
