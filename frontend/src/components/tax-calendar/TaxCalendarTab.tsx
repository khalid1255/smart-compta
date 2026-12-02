import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  Plus,
  Search,
  Calendar as CalendarIcon,
  CalendarDays,
  CalendarRange,
  List as ListIcon,
  Pencil,
  Trash2,
  Copy,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { StatusText } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import { formatDateCasablanca } from '../../utils/format';
import {
  DEADLINE_STATUSES,
  PRIMARY_TAX_CATEGORIES,
  type CompanyOption,
  type DeadlineStatus,
  type TaxDeadlineItem,
} from './types';

type CalendarViewMode = 'MONTH' | 'WEEK' | 'YEAR' | 'LIST';
type ScopeSelection = 'GLOBAL' | 'SINGLE' | 'MULTI';

function getCurrentMonthString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getCurrentDateString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function shiftMonth(monthStr: string, delta: number): string {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(monthStr: string): string {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 15));
  return new Intl.DateTimeFormat('fr-MA', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

function getMondayOfWeek(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOffset = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - dayOffset);
  return dt.toISOString().slice(0, 10);
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

const SHORT_MONTHS = [
  'Janvier',
  'Février',
  'Mars',
  'Avril',
  'Mai',
  'Juin',
  'Juillet',
  'Août',
  'Septembre',
  'Octobre',
  'Novembre',
  'Décembre',
];

export function TaxCalendarTab({
  companies,
  initialCompanyFilter,
  focusDeadlineId,
  onClearFocus,
  onNotify,
  onDataChanged,
}: {
  companies: CompanyOption[];
  initialCompanyFilter?: string;
  focusDeadlineId?: number | null;
  onClearFocus?: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onDataChanged?: () => void;
}) {
  const [deadlines, setDeadlines] = useState<TaxDeadlineItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [viewMode, setViewMode] = useState<CalendarViewMode>('MONTH');
  const [calendarMonth, setCalendarMonth] = useState(getCurrentMonthString());
  const [weekAnchor, setWeekAnchor] = useState(
    getMondayOfWeek(getCurrentDateString())
  );
  const [calendarYear, setCalendarYear] = useState(
    String(new Date().getFullYear())
  );

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'ALL' | 'GLOBAL' | 'COMPANY'>(
    'ALL'
  );
  const [companyFilter, setCompanyFilter] = useState(
    initialCompanyFilter || 'ALL'
  );
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [monthFilter, setMonthFilter] = useState('');

  useEffect(() => {
    if (initialCompanyFilter && initialCompanyFilter !== companyFilter) {
      setCompanyFilter(initialCompanyFilter);
      setViewMode('LIST');
    }
  }, [initialCompanyFilter]);

  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchInput), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Form Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [fTitle, setFTitle] = useState('');
  const [fCategory, setFCategory] = useState<string>('TVA');
  const [fDueDate, setFDueDate] = useState('');
  const [fPeriodLabel, setFPeriodLabel] = useState('');
  const [fResponsible, setFResponsible] = useState('');
  const [fStatus, setFStatus] = useState<DeadlineStatus>('À venir');
  const [fScopeType, setFScopeType] = useState<ScopeSelection>('SINGLE');
  const [fCompanyId, setFCompanyId] = useState('');
  const [fTargetCompanyIds, setFTargetCompanyIds] = useState<number[]>([]);
  const [fDescription, setFDescription] = useState('');
  const [fInternalNotes, setFInternalNotes] = useState('');
  const [fDeclaredAt, setFDeclaredAt] = useState('');
  const [fDeclarationRef, setFDeclarationRef] = useState('');
  const [fPaidAt, setFPaidAt] = useState('');
  const [fPaymentRef, setFPaymentRef] = useState('');
  const [saving, setSaving] = useState(false);

  // Duplicate Modal
  const [dupTarget, setDupTarget] = useState<TaxDeadlineItem | null>(null);
  const [dupDate, setDupDate] = useState('');
  const [dupPeriod, setDupPeriod] = useState('');
  const [duplicating, setDuplicating] = useState(false);

  const [deletingItem, setDeletingItem] = useState<TaxDeadlineItem | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);

  const loadDeadlines = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ scope: scopeFilter });
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);

      if (viewMode === 'MONTH') {
        qs.set('month', calendarMonth);
      } else if (viewMode === 'WEEK') {
        qs.set('dateFrom', weekAnchor);
        qs.set('dateTo', addDays(weekAnchor, 6));
      } else if (viewMode === 'YEAR') {
        qs.set('year', calendarYear);
      } else if (monthFilter) {
        qs.set('month', monthFilter);
      }

      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const res = await apiRequest<{ items: TaxDeadlineItem[] }>(
        `/api/admin/deadlines?${qs.toString()}`
      );
      setDeadlines(res.items);
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les échéances fiscales.'
      );
    } finally {
      setLoading(false);
    }
  }, [
    scopeFilter,
    companyFilter,
    categoryFilter,
    statusFilter,
    viewMode,
    calendarMonth,
    weekAnchor,
    calendarYear,
    monthFilter,
    searchQuery,
    onNotify,
  ]);

  useEffect(() => {
    void loadDeadlines();
  }, [loadDeadlines]);

  const openEditModal = useCallback(
    (item: TaxDeadlineItem) => {
      setEditingId(item.id);
      setFTitle(item.title);
      setFCategory(item.taxCategory);
      setFDueDate(item.dueDate);
      setFPeriodLabel(item.periodLabel || '');
      setFResponsible(item.responsiblePerson || '');
      setFStatus(item.status);
      if (item.isGlobal) {
        setFScopeType('GLOBAL');
        setFCompanyId(companies[0] ? String(companies[0].id) : '');
        setFTargetCompanyIds([]);
      } else if (item.targetCompanyIds && item.targetCompanyIds.length > 1) {
        setFScopeType('MULTI');
        setFTargetCompanyIds(item.targetCompanyIds);
        setFCompanyId('');
      } else {
        setFScopeType('SINGLE');
        setFCompanyId(item.companyId ? String(item.companyId) : '');
        setFTargetCompanyIds([]);
      }
      setFDescription(item.description || '');
      setFInternalNotes(item.internalNotes || '');
      setFDeclaredAt(item.declaredAt || '');
      setFDeclarationRef(item.declarationReference || '');
      setFPaidAt(item.paidAt || '');
      setFPaymentRef(item.paymentReference || '');
      setFormOpen(true);
    },
    [companies]
  );

  // Open focused deadline when navigated from Dashboard or Notifications
  useEffect(() => {
    if (!focusDeadlineId) return;
    apiRequest<{ deadline: TaxDeadlineItem }>(
      `/api/admin/deadlines/${focusDeadlineId}`
    )
      .then((res) => {
        openEditModal(res.deadline);
        onClearFocus?.();
      })
      .catch(() => {
        onClearFocus?.();
      });
  }, [focusDeadlineId, openEditModal, onClearFocus]);

  const openCreateModal = (prefillDate?: string) => {
    setEditingId(null);
    setFTitle('');
    setFCategory('TVA');
    setFDueDate(prefillDate || getCurrentDateString());
    setFPeriodLabel('');
    setFResponsible('');
    setFStatus('À venir');
    setFScopeType(companies.length > 0 ? 'SINGLE' : 'GLOBAL');
    setFCompanyId(companies[0] ? String(companies[0].id) : '');
    setFTargetCompanyIds([]);
    setFDescription('');
    setFInternalNotes('');
    setFDeclaredAt('');
    setFDeclarationRef('');
    setFPaidAt('');
    setFPaymentRef('');
    setFormOpen(true);
  };

  const toggleMultiCompany = (cid: number) => {
    setFTargetCompanyIds((prev) =>
      prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid]
    );
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        title: fTitle.trim(),
        taxCategory: fCategory,
        dueDate: fDueDate,
        periodLabel: fPeriodLabel.trim() || null,
        responsiblePerson: fResponsible.trim() || null,
        status: fStatus,
        isGlobal: fScopeType === 'GLOBAL',
        companyId:
          fScopeType === 'SINGLE' && fCompanyId ? Number(fCompanyId) : null,
        targetCompanyIds:
          fScopeType === 'MULTI' ? fTargetCompanyIds : undefined,
        description: fDescription.trim() || null,
        internalNotes: fInternalNotes.trim() || null,
        declaredAt: fDeclaredAt || null,
        declarationReference: fDeclarationRef.trim() || null,
        paidAt: fPaidAt || null,
        paymentReference: fPaymentRef.trim() || null,
      };

      if (editingId) {
        await apiRequest(`/api/admin/deadlines/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Échéance fiscale mise à jour.');
      } else {
        await apiRequest('/api/admin/deadlines', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Nouvelle échéance fiscale enregistrée.');
      }
      setFormOpen(false);
      void loadDeadlines();
      onDataChanged?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : "Erreur lors de l'enregistrement de l'échéance."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (id: number, newStatus: DeadlineStatus) => {
    try {
      await apiRequest(`/api/admin/deadlines/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus }),
      });
      onNotify('success', `Statut mis à jour : ${newStatus}.`);
      void loadDeadlines();
      onDataChanged?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de modifier le statut.'
      );
    }
  };

  const openDuplicateModal = (item: TaxDeadlineItem) => {
    const [y, m, d] = item.dueDate.split('-').map(Number);
    const nextMonth = new Date(Date.UTC(y, m, 1));
    const maxDay = new Date(
      Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0)
    ).getUTCDate();
    const nextIso = `${nextMonth.getUTCFullYear()}-${String(
      nextMonth.getUTCMonth() + 1
    ).padStart(2, '0')}-${String(Math.min(d, maxDay)).padStart(2, '0')}`;
    setDupTarget(item);
    setDupDate(nextIso);
    setDupPeriod(item.periodLabel || '');
  };

  const handleDuplicateConfirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!dupTarget) return;
    setDuplicating(true);
    try {
      await apiRequest(`/api/admin/deadlines/${dupTarget.id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({
          dueDate: dupDate || undefined,
          periodLabel: dupPeriod.trim() || null,
        }),
      });
      onNotify('success', 'Échéance dupliquée avec succès.');
      setDupTarget(null);
      void loadDeadlines();
      onDataChanged?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de dupliquer cette échéance.'
      );
    } finally {
      setDuplicating(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingItem) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/admin/deadlines/${deletingItem.id}`, {
        method: 'DELETE',
      });
      setDeletingItem(null);
      onNotify('success', 'Échéance fiscale supprimée.');
      void loadDeadlines();
      onDataChanged?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : "Impossible de supprimer l'échéance."
      );
      setDeletingItem(null);
    } finally {
      setDeleting(false);
    }
  };

  // Monthly grid
  const calendarDays = useMemo(() => {
    const [year, month] = calendarMonth.split('-').map(Number);
    const firstDay = new Date(Date.UTC(year, month - 1, 1));
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const startOffset = (firstDay.getUTCDay() + 6) % 7;

    const byDate = new Map<string, TaxDeadlineItem[]>();
    for (const dl of deadlines) {
      const list = byDate.get(dl.dueDate) || [];
      list.push(dl);
      byDate.set(dl.dueDate, list);
    }

    const cells: Array<{
      day: number | null;
      dateStr: string | null;
      items: TaxDeadlineItem[];
    }> = [];

    for (let i = 0; i < startOffset; i++) {
      cells.push({ day: null, dateStr: null, items: [] });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(
        day
      ).padStart(2, '0')}`;
      cells.push({ day, dateStr, items: byDate.get(dateStr) || [] });
    }
    return cells;
  }, [calendarMonth, deadlines]);

  // Weekly grid (7 days starting weekAnchor)
  const weekDays = useMemo(() => {
    const byDate = new Map<string, TaxDeadlineItem[]>();
    for (const dl of deadlines) {
      const list = byDate.get(dl.dueDate) || [];
      list.push(dl);
      byDate.set(dl.dueDate, list);
    }
    return Array.from({ length: 7 }).map((_, i) => {
      const dateStr = addDays(weekAnchor, i);
      const [y, m, d] = dateStr.split('-').map(Number);
      const label = new Intl.DateTimeFormat('fr-MA', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        timeZone: 'UTC',
      }).format(new Date(Date.UTC(y, m - 1, d)));
      return { dateStr, label, items: byDate.get(dateStr) || [] };
    });
  }, [weekAnchor, deadlines]);

  // Annual summary (12 months)
  const annualSummary = useMemo(() => {
    return SHORT_MONTHS.map((label, idx) => {
      const monthKey = `${calendarYear}-${String(idx + 1).padStart(2, '0')}`;
      const monthItems = deadlines.filter((d) =>
        d.dueDate.startsWith(monthKey)
      );
      const completed = monthItems.filter(
        (d) => d.status === 'Déclarée' || d.status === 'Payée'
      ).length;
      const overdue = monthItems.filter((d) => d.status === 'En retard').length;
      const pending = monthItems.filter(
        (d) =>
          d.status === 'À venir' ||
          d.status === 'À traiter' ||
          d.status === 'En cours'
      ).length;
      return {
        monthKey,
        label,
        total: monthItems.length,
        completed,
        overdue,
        pending,
      };
    });
  }, [calendarYear, deadlines]);

  function renderScopeCell(dl: TaxDeadlineItem) {
    if (dl.isGlobal) {
      return (
        <span className="font-medium text-gold-600">
          Globale (toutes entreprises)
        </span>
      );
    }
    if (dl.targetCompanies && dl.targetCompanies.length > 1) {
      return (
        <div>
          <p className="font-medium text-slate-800">
            {dl.targetCompanies.length} entreprises ciblées
          </p>
          <p className="text-slate-500 line-clamp-1">
            {dl.targetCompanies.map((c) => c.companyName).join(', ')}
          </p>
        </div>
      );
    }
    return (
      <div>
        <p className="font-medium text-slate-800">
          {dl.companyName || 'Entreprise'}
        </p>
        {dl.companyIf && (
          <p className="text-slate-500 font-mono tabular-nums">
            IF {dl.companyIf}
          </p>
        )}
      </div>
    );
  }

  function itemColorClass(status: DeadlineStatus): string {
    if (status === 'En retard') {
      return 'bg-red-50 border-red-200 text-red-800';
    }
    if (status === 'Payée' || status === 'Déclarée') {
      return 'bg-emerald-50 border-emerald-200 text-emerald-800';
    }
    if (status === 'À traiter' || status === 'En cours') {
      return 'bg-amber-50 border-amber-200 text-amber-800';
    }
    if (status === 'Annulée') {
      return 'bg-slate-100 border-slate-200 text-slate-400 line-through';
    }
    return 'bg-slate-50 border-slate-200 text-slate-800';
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="w-full lg:w-auto overflow-x-auto no-scrollbar">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md min-w-max">
            <button
              type="button"
              onClick={() => setViewMode('MONTH')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'MONTH'
                  ? 'bg-white text-navy-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Mensuelle</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('WEEK')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'WEEK'
                  ? 'bg-white text-navy-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Hebdomadaire</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('YEAR')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'YEAR'
                  ? 'bg-white text-navy-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Annuelle</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('LIST')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'LIST'
                  ? 'bg-white text-navy-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ListIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Liste</span>
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => openCreateModal()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap w-full sm:w-auto"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Nouvelle échéance</span>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="relative lg:col-span-2">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Rechercher entreprise, IF, obligation..."
            aria-label="Rechercher une échéance"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
          />
        </div>

        <select
          value={scopeFilter}
          onChange={(e) =>
            setScopeFilter(e.target.value as 'ALL' | 'GLOBAL' | 'COMPANY')
          }
          aria-label="Portée des échéances"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes portées</option>
          <option value="GLOBAL">Globales uniquement</option>
          <option value="COMPANY">Entreprises ciblées</option>
        </select>

        <select
          value={companyFilter}
          onChange={(e) => setCompanyFilter(e.target.value)}
          aria-label="Filtrer par entreprise"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes entreprises</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.companyName}
            </option>
          ))}
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filtrer par catégorie fiscale"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes catégories</option>
          {PRIMARY_TAX_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filtrer par statut"
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts</option>
            {DEADLINE_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          {viewMode === 'LIST' && (
            <input
              type="month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filtrer par mois"
              className="w-full sm:w-auto px-2.5 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
            />
          )}
        </div>
      </div>

      {/* VIEW: LIST */}
      {viewMode === 'LIST' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading && deadlines.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              Chargement des échéances fiscales...
            </div>
          ) : deadlines.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">
                Aucune échéance fiscale trouvée
              </p>
              <p className="text-xs text-slate-500">
                Créez une échéance ou utilisez un modèle récurrent pour générer
                le calendrier.
              </p>
            </div>
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-100 text-xs">
                {deadlines.map((dl) => (
                  <div key={dl.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 break-words">
                          {dl.title}
                        </p>
                        {(dl.periodLabel || dl.responsiblePerson) && (
                          <p className="text-slate-500 mt-0.5">
                            {[dl.periodLabel, dl.responsiblePerson]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                      <div className="shrink-0">
                        <StatusText status={dl.status} />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
                      <span className="font-medium text-slate-700">
                        {dl.taxCategory}
                      </span>
                      <span className="font-mono tabular-nums">
                        Échéance : {formatDateCasablanca(dl.dueDate)}
                      </span>
                    </div>

                    <div className="text-slate-600">{renderScopeCell(dl)}</div>

                    {(dl.declaredAt || dl.paidAt) && (
                      <div className="flex flex-wrap gap-3 text-[11px] font-mono tabular-nums text-slate-500">
                        {dl.declaredAt && (
                          <span>Décl. {formatDateCasablanca(dl.declaredAt)}</span>
                        )}
                        {dl.paidAt && (
                          <span>Pay. {formatDateCasablanca(dl.paidAt)}</span>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <select
                        value={dl.status}
                        aria-label={`Changer le statut de ${dl.title}`}
                        onChange={(e) =>
                          handleStatusChange(
                            dl.id,
                            e.target.value as DeadlineStatus
                          )
                        }
                        className="flex-1 min-w-[130px] px-2.5 py-2 min-h-[38px] text-xs border border-slate-200 rounded bg-white text-slate-700"
                      >
                        {DEADLINE_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>

                      {dl.status !== 'Déclarée' &&
                        dl.status !== 'Payée' &&
                        dl.status !== 'Annulée' && (
                          <button
                            type="button"
                            onClick={() =>
                              handleStatusChange(dl.id, 'Payée')
                            }
                            title="Marquer comme payée"
                            className="inline-flex items-center gap-1 px-3 py-2 min-h-[38px] rounded border border-emerald-200 text-emerald-800 bg-emerald-50 hover:bg-emerald-100 font-medium"
                          >
                            <CheckCircle2
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            <span>Payée</span>
                          </button>
                        )}

                      <button
                        type="button"
                        onClick={() => openDuplicateModal(dl)}
                        title="Dupliquer l'échéance"
                        aria-label="Dupliquer l'échéance"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditModal(dl)}
                        aria-label="Modifier l'échéance"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setDeletingItem(dl)}
                        aria-label="Supprimer l'échéance"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-red-200 text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-5">Échéance & Période</th>
                      <th className="py-3 px-4">Catégorie</th>
                      <th className="py-3 px-4">Portée / Entreprise</th>
                      <th className="py-3 px-4">Date limite</th>
                      <th className="py-3 px-4">Déclaration / Paiement</th>
                      <th className="py-3 px-4">Statut</th>
                      <th className="py-3 px-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {deadlines.map((dl) => (
                      <tr key={dl.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-5">
                          <p className="font-semibold text-slate-900">
                            {dl.title}
                          </p>
                          {(dl.periodLabel || dl.responsiblePerson) && (
                            <p className="text-slate-500 mt-0.5">
                              {[dl.periodLabel, dl.responsiblePerson]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                          {dl.taxCategory}
                        </td>
                        <td className="py-3.5 px-4">{renderScopeCell(dl)}</td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                          {formatDateCasablanca(dl.dueDate)}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 whitespace-nowrap">
                          {dl.declaredAt || dl.paidAt ? (
                            <div className="space-y-0.5 font-mono tabular-nums">
                              {dl.declaredAt && (
                                <p>Décl. {formatDateCasablanca(dl.declaredAt)}</p>
                              )}
                              {dl.paidAt && (
                                <p>Pay. {formatDateCasablanca(dl.paidAt)}</p>
                              )}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <StatusText status={dl.status} />
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <select
                              value={dl.status}
                              aria-label={`Changer le statut de ${dl.title}`}
                              onChange={(e) =>
                                handleStatusChange(
                                  dl.id,
                                  e.target.value as DeadlineStatus
                                )
                              }
                              className="px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-700"
                            >
                              {DEADLINE_STATUSES.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </select>

                            {dl.status !== 'Déclarée' &&
                              dl.status !== 'Payée' &&
                              dl.status !== 'Annulée' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleStatusChange(dl.id, 'Payée')
                                  }
                                  title="Marquer comme payée"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-emerald-200 text-emerald-800 bg-emerald-50 hover:bg-emerald-100"
                                >
                                  <CheckCircle2
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  <span>Payée</span>
                                </button>
                              )}

                            <button
                              type="button"
                              onClick={() => openDuplicateModal(dl)}
                              title="Dupliquer l'échéance"
                              aria-label="Dupliquer l'échéance"
                              className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => openEditModal(dl)}
                              aria-label="Modifier l'échéance"
                              className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => setDeletingItem(dl)}
                              aria-label="Supprimer l'échéance"
                              className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* VIEW: MONTHLY */}
      {viewMode === 'MONTH' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setCalendarMonth((m) => shiftMonth(m, -1))}
              className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Mois précédent</span>
              <span className="sm:hidden">Précédent</span>
            </button>

            <h3 className="text-sm font-semibold text-slate-900 capitalize text-center">
              {formatMonthLabel(calendarMonth)}
            </h3>

            <button
              type="button"
              onClick={() => setCalendarMonth((m) => shiftMonth(m, 1))}
              className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <span className="hidden sm:inline">Mois suivant</span>
              <span className="sm:hidden">Suivant</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[680px]">
              <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                {['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((d) => (
                  <div key={d} className="py-2.5 px-3 text-center">
                    {d}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
                {calendarDays.map((cell, idx) => (
                  <div
                    key={idx}
                    className={`min-h-[116px] p-2 ${
                      cell.day === null ? 'bg-slate-50/50' : 'bg-white'
                    }`}
                  >
                    {cell.day !== null && cell.dateStr && (
                      <>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-xs font-mono tabular-nums text-slate-500">
                            {cell.day}
                          </span>
                          <button
                            type="button"
                            onClick={() => openCreateModal(cell.dateStr!)}
                            title={`Ajouter le ${cell.dateStr}`}
                            className="text-slate-300 hover:text-navy-900 text-xs leading-none p-1"
                          >
                            +
                          </button>
                        </div>
                        <div className="space-y-1">
                          {cell.items.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => openEditModal(item)}
                              className={`w-full text-left px-2 py-1 rounded text-[11px] border truncate ${itemColorClass(
                                item.status
                              )}`}
                            >
                              {item.taxCategory} · {item.title}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VIEW: WEEKLY */}
      {viewMode === 'WEEK' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setWeekAnchor((w) => addDays(w, -7))}
              className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Semaine précédente</span>
              <span className="sm:hidden">Précédente</span>
            </button>

            <h3 className="text-xs sm:text-sm font-semibold text-slate-900 font-mono tabular-nums text-center">
              {formatDateCasablanca(weekAnchor)} —{' '}
              {formatDateCasablanca(addDays(weekAnchor, 6))}
            </h3>

            <button
              type="button"
              onClick={() => setWeekAnchor((w) => addDays(w, 7))}
              className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <span className="hidden sm:inline">Semaine suivante</span>
              <span className="sm:hidden">Suivante</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-7 divide-y md:divide-y-0 md:divide-x divide-slate-100">
            {weekDays.map((wd) => (
              <div key={wd.dateStr} className="min-h-[220px] p-3 space-y-2">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="text-xs font-semibold text-slate-800 capitalize">
                    {wd.label}
                  </span>
                  <button
                    type="button"
                    onClick={() => openCreateModal(wd.dateStr)}
                    className="text-xs text-slate-400 hover:text-navy-900"
                    title="Ajouter à cette date"
                  >
                    +
                  </button>
                </div>
                {wd.items.length === 0 ? (
                  <p className="text-[11px] text-slate-400">Aucune échéance</p>
                ) : (
                  <div className="space-y-1.5">
                    {wd.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => openEditModal(item)}
                        className={`w-full text-left p-2 rounded border text-xs space-y-0.5 ${itemColorClass(
                          item.status
                        )}`}
                      >
                        <p className="font-semibold truncate">{item.title}</p>
                        <p className="text-[11px] opacity-80 truncate">
                          {item.taxCategory} ·{' '}
                          {item.isGlobal
                            ? 'Globale'
                            : item.companyName ||
                              `${item.targetCompanies.length} sociétés`}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* VIEW: ANNUAL */}
      {viewMode === 'YEAR' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() =>
                setCalendarYear((y) => String(Number(y) - 1))
              }
              className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Année précédente</span>
              <span className="sm:hidden">Précédente</span>
            </button>

            <h3 className="text-sm font-semibold text-slate-900 font-mono tabular-nums text-center">
              Calendrier annuel {calendarYear}
            </h3>

            <button
              type="button"
              onClick={() =>
                setCalendarYear((y) => String(Number(y) + 1))
              }
              className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <span className="hidden sm:inline">Année suivante</span>
              <span className="sm:hidden">Suivante</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="p-4 sm:p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {annualSummary.map((m) => (
              <button
                key={m.monthKey}
                type="button"
                onClick={() => {
                  setCalendarMonth(m.monthKey);
                  setViewMode('MONTH');
                }}
                className="text-left p-4 rounded-lg border border-slate-200 hover:border-navy-900/40 hover:bg-slate-50/70 transition-colors space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-900">
                    {m.label}
                  </span>
                  <span className="text-xs font-mono tabular-nums font-semibold text-navy-900">
                    {m.total} éch.
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-[11px]">
                  <div>
                    <span className="block text-slate-500">En attente</span>
                    <span className="font-mono tabular-nums font-medium text-slate-800">
                      {m.pending}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-500">Soldées</span>
                    <span className="font-mono tabular-nums font-medium text-emerald-700">
                      {m.completed}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-500">En retard</span>
                    <span
                      className={`font-mono tabular-nums font-medium ${
                        m.overdue > 0 ? 'text-red-700' : 'text-slate-600'
                      }`}
                    >
                      {m.overdue}
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* CREATE / EDIT MODAL */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="deadline-modal-title"
        >
          <form
            onSubmit={handleFormSubmit}
            className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3
                id="deadline-modal-title"
                className="text-sm font-semibold text-slate-900"
              >
                {editingId
                  ? "Modifier l'échéance fiscale"
                  : 'Créer une échéance fiscale'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                aria-label="Fermer"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="dl-title"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Intitulé de l'obligation *
                </label>
                <input
                  id="dl-title"
                  type="text"
                  required
                  value={fTitle}
                  onChange={(e) => setFTitle(e.target.value)}
                  placeholder="Ex. Déclaration TVA mensuelle"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="dl-category"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Catégorie fiscale *
                </label>
                <select
                  id="dl-category"
                  value={fCategory}
                  onChange={(e) => setFCategory(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {PRIMARY_TAX_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                  {!PRIMARY_TAX_CATEGORIES.includes(fCategory as any) && (
                    <option value={fCategory}>{fCategory}</option>
                  )}
                </select>
              </div>

              <div>
                <label
                  htmlFor="dl-date"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Date d'échéance *
                </label>
                <input
                  id="dl-date"
                  type="date"
                  required
                  value={fDueDate}
                  onChange={(e) => setFDueDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="dl-period"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Période concernée
                </label>
                <input
                  id="dl-period"
                  type="text"
                  value={fPeriodLabel}
                  onChange={(e) => setFPeriodLabel(e.target.value)}
                  placeholder="Ex. Mars 2027, T1 2027, Exercice 2026"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="dl-resp"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Responsable dossier (cabinet)
                </label>
                <input
                  id="dl-resp"
                  type="text"
                  value={fResponsible}
                  onChange={(e) => setFResponsible(e.target.value)}
                  placeholder="Ex. Collaborateur fiscal"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              {/* Scope selector */}
              <div className="sm:col-span-2 pt-1">
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Entreprises concernées *
                </span>
                <div className="flex flex-wrap gap-3 text-xs">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="scopeType"
                      checked={fScopeType === 'SINGLE'}
                      onChange={() => setFScopeType('SINGLE')}
                    />
                    <span>Entreprise unique</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="scopeType"
                      checked={fScopeType === 'MULTI'}
                      onChange={() => setFScopeType('MULTI')}
                    />
                    <span>Plusieurs entreprises</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="scopeType"
                      checked={fScopeType === 'GLOBAL'}
                      onChange={() => setFScopeType('GLOBAL')}
                    />
                    <span>Globale (toutes les entreprises)</span>
                  </label>
                </div>
              </div>

              {fScopeType === 'SINGLE' && (
                <div className="sm:col-span-2">
                  <select
                    aria-label="Entreprise concernée"
                    required
                    value={fCompanyId}
                    onChange={(e) => setFCompanyId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Sélectionner une entreprise...</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.companyName} (IF {c.ifNumber})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {fScopeType === 'MULTI' && (
                <div className="sm:col-span-2 border border-slate-200 rounded-md p-3 max-h-36 overflow-y-auto space-y-1.5 bg-slate-50/50">
                  {companies.map((c) => (
                    <label
                      key={c.id}
                      className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={fTargetCompanyIds.includes(c.id)}
                        onChange={() => toggleMultiCompany(c.id)}
                      />
                      <span>
                        {c.companyName}{' '}
                        <span className="font-mono text-slate-500">
                          (IF {c.ifNumber})
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )}

              <div>
                <label
                  htmlFor="dl-status"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Statut
                </label>
                <select
                  id="dl-status"
                  value={fStatus}
                  onChange={(e) => setFStatus(e.target.value as DeadlineStatus)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {DEADLINE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="dl-declared-at"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Date déclaration
                  </label>
                  <input
                    id="dl-declared-at"
                    type="date"
                    value={fDeclaredAt}
                    onChange={(e) => setFDeclaredAt(e.target.value)}
                    className="w-full px-2 py-2 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label
                    htmlFor="dl-paid-at"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Date paiement
                  </label>
                  <input
                    id="dl-paid-at"
                    type="date"
                    value={fPaidAt}
                    onChange={(e) => setFPaidAt(e.target.value)}
                    className="w-full px-2 py-2 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="dl-decl-ref"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Référence dépôt / télédéclaration
                </label>
                <input
                  id="dl-decl-ref"
                  type="text"
                  value={fDeclarationRef}
                  onChange={(e) => setFDeclarationRef(e.target.value)}
                  placeholder="Ex. SIMPL-TVA-2027-04"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="dl-pay-ref"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Référence quittance / paiement
                </label>
                <input
                  id="dl-pay-ref"
                  type="text"
                  value={fPaymentRef}
                  onChange={(e) => setFPaymentRef(e.target.value)}
                  placeholder="Ex. QUIT-88412"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="dl-desc"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Description (visible par l'entreprise)
                </label>
                <textarea
                  id="dl-desc"
                  rows={2}
                  value={fDescription}
                  onChange={(e) => setFDescription(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="dl-notes"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Notes internes cabinet (strictement confidentielles — jamais
                  visibles par le client)
                </label>
                <textarea
                  id="dl-notes"
                  rows={2}
                  value={fInternalNotes}
                  onChange={(e) => setFInternalNotes(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-slate-50/60"
                />
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                {saving ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DUPLICATE MODAL */}
      {dupTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dup-modal-title"
        >
          <form
            onSubmit={handleDuplicateConfirm}
            className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <h3
              id="dup-modal-title"
              className="text-sm font-semibold text-slate-900"
            >
              Dupliquer « {dupTarget.title} »
            </h3>
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="dup-date"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nouvelle date limite *
                </label>
                <input
                  id="dup-date"
                  type="date"
                  required
                  value={dupDate}
                  onChange={(e) => setDupDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label
                  htmlFor="dup-period"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nouvelle période
                </label>
                <input
                  id="dup-period"
                  type="text"
                  value={dupPeriod}
                  onChange={(e) => setDupPeriod(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDupTarget(null)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-slate-700 border border-slate-200 rounded-md"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={duplicating}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                {duplicating ? 'Duplication...' : 'Dupliquer'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deletingItem)}
        title="Supprimer cette échéance fiscale ?"
        description={`L'échéance « ${deletingItem?.title} » sera définitivement supprimée.`}
        confirmLabel="Supprimer"
        tone="danger"
        loading={deleting}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeletingItem(null)}
      />
    </div>
  );
}
