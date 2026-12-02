import { useState, type ReactNode } from 'react';
import {
  LayoutDashboard,
  ShieldCheck,
  Building2,
  Users,
  FileText,
  CalendarClock,
  Briefcase,
  FileSpreadsheet,
  Wallet,
  Receipt,
  Bell,
  LogOut,
  Menu,
  X,
  Scale,
} from 'lucide-react';
import type { SessionState } from '../context/AuthContext';

export interface NavItem {
  id: string;
  label: string;
  icon:
    | 'dashboard'
    | 'clients'
    | 'documents'
    | 'deadlines'
    | 'catalog'
    | 'quotations'
    | 'finance'
    | 'invoices'
    | 'audit'
    | 'company'
    | 'legal';
}

interface LayoutProps {
  session: Exclude<SessionState, null>;
  activePage: string;
  pageTitle: string;
  breadcrumb: string;
  navItems: NavItem[];
  onNavigate: (pageId: string) => void;
  onLogout: () => Promise<void>;
  unreadNotificationsCount?: number;
  onOpenNotifications?: () => void;
  children: ReactNode;
}

function NavIcon({ icon }: { icon: NavItem['icon'] }) {
  if (icon === 'clients') {
    return <Users className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'documents') {
    return <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'deadlines') {
    return <CalendarClock className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'catalog') {
    return <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'quotations') {
    return <FileSpreadsheet className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'finance') {
    return <Wallet className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'invoices') {
    return <Receipt className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'audit') {
    return <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'company') {
    return <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (icon === 'legal') {
    return <Scale className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  return <LayoutDashboard className="h-4 w-4 shrink-0" aria-hidden="true" />;
}

export function Layout({
  session,
  activePage,
  pageTitle,
  breadcrumb,
  navItems,
  onNavigate,
  onLogout,
  unreadNotificationsCount = 0,
  onOpenNotifications,
  children,
}: LayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const identityName =
    session.role === 'ADMIN'
      ? session.user.fullName
      : session.user.companyName;

  const identityMeta =
    session.role === 'ADMIN'
      ? `Cabinet · ${session.user.email}`
      : `IF ${session.user.ifNumber} · Espace client`;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex print:block print:min-h-0 print:bg-white">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-navy-900 text-slate-100 border-r border-navy-800 print:hidden">
        <div className="h-16 px-6 flex items-center border-b border-navy-800">
          <div className="flex items-center gap-3">
            <div
              className="h-8 w-8 rounded-md bg-navy-800 border border-gold-500/50 flex items-center justify-center text-gold-400 font-semibold text-sm tracking-tight"
              aria-hidden="true"
            >
              SC
            </div>
            <div>
              <span className="block text-base font-semibold tracking-tight text-white whitespace-nowrap">
                SMART COMPTA
              </span>
              <span className="block text-xs text-slate-400 whitespace-nowrap">
                Cabinet Maroc · MAD
              </span>
            </div>
          </div>
        </div>

        <nav className="flex-1 px-4 py-6 space-y-1" aria-label="Navigation principale">
          {navItems.map((item) => {
            const isActive = item.id === activePage;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-400 ${
                  isActive
                    ? 'bg-navy-800 text-white border border-gold-500/40'
                    : 'text-slate-300 hover:bg-navy-800/60 hover:text-white border border-transparent'
                }`}
              >
                <span className={isActive ? 'text-gold-400' : 'text-slate-400'}>
                  <NavIcon icon={item.icon} />
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-navy-800 space-y-3">
          <div className="px-2">
            <p className="text-sm font-medium text-white truncate">
              {identityName}
            </p>
            <p className="text-xs text-slate-400 truncate mt-0.5">
              {identityMeta}
            </p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium text-slate-200 bg-navy-800 hover:bg-navy-700 border border-navy-700 transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{loggingOut ? 'Déconnexion...' : 'Déconnexion'}</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] bg-navy-900 text-slate-100 flex flex-col h-full z-50 border-r border-navy-800">
            <div className="h-16 px-5 flex items-center justify-between border-b border-navy-800">
              <span className="text-base font-semibold tracking-tight text-white">
                SMART COMPTA
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Fermer le menu"
                className="p-2 rounded-md text-slate-300 hover:text-white hover:bg-navy-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 px-4 py-6 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const isActive = item.id === activePage;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap text-left ${
                      isActive
                        ? 'bg-navy-800 text-white border border-gold-500/40'
                        : 'text-slate-300 hover:bg-navy-800/60 hover:text-white border border-transparent'
                    }`}
                  >
                    <span className={isActive ? 'text-gold-400' : 'text-slate-400'}>
                      <NavIcon icon={item.icon} />
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-navy-800 space-y-3">
              <div className="px-2">
                <p className="text-sm font-medium text-white truncate">
                  {identityName}
                </p>
                <p className="text-xs text-slate-400 truncate mt-0.5">
                  {identityMeta}
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium text-slate-200 bg-navy-800 hover:bg-navy-700 border border-navy-700 transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Déconnexion</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0 print:block print:pl-0 print:min-h-0">
        {/* Top Bar: 3-zone contract */}
        <header className="h-14 sm:h-16 bg-white border-b border-slate-200 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-6 lg:gap-8 sticky top-0 z-30 print:hidden">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Ouvrir la navigation"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 shrink-0"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <p className="hidden sm:block text-xs text-slate-500 truncate">{breadcrumb}</p>
              <h1 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                {pageTitle}
              </h1>
            </div>
          </div>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap shrink-0">
            <span>{session.role === 'ADMIN' ? 'Administrateur' : 'Compte Entreprise'}</span>
            <span aria-hidden="true">·</span>
            <span>Africa/Casablanca</span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                aria-label={`Notifications (${unreadNotificationsCount} non lues)`}
                className="relative inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 sm:px-3 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <Bell
                  className={`h-4 w-4 sm:h-3.5 sm:w-3.5 ${
                    unreadNotificationsCount > 0
                      ? 'text-gold-600'
                      : 'text-slate-500'
                  }`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Notifications</span>
                {unreadNotificationsCount > 0 && (
                  <span className="font-mono tabular-nums font-semibold text-gold-600">
                    ({unreadNotificationsCount})
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              aria-label="Déconnexion"
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 sm:px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <LogOut className="h-4 w-4 sm:hidden" aria-hidden="true" />
              <span className="hidden sm:inline">
                {loggingOut ? 'Déconnexion...' : 'Déconnexion'}
              </span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto min-w-0 print:block print:p-0 print:m-0 print:max-w-none">
          {children}
        </main>
      </div>
    </div>
  );
}
