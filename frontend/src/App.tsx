import { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { apiRequest } from './services/api';
import { Layout, type NavItem } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { ClientsPage } from './pages/ClientsPage';
import { DocumentsPage } from './pages/DocumentsPage';
import { DeadlinesPage, type DeadlinesSubTab } from './pages/DeadlinesPage';
import { CataloguePage } from './pages/CataloguePage';
import { QuotationsPage } from './pages/QuotationsPage';
import { FinancePage, type FinanceTabId } from './pages/FinancePage';
import { AssistantPage } from './pages/AssistantPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { AdminSettingsPage } from './pages/AdminSettingsPage';
import {
  ClientPortalPage,
  type ClientTabId,
} from './pages/ClientPortalPage';

const ADMIN_NAV: NavItem[] = [
  { id: 'dashboard', label: 'Tableau de bord', icon: 'dashboard' },
  { id: 'clients', label: 'Clients & Entreprises', icon: 'clients' },
  { id: 'documents', label: 'Gestion des documents', icon: 'documents' },
  { id: 'deadlines', label: 'Calendrier fiscal', icon: 'deadlines' },
  { id: 'catalog', label: 'Catalogue & Tarifs', icon: 'catalog' },
  { id: 'quotations', label: 'Devis', icon: 'quotations' },
  { id: 'finance', label: 'Gestion financière', icon: 'finance' },
  { id: 'assistant', label: 'Assistant IA', icon: 'assistant' },
  { id: 'audit', label: "Journal d'audit", icon: 'audit' },
  { id: 'settings', label: 'Paramètres & Sauvegardes', icon: 'settings' },
];

const BASE_CLIENT_NAV: NavItem[] = [
  { id: 'overview', label: 'Espace Entreprise', icon: 'company' },
  { id: 'documents', label: 'Mes documents', icon: 'documents' },
  { id: 'deadlines', label: 'Mes échéances fiscales', icon: 'deadlines' },
  { id: 'quotations', label: 'Mes devis', icon: 'quotations' },
  { id: 'invoices', label: 'Mes factures', icon: 'invoices' },
  { id: 'notifications', label: 'Notifications', icon: 'notifications' },
];

type AdminPageId =
  | 'dashboard'
  | 'clients'
  | 'documents'
  | 'deadlines'
  | 'catalog'
  | 'quotations'
  | 'finance'
  | 'assistant'
  | 'audit'
  | 'settings';

function AppShell() {
  const { session, loading, logout } = useAuth();
  const [adminPage, setAdminPage] = useState<AdminPageId>('dashboard');
  const [deadlinesSubTab, setDeadlinesSubTab] =
    useState<DeadlinesSubTab>('calendar');
  const [financeSubTab, setFinanceSubTab] =
    useState<FinanceTabId>('dashboard');
  const [focusDeadlineId, setFocusDeadlineId] = useState<number | null>(null);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);

  const [clientTab, setClientTab] = useState<ClientTabId>('overview');
  const [clientAiEnabled, setClientAiEnabled] = useState(false);
  const [clientUnreadCount, setClientUnreadCount] = useState(0);

  const refreshUnreadNotifications = useCallback(() => {
    if (session?.role !== 'ADMIN') return;
    apiRequest<{ unreadCount: number }>(
      '/api/admin/notifications?unreadOnly=true&limit=1'
    )
      .then((res) => setUnreadNotificationsCount(res.unreadCount))
      .catch(() => {});
  }, [session?.role]);

  const refreshClientUnreadNotifications = useCallback(() => {
    if (session?.role !== 'CLIENT') return;
    apiRequest<{ unreadCount: number }>(
      '/api/client/notifications?unreadOnly=true&limit=1'
    )
      .then((res) => setClientUnreadCount(res.unreadCount))
      .catch(() => {});
  }, [session?.role]);

  useEffect(() => {
    let active = true;
    if (session?.role === 'CLIENT') {
      apiRequest<{ enabledForUser: boolean }>('/api/ai/status')
        .then((res) => {
          if (active) {
            setClientAiEnabled(Boolean(res.enabledForUser));
          }
        })
        .catch(() => {
          if (active) setClientAiEnabled(false);
        });
      refreshClientUnreadNotifications();
    } else if (session?.role === 'ADMIN') {
      setClientAiEnabled(false);
      setClientUnreadCount(0);
      refreshUnreadNotifications();
    } else {
      setClientAiEnabled(false);
      setUnreadNotificationsCount(0);
      setClientUnreadCount(0);
    }
    return () => {
      active = false;
    };
  }, [session, refreshUnreadNotifications, refreshClientUnreadNotifications]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center space-y-2">
          <div className="h-9 w-9 mx-auto rounded-md bg-navy-900 text-gold-400 font-semibold flex items-center justify-center text-sm">
            SC
          </div>
          <p className="text-xs text-slate-500">
            Chargement de SMART COMPTA...
          </p>
        </div>
      </div>
    );
  }

  if (!session) {
    return <LoginPage />;
  }

  if (session.role === 'ADMIN') {
    const titles: Record<AdminPageId, { title: string; breadcrumb: string }> = {
      dashboard: {
        title: 'Tableau de bord',
        breadcrumb: 'SMART COMPTA / Administration / Vue générale',
      },
      clients: {
        title: 'Clients & Entreprises',
        breadcrumb: 'SMART COMPTA / Administration / Clients',
      },
      documents: {
        title: 'Gestion des documents',
        breadcrumb: 'SMART COMPTA / Administration / Documents',
      },
      deadlines: {
        title: 'Calendrier fiscal & rappels',
        breadcrumb: 'SMART COMPTA / Administration / Fiscalité',
      },
      catalog: {
        title: 'Catalogue des prestations',
        breadcrumb: 'SMART COMPTA / Administration / Catalogue & Catégories',
      },
      quotations: {
        title: 'Devis & Propositions',
        breadcrumb: 'SMART COMPTA / Administration / Devis',
      },
      finance: {
        title: 'Gestion financière du cabinet',
        breadcrumb: 'SMART COMPTA / Administration / Finance & Facturation',
      },
      assistant: {
        title: 'Assistant Comptable IA',
        breadcrumb: 'SMART COMPTA / Administration / Assistant IA',
      },
      audit: {
        title: "Journal d'audit et sécurité",
        breadcrumb: 'SMART COMPTA / Administration / Sécurité',
      },
      settings: {
        title: 'Paramètres, Exports & Sauvegardes',
        breadcrumb: 'SMART COMPTA / Administration / Paramètres',
      },
    };

    const meta = titles[adminPage];

    const openDeadlines = (
      subTab: DeadlinesSubTab = 'calendar',
      deadlineId?: number
    ) => {
      setDeadlinesSubTab(subTab);
      setFocusDeadlineId(deadlineId ?? null);
      setAdminPage('deadlines');
    };

    const openFinance = (subTab: FinanceTabId = 'dashboard') => {
      setFinanceSubTab(subTab);
      setAdminPage('finance');
    };

    return (
      <Layout
        session={session}
        activePage={adminPage}
        pageTitle={meta.title}
        breadcrumb={meta.breadcrumb}
        navItems={ADMIN_NAV}
        onNavigate={(id) => {
          if (id === 'deadlines') {
            setDeadlinesSubTab('calendar');
            setFocusDeadlineId(null);
          } else if (id === 'finance') {
            setFinanceSubTab('dashboard');
          }
          setAdminPage(id as AdminPageId);
          refreshUnreadNotifications();
        }}
        onLogout={logout}
        unreadNotificationsCount={unreadNotificationsCount}
        onOpenNotifications={() => openDeadlines('notifications')}
      >
        {adminPage === 'clients' ? (
          <ClientsPage />
        ) : adminPage === 'documents' ? (
          <DocumentsPage />
        ) : adminPage === 'deadlines' ? (
          <DeadlinesPage
            initialTab={deadlinesSubTab}
            focusDeadlineId={focusDeadlineId}
            onClearFocus={() => setFocusDeadlineId(null)}
            onUnreadCountChange={setUnreadNotificationsCount}
          />
        ) : adminPage === 'catalog' ? (
          <CataloguePage />
        ) : adminPage === 'quotations' ? (
          <QuotationsPage
            onOpenInvoiceInFinance={() => openFinance('invoices')}
          />
        ) : adminPage === 'finance' ? (
          <FinancePage initialTab={financeSubTab} />
        ) : adminPage === 'assistant' ? (
          <AssistantPage />
        ) : adminPage === 'audit' ? (
          <AuditLogsPage />
        ) : adminPage === 'settings' ? (
          <AdminSettingsPage />
        ) : (
          <AdminDashboardPage
            onOpenAuditLogs={() => setAdminPage('audit')}
            onOpenDeadlines={openDeadlines}
            onOpenFinance={openFinance}
          />
        )}
      </Layout>
    );
  }

  const clientNav: NavItem[] = clientAiEnabled
    ? [
        ...BASE_CLIENT_NAV,
        { id: 'assistant', label: 'Assistant IA', icon: 'assistant' },
      ]
    : BASE_CLIENT_NAV;

  const clientTitles: Record<ClientTabId, { title: string; breadcrumb: string }> =
    {
      overview: {
        title: 'Espace Entreprise',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Synthèse`,
      },
      documents: {
        title: 'Mes documents',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Documents`,
      },
      deadlines: {
        title: 'Mes échéances fiscales',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Échéances`,
      },
      quotations: {
        title: 'Mes devis',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Devis`,
      },
      invoices: {
        title: 'Mes factures & paiements',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Facturation`,
      },
      notifications: {
        title: 'Mes notifications',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Notifications`,
      },
      assistant: {
        title: 'Assistant Comptable IA',
        breadcrumb: `SMART COMPTA / ${session.user.companyName} / Assistant IA`,
      },
    };

  const clientMeta = clientTitles[clientTab];

  return (
    <Layout
      session={session}
      activePage={clientTab}
      pageTitle={clientMeta.title}
      breadcrumb={clientMeta.breadcrumb}
      navItems={clientNav}
      onNavigate={(id) => {
        setClientTab(id as ClientTabId);
        refreshClientUnreadNotifications();
      }}
      onLogout={logout}
      unreadNotificationsCount={clientUnreadCount}
      onOpenNotifications={() => setClientTab('notifications')}
    >
      <ClientPortalPage
        activeTab={clientTab}
        onNavigateTab={setClientTab}
        onUnreadCountChange={setClientUnreadCount}
      />
    </Layout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
