import { useCallback, useEffect, useState } from 'react';
import {
  LayoutGrid,
  FolderOpen,
  Inbox,
  FileWarning,
  Scale,
} from 'lucide-react';
import { apiRequest } from '../services/api';
import { GedDashboardTab } from '../components/ged/GedDashboardTab';
import { GedDocumentsTab } from '../components/ged/GedDocumentsTab';
import { GedSubmissionsTab } from '../components/ged/GedSubmissionsTab';
import { GedRequestsTab } from '../components/ged/GedRequestsTab';
import { GoogleDriveAdminPanel } from '../components/legal/GoogleDriveAdminPanel';
import type {
  CompanyOption,
  DocumentTrackingDashboardDto,
  GedCategoryDto,
} from '../types/ged';

export type AdminGedTabId =
  | 'dashboard'
  | 'documents'
  | 'submissions'
  | 'requests'
  | 'legal-drive';

interface DocumentsPageProps {
  initialTab?: AdminGedTabId;
  initialDriveOAuthMessage?: { type: 'success' | 'error'; message: string } | null;
}

export function DocumentsPage({
  initialTab = 'documents',
  initialDriveOAuthMessage = null,
}: DocumentsPageProps) {
  const [activeTab, setActiveTab] = useState<AdminGedTabId>(initialTab);
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [categories, setCategories] = useState<GedCategoryDto[]>([]);
  const [dashboard, setDashboard] =
    useState<DocumentTrackingDashboardDto | null>(null);
  const [loadingDash, setLoadingDash] = useState(true);

  const [focusedCompanyFilter, setFocusedCompanyFilter] = useState('ALL');
  const [submissionsStatusFilter, setSubmissionsStatusFilter] = useState('ALL');
  const [requestsStatusFilter, setRequestsStatusFilter] = useState('ALL');

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const loadReferenceData = useCallback(async () => {
    try {
      const [compRes, catRes] = await Promise.all([
        apiRequest<{ items: CompanyOption[] }>(
          '/api/admin/clients?page=1&pageSize=100&status=ALL'
        ),
        apiRequest<{ categories: GedCategoryDto[] }>(
          '/api/admin/ged/categories'
        ),
      ]);
      setCompanies(compRes.items || []);
      setCategories(catRes.categories || []);
    } catch {
      // Handled inside child tabs
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    setLoadingDash(true);
    try {
      const res = await apiRequest<DocumentTrackingDashboardDto>(
        '/api/admin/ged/dashboard'
      );
      setDashboard(res);
    } catch {
      // Handled gracefully
    } finally {
      setLoadingDash(false);
    }
  }, []);

  useEffect(() => {
    void loadReferenceData();
    void loadDashboard();
  }, [loadReferenceData, loadDashboard]);

  const pendingSubmissionsCount = dashboard?.kpis.pendingVerificationCount ?? 0;
  const openRequestsCount =
    (dashboard?.kpis.pendingRequestsCount ?? 0) +
    (dashboard?.kpis.overdueRequestsCount ?? 0);

  const tabs: Array<{
    id: AdminGedTabId;
    label: string;
    icon: typeof LayoutGrid;
    count?: number;
  }> = [
    { id: 'dashboard', label: 'Suivi & Synthèse', icon: LayoutGrid },
    { id: 'documents', label: 'Dossiers & Documents', icon: FolderOpen },
    {
      id: 'legal-drive',
      label: 'Dossier juridique (Drive)',
      icon: Scale,
    },
    {
      id: 'submissions',
      label: 'Transmissions clients',
      icon: Inbox,
      count: pendingSubmissionsCount,
    },
    {
      id: 'requests',
      label: 'Demandes de pièces',
      icon: FileWarning,
      count: openRequestsCount,
    },
  ];

  return (
    <div className="space-y-6">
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
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span className="font-mono tabular-nums text-gold-600 font-semibold">
                  ({tab.count})
                </span>
              )}
            </button>
          );
        })}
      </div>

      {activeTab === 'dashboard' && (
        <GedDashboardTab
          dashboard={dashboard}
          loading={loadingDash}
          onRefresh={loadDashboard}
          onOpenCompanyFolder={(companyId) => {
            setFocusedCompanyFilter(String(companyId));
            setActiveTab('documents');
          }}
          onOpenSubmissions={(st) => {
            setSubmissionsStatusFilter(st || 'ALL');
            setActiveTab('submissions');
          }}
          onOpenRequests={(st) => {
            setRequestsStatusFilter(st || 'ALL');
            setActiveTab('requests');
          }}
        />
      )}

      {activeTab === 'documents' && (
        <GedDocumentsTab
          companies={companies}
          categories={categories}
          initialCompanyFilter={focusedCompanyFilter}
          onCategoriesReload={loadReferenceData}
          onChanged={loadDashboard}
        />
      )}

      {activeTab === 'legal-drive' && (
        <GoogleDriveAdminPanel
          companies={companies}
          initialOAuthMessage={initialDriveOAuthMessage}
        />
      )}

      {activeTab === 'submissions' && (
        <GedSubmissionsTab
          companies={companies}
          categories={categories}
          initialStatusFilter={submissionsStatusFilter}
          onChanged={loadDashboard}
        />
      )}

      {activeTab === 'requests' && (
        <GedRequestsTab
          companies={companies}
          categories={categories}
          initialStatusFilter={requestsStatusFilter}
          onChanged={loadDashboard}
        />
      )}
    </div>
  );
}
