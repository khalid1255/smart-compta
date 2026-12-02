import { useCallback, useEffect, useState } from 'react';
import { fetchAllFinanceClientOptions } from '../services/financeClients';
import type { FinancialCompanyOption, InvoiceDto } from '../types/finance';
import { FinanceDashboardTab } from '../components/finance/FinanceDashboardTab';
import { ClientFeesTab } from '../components/finance/ClientFeesTab';
import { InvoicesTab } from '../components/finance/InvoicesTab';
import { PaymentsTab } from '../components/finance/PaymentsTab';
import { PaymentRemindersTab } from '../components/finance/PaymentRemindersTab';
import { ExpensesTab } from '../components/finance/ExpensesTab';
import { TreasuryTab } from '../components/finance/TreasuryTab';
import { FinanceSettingsTab } from '../components/finance/FinanceSettingsTab';

export type FinanceTabId =
  | 'dashboard'
  | 'fees'
  | 'invoices'
  | 'payments'
  | 'reminders'
  | 'expenses'
  | 'treasury'
  | 'settings';

const TABS: Array<{ id: FinanceTabId; label: string }> = [
  { id: 'dashboard', label: 'Tableau financier' },
  { id: 'fees', label: 'Honoraires clients' },
  { id: 'invoices', label: 'Facturation' },
  { id: 'payments', label: 'Paiements' },
  { id: 'reminders', label: 'Relances clients' },
  { id: 'expenses', label: 'Dépenses cabinet' },
  { id: 'treasury', label: 'Trésorerie' },
  { id: 'settings', label: 'Paramètres' },
];

export function FinancePage({
  initialTab = 'dashboard',
}: {
  initialTab?: FinanceTabId;
}) {
  const [activeTab, setActiveTab] = useState<FinanceTabId>(initialTab);
  const [companies, setCompanies] = useState<FinancialCompanyOption[]>([]);
  const [quickPayInvoice, setQuickPayInvoice] = useState<InvoiceDto | null>(
    null
  );

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const loadCompanies = useCallback(() => {
    let cancelled = false;
    fetchAllFinanceClientOptions()
      .then((items) => {
        if (!cancelled) setCompanies(items);
      })
      .catch(() => {
        if (!cancelled) setCompanies([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return loadCompanies();
  }, [loadCompanies]);

  const handleQuickRecordPayment = (invoice: InvoiceDto) => {
    setQuickPayInvoice(invoice);
    setActiveTab('payments');
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-1.5 sm:p-2 flex items-center gap-1 overflow-x-auto no-scrollbar sm:flex-wrap print:hidden">
        {TABS.map((t) => {
          const isActive = t.id === activeTab;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-navy-900 text-white'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'dashboard' && (
        <FinanceDashboardTab
          onOpenInvoices={() => setActiveTab('invoices')}
          onOpenReminders={() => setActiveTab('reminders')}
        />
      )}
      {activeTab === 'fees' && <ClientFeesTab companies={companies} />}
      {activeTab === 'invoices' && (
        <InvoicesTab
          companies={companies}
          onQuickRecordPayment={handleQuickRecordPayment}
        />
      )}
      {activeTab === 'payments' && (
        <PaymentsTab
          companies={companies}
          initialInvoiceForPayment={quickPayInvoice}
          onClearInitialInvoice={() => setQuickPayInvoice(null)}
        />
      )}
      {activeTab === 'reminders' && <PaymentRemindersTab />}
      {activeTab === 'expenses' && <ExpensesTab />}
      {activeTab === 'treasury' && <TreasuryTab />}
      {activeTab === 'settings' && <FinanceSettingsTab />}
    </div>
  );
}
