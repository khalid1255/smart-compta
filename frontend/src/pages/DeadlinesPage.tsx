import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Repeat,
  Building2,
  BellRing,
  Bell,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import { TaxCalendarTab } from '../components/tax-calendar/TaxCalendarTab';
import { TaxTemplatesTab } from '../components/tax-calendar/TaxTemplatesTab';
import { CompanyComplianceTab } from '../components/tax-calendar/CompanyComplianceTab';
import { RemindersAutomationTab } from '../components/tax-calendar/RemindersAutomationTab';
import { NotificationsTab } from '../components/tax-calendar/NotificationsTab';
import type { CompanyOption } from '../components/tax-calendar/types';

export type DeadlinesSubTab =
  | 'calendar'
  | 'templates'
  | 'tracking'
  | 'reminders'
  | 'notifications';

export function DeadlinesPage({
  initialTab = 'calendar',
  focusDeadlineId,
  onClearFocus,
  onUnreadCountChange,
}: {
  initialTab?: DeadlinesSubTab;
  focusDeadlineId?: number | null;
  onClearFocus?: () => void;
  onUnreadCountChange?: (count: number) => void;
}) {
  const [activeTab, setActiveTab] = useState<DeadlinesSubTab>(initialTab);
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('ALL');
  const [internalFocusId, setInternalFocusId] = useState<number | null>(
    focusDeadlineId ?? null
  );
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (focusDeadlineId) {
      setInternalFocusId(focusDeadlineId);
      setActiveTab('calendar');
    }
  }, [focusDeadlineId]);

  const notify = useCallback((type: 'success' | 'error', message: string) => {
    setNotice({ type, message });
  }, []);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const res = await apiRequest<{ unreadCount: number }>(
        '/api/admin/notifications?unreadOnly=true&limit=1'
      );
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch {
      // Ignore
    }
  }, [onUnreadCountChange]);

  useEffect(() => {
    apiRequest<{ items: CompanyOption[] }>(
      '/api/admin/clients?page=1&pageSize=100&status=ALL'
    )
      .then((res) => setCompanies(res.items))
      .catch(() => {});
    void refreshUnreadCount();
  }, [refreshUnreadCount]);

  const tabs: Array<{
    id: DeadlinesSubTab;
    label: string;
    icon: typeof CalendarClock;
    count?: number;
  }> = [
    {
      id: 'calendar',
      label: 'Calendrier & Échéances',
      icon: CalendarClock,
    },
    {
      id: 'templates',
      label: 'Modèles & Récurrences',
      icon: Repeat,
    },
    {
      id: 'tracking',
      label: 'Suivi par entreprise',
      icon: Building2,
    },
    {
      id: 'reminders',
      label: 'Rappels & Automatisation',
      icon: BellRing,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: Bell,
      count: unreadCount > 0 ? unreadCount : undefined,
    },
  ];

  return (
    <div className="space-y-6">
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`p-4 rounded-lg border text-xs flex items-center justify-between gap-4 ${
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="font-medium underline shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Header */}
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          Calendrier fiscal marocain & rappels automatiques
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          TVA, IS, IR, RAS, CNSS et obligations juridiques · Fuseau horaire
          Africa/Casablanca · Détection automatique des retards sans altérer
          les obligations déclarées ou payées
        </p>
      </div>

      {/* Sub-navigation */}
      <div className="border-b border-slate-200 flex items-center gap-1 sm:gap-2 overflow-x-auto no-scrollbar sm:flex-wrap">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3 sm:px-4 py-2.5 min-h-[42px] sm:min-h-0 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'border-navy-900 text-navy-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="font-mono tabular-nums font-semibold text-gold-600">
                  ({tab.count})
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'calendar' && (
        <TaxCalendarTab
          companies={companies}
          initialCompanyFilter={selectedCompanyId}
          focusDeadlineId={internalFocusId}
          onClearFocus={() => {
            setInternalFocusId(null);
            onClearFocus?.();
          }}
          onNotify={notify}
          onDataChanged={refreshUnreadCount}
        />
      )}

      {activeTab === 'templates' && (
        <TaxTemplatesTab
          companies={companies}
          onNotify={notify}
          onGenerated={() => {
            void refreshUnreadCount();
          }}
        />
      )}

      {activeTab === 'tracking' && (
        <CompanyComplianceTab
          onNotify={notify}
          onSelectCompany={(cid) => {
            setSelectedCompanyId(String(cid));
            setActiveTab('calendar');
          }}
        />
      )}

      {activeTab === 'reminders' && (
        <RemindersAutomationTab
          onNotify={notify}
          onAutomationRan={refreshUnreadCount}
        />
      )}

      {activeTab === 'notifications' && (
        <NotificationsTab
          onNotify={notify}
          onUnreadCountChange={(c) => {
            setUnreadCount(c);
            onUnreadCountChange?.(c);
          }}
          onOpenDeadline={(dlId) => {
            setInternalFocusId(dlId);
            setActiveTab('calendar');
          }}
        />
      )}
    </div>
  );
}
