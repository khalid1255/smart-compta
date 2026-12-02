import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Plus,
  Search,
  ArrowLeft,
  KeyRound,
  Copy,
  Check,
  Pencil,
  Archive,
  Trash2,
  ShieldAlert,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { StatusText } from '../components/StatusBadge';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LegalDossierSection } from '../components/legal/LegalDossierSection';
import {
  formatAuditAction,
  formatDateCasablanca,
  formatDateTimeCasablanca,
} from '../utils/format';

export interface AdminCompany {
  id: number;
  companyName: string;
  legalForm: string;
  ifNumber: string;
  iceNumber: string | null;
  rcNumber: string | null;
  cnssNumber: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  mainActivity: string | null;
  taxRegime: string | null;
  accountingNotes: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  isArchived: boolean;
  archivedAt: string | null;
  hasAccessCode: boolean;
  accessCodeUpdatedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ListCompaniesResponse {
  items: AdminCompany[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: {
    all: number;
    active: number;
    suspended: number;
    archived: number;
  };
}

interface CompanyDetailsResponse {
  company: AdminCompany;
  stats: {
    documentsCount: number;
    legalDocumentsCount?: number;
    deadlinesCount: number;
    quotationsCount: number;
    remindersCount: number;
  };
  activityHistory: Array<{
    id: number;
    actor_role: string;
    actor_label: string;
    action: string;
    ip_address: string | null;
    created_at: string;
  }>;
}

type ViewMode = 'LIST' | 'CREATE' | 'EDIT' | 'DETAIL';

const LEGAL_FORMS = [
  'SARL',
  'SARL AU',
  'SA',
  'SAS',
  'SNC',
  'Auto-entrepreneur',
  'Entreprise individuelle',
  'Autre',
];

const TAX_REGIMES = [
  'Régime du Résultat Net Réel (RNR)',
  'Régime du Résultat Net Simplifié (RNS)',
  'Contribution Professionnelle Unique (CPU)',
  'Régime Auto-entrepreneur',
  'Exonéré / Autre',
];

interface FormState {
  companyName: string;
  legalForm: string;
  ifNumber: string;
  iceNumber: string;
  rcNumber: string;
  cnssNumber: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  mainActivity: string;
  taxRegime: string;
  accountingNotes: string;
  status: 'ACTIVE' | 'SUSPENDED';
  customAccessCode: string;
}

const EMPTY_FORM: FormState = {
  companyName: '',
  legalForm: 'SARL',
  ifNumber: '',
  iceNumber: '',
  rcNumber: '',
  cnssNumber: '',
  address: '',
  city: '',
  phone: '',
  email: '',
  mainActivity: '',
  taxRegime: 'Régime du Résultat Net Réel (RNR)',
  accountingNotes: '',
  status: 'ACTIVE',
  customAccessCode: '',
};

function companyToForm(c: AdminCompany): FormState {
  return {
    companyName: c.companyName,
    legalForm: c.legalForm,
    ifNumber: c.ifNumber,
    iceNumber: c.iceNumber || '',
    rcNumber: c.rcNumber || '',
    cnssNumber: c.cnssNumber || '',
    address: c.address || '',
    city: c.city || '',
    phone: c.phone || '',
    email: c.email || '',
    mainActivity: c.mainActivity || '',
    taxRegime: c.taxRegime || 'Régime du Résultat Net Réel (RNR)',
    accountingNotes: c.accountingNotes || '',
    status: c.status,
    customAccessCode: '',
  };
}

export function ClientsPage() {
  const [view, setView] = useState<ViewMode>('LIST');
  const [listData, setListData] = useState<ListCompaniesResponse | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED'
  >('ALL');
  const [legalFormFilter, setLegalFormFilter] = useState('ALL');
  const [page, setPage] = useState(1);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [details, setDetails] = useState<CompanyDetailsResponse | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const [formState, setFormState] = useState<FormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [revealedAccessCode, setRevealedAccessCode] = useState<{
    companyName: string;
    ifNumber: string;
    code: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Confirmations
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { type: 'SUSPEND'; company: AdminCompany }
    | { type: 'ACTIVATE'; company: AdminCompany }
    | { type: 'RESET_CODE'; company: AdminCompany }
    | { type: 'ARCHIVE'; company: AdminCompany }
    | { type: 'DELETE'; company: AdminCompany }
  >(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [customResetCode, setCustomResetCode] = useState('');
  const [driveConnected, setDriveConnected] = useState(false);

  // Debounced search
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadCompanies = useCallback(async () => {
    setLoadingList(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '10',
        status: statusFilter,
        legalForm: legalFormFilter,
      });
      if (searchQuery.trim()) {
        qs.set('search', searchQuery.trim());
      }
      const res = await apiRequest<ListCompaniesResponse>(
        `/api/admin/clients?${qs.toString()}`
      );
      setListData(res);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger la liste des entreprises.',
      });
    } finally {
      setLoadingList(false);
    }
  }, [page, statusFilter, legalFormFilter, searchQuery]);

  useEffect(() => {
    if (view === 'LIST') {
      void loadCompanies();
    }
  }, [view, loadCompanies]);

  const loadCompanyDetails = useCallback(async (id: number) => {
    setLoadingDetails(true);
    try {
      const [res, driveStatus] = await Promise.all([
        apiRequest<CompanyDetailsResponse>(`/api/admin/clients/${id}`),
        apiRequest<{ connected: boolean }>('/api/admin/google-drive/status').catch(
          () => ({ connected: false })
        ),
      ]);
      setDetails(res);
      setDriveConnected(Boolean(driveStatus.connected));
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible de charger la fiche de l'entreprise.",
      });
      setView('LIST');
    } finally {
      setLoadingDetails(false);
    }
  }, []);

  const openDetails = (id: number) => {
    setSelectedId(id);
    setRevealedAccessCode(null);
    setView('DETAIL');
    void loadCompanyDetails(id);
  };

  const openCreate = () => {
    setFormState(EMPTY_FORM);
    setFormError(null);
    setRevealedAccessCode(null);
    setView('CREATE');
  };

  const openEdit = (company: AdminCompany) => {
    setSelectedId(company.id);
    setFormState(companyToForm(company));
    setFormError(null);
    setView('EDIT');
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Clipboard fallback not critical
    }
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (formState.companyName.trim().length < 2) {
      setFormError('La raison sociale est requise (2 caractères minimum).');
      return;
    }
    if (formState.ifNumber.trim().length < 4) {
      setFormError(
        "L'Identifiant Fiscal (IF) doit contenir au moins 4 caractères."
      );
      return;
    }
    if (
      view === 'CREATE' &&
      formState.customAccessCode.trim().length > 0 &&
      formState.customAccessCode.trim().length < 8
    ) {
      setFormError(
        "Le code d'accès personnalisé doit contenir au moins 8 caractères."
      );
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        companyName: formState.companyName.trim(),
        legalForm: formState.legalForm,
        ifNumber: formState.ifNumber.trim(),
        iceNumber: formState.iceNumber.trim() || null,
        rcNumber: formState.rcNumber.trim() || null,
        cnssNumber: formState.cnssNumber.trim() || null,
        address: formState.address.trim() || null,
        city: formState.city.trim() || null,
        phone: formState.phone.trim() || null,
        email: formState.email.trim() || null,
        mainActivity: formState.mainActivity.trim() || null,
        taxRegime: formState.taxRegime || null,
        accountingNotes: formState.accountingNotes.trim() || null,
        status: formState.status,
        ...(view === 'CREATE' && formState.customAccessCode.trim()
          ? { customAccessCode: formState.customAccessCode.trim() }
          : {}),
      };

      if (view === 'CREATE') {
        const created = await apiRequest<{
          company: AdminCompany;
          generatedAccessCode: string;
        }>('/api/admin/clients', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setRevealedAccessCode({
          companyName: created.company.companyName,
          ifNumber: created.company.ifNumber,
          code: created.generatedAccessCode,
        });
        setNotice({
          type: 'success',
          message: `L'entreprise « ${created.company.companyName} » a été créée avec succès.`,
        });
        setSelectedId(created.company.id);
        setView('DETAIL');
        void loadCompanyDetails(created.company.id);
      } else if (view === 'EDIT' && selectedId) {
        const updated = await apiRequest<{ company: AdminCompany }>(
          `/api/admin/clients/${selectedId}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
        setNotice({
          type: 'success',
          message: `Les informations de « ${updated.company.companyName} » ont été mises à jour.`,
        });
        setView('DETAIL');
        void loadCompanyDetails(selectedId);
      }
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : "Erreur lors de l'enregistrement de l'entreprise."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const executeConfirmedAction = async (typedValue?: string) => {
    if (!confirmAction) return;
    setActionLoading(true);
    try {
      const { company } = confirmAction;
      if (confirmAction.type === 'SUSPEND' || confirmAction.type === 'ACTIVATE') {
        const nextStatus =
          confirmAction.type === 'SUSPEND' ? 'SUSPENDED' : 'ACTIVE';
        await apiRequest(`/api/admin/clients/${company.id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        });
        setNotice({
          type: 'success',
          message:
            nextStatus === 'SUSPENDED'
              ? `Le compte « ${company.companyName} » a été suspendu et ses sessions ont été révoquées.`
              : `Le compte « ${company.companyName} » a été réactivé.`,
        });
        if (view === 'DETAIL') {
          void loadCompanyDetails(company.id);
        } else {
          void loadCompanies();
        }
      } else if (confirmAction.type === 'RESET_CODE') {
        const res = await apiRequest<{
          generatedAccessCode: string;
          accessCodeUpdatedAt: string;
        }>(`/api/admin/clients/${company.id}/reset-access-code`, {
          method: 'POST',
          body: JSON.stringify(
            customResetCode.trim()
              ? { customAccessCode: customResetCode.trim() }
              : {}
          ),
        });
        setCustomResetCode('');
        setRevealedAccessCode({
          companyName: company.companyName,
          ifNumber: company.ifNumber,
          code: res.generatedAccessCode,
        });
        setNotice({
          type: 'success',
          message: `Nouveau code d'accès généré pour « ${company.companyName} ».`,
        });
        if (view === 'DETAIL') {
          void loadCompanyDetails(company.id);
        }
      } else if (confirmAction.type === 'ARCHIVE') {
        await apiRequest(`/api/admin/clients/${company.id}/archive`, {
          method: 'POST',
        });
        setNotice({
          type: 'success',
          message: `L'entreprise « ${company.companyName} » a été archivée.`,
        });
        if (view === 'DETAIL') {
          void loadCompanyDetails(company.id);
        } else {
          void loadCompanies();
        }
      } else if (confirmAction.type === 'DELETE') {
        await apiRequest(`/api/admin/clients/${company.id}`, {
          method: 'DELETE',
          body: JSON.stringify({ confirmIfNumber: typedValue || '' }),
        });
        setNotice({
          type: 'success',
          message: `Le dossier « ${company.companyName} » a été supprimé définitivement.`,
        });
        setSelectedId(null);
        setDetails(null);
        setView('LIST');
      }
      setConfirmAction(null);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "L'opération demandée n'a pas pu aboutir.",
      });
      setConfirmAction(null);
    } finally {
      setActionLoading(false);
    }
  };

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
            className="text-xs font-medium underline shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {revealedAccessCode && (
        <div className="bg-navy-900 text-slate-100 border border-gold-500/60 rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <p className="text-xs font-medium text-gold-400">
              Code d'accès généré — Affichage unique
            </p>
            <p className="text-sm font-medium text-white break-words">
              {revealedAccessCode.companyName} · IF{' '}
              <span className="font-mono">{revealedAccessCode.ifNumber}</span>
            </p>
            <p className="text-xs text-slate-300">
              Transmettez ce code au dirigeant de l'entreprise. Il est chiffré
              avec bcrypt et ne pourra plus être consulté en clair après
              fermeture.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
            <code className="px-3.5 py-2 rounded bg-navy-800 border border-navy-700 font-mono text-sm font-semibold text-gold-400 tracking-wide">
              {revealedAccessCode.code}
            </code>
            <button
              type="button"
              onClick={() => handleCopyCode(revealedAccessCode.code)}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-white text-navy-900 hover:bg-slate-100 whitespace-nowrap"
            >
              {copiedCode ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copié</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copier</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* VIEW 1: CLIENT LIST */}
      {view === 'LIST' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Clients & Entreprises
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Portefeuille multi-sociétés, identifiants fiscaux marocains et
                gestion des accès portail
              </p>
            </div>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 transition-colors whitespace-nowrap w-full sm:w-auto sm:self-auto"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Ajouter un client</span>
            </button>
          </div>

          {/* Search & Filters */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-full overflow-x-auto no-scrollbar sm:w-auto sm:flex-wrap self-start">
              {(
                [
                  {
                    id: 'ALL',
                    label: `Actifs & Suspendus (${listData?.counts.all ?? 0})`,
                  },
                  {
                    id: 'ACTIVE',
                    label: `Actifs (${listData?.counts.active ?? 0})`,
                  },
                  {
                    id: 'SUSPENDED',
                    label: `Suspendus (${listData?.counts.suspended ?? 0})`,
                  },
                  {
                    id: 'ARCHIVED',
                    label: `Archivés (${listData?.counts.archived ?? 0})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 min-h-[38px] sm:min-h-0 shrink-0 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white text-navy-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <select
                value={legalFormFilter}
                onChange={(e) => {
                  setLegalFormFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filtrer par forme juridique"
                className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-navy-900/20"
              >
                <option value="ALL">Toutes formes juridiques</option>
                {LEGAL_FORMS.map((lf) => (
                  <option key={lf} value={lf}>
                    {lf}
                  </option>
                ))}
              </select>

              <div className="relative w-full sm:w-72">
                <Search
                  className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Rechercher nom, IF, ICE ou RC..."
                  aria-label="Rechercher une entreprise"
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>
            </div>
          </div>

          {/* Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {loadingList && !listData ? (
              <div className="p-8 text-xs text-slate-500">
                Chargement des dossiers entreprises...
              </div>
            ) : !listData || listData.items.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-sm font-medium text-slate-900">
                  Aucune entreprise trouvée
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  {searchQuery ||
                  statusFilter !== 'ALL' ||
                  legalFormFilter !== 'ALL'
                    ? 'Aucun dossier ne correspond aux filtres appliqués.'
                    : 'Commencez par enregistrer votre première société cliente avec son Identifiant Fiscal.'}
                </p>
                {!searchQuery &&
                  statusFilter === 'ALL' &&
                  legalFormFilter === 'ALL' && (
                    <button
                      type="button"
                      onClick={openCreate}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Ajouter un client</span>
                    </button>
                  )}
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100 text-xs">
                  {listData.items.map((company) => (
                    <div key={company.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => openDetails(company.id)}
                            className="text-left font-semibold text-slate-900 hover:text-gold-600 transition-colors break-words"
                          >
                            {company.companyName}
                          </button>
                          <p className="text-slate-500 mt-0.5 truncate">
                            {company.legalForm}
                            {company.mainActivity ? ` · ${company.mainActivity}` : ''}
                          </p>
                        </div>
                        <div className="shrink-0">
                          {company.isArchived ? (
                            <span className="text-xs font-medium text-slate-500">
                              Archivé
                            </span>
                          ) : (
                            <StatusText status={company.status} />
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 border border-slate-100 rounded p-2.5">
                        <div>
                          <span className="text-slate-500 block">IF / ICE</span>
                          <span className="font-mono tabular-nums font-medium text-slate-900">
                            IF {company.ifNumber}
                          </span>
                          <span className="block font-mono tabular-nums text-slate-500 truncate">
                            {company.iceNumber ? `ICE ${company.iceNumber}` : 'ICE —'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">RC & Ville</span>
                          <span className="font-mono tabular-nums text-slate-800">
                            {company.rcNumber ? `RC ${company.rcNumber}` : '—'}
                          </span>
                          <span className="block text-slate-500 truncate">
                            {company.city || '—'}
                          </span>
                        </div>
                      </div>

                      {company.taxRegime && (
                        <p className="text-[11px] text-slate-600 truncate">
                          Régime : {company.taxRegime}
                        </p>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => openDetails(company.id)}
                          className="flex-1 px-3 py-2 min-h-[40px] rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 text-center"
                        >
                          Fiche & Accès
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(company)}
                          className="flex-1 px-3 py-2 min-h-[40px] rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 text-center"
                        >
                          Modifier
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                        <th className="py-3 px-5">Entreprise</th>
                        <th className="py-3 px-4">IF / ICE</th>
                        <th className="py-3 px-4">RC & Ville</th>
                        <th className="py-3 px-4">Régime fiscal</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {listData.items.map((company) => (
                        <tr key={company.id} className="hover:bg-slate-50/70">
                          <td className="py-3.5 px-5">
                            <button
                              type="button"
                              onClick={() => openDetails(company.id)}
                              className="text-left font-semibold text-slate-900 hover:text-gold-600 transition-colors"
                            >
                              {company.companyName}
                            </button>
                            <div className="text-slate-500 mt-0.5">
                              <span>{company.legalForm}</span>
                              {company.mainActivity && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  <span>{company.mainActivity}</span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono tabular-nums">
                            <div className="text-slate-900 font-medium">
                              IF {company.ifNumber}
                            </div>
                            <div className="text-slate-500 mt-0.5">
                              {company.iceNumber
                                ? `ICE ${company.iceNumber}`
                                : 'ICE —'}
                            </div>
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="font-mono tabular-nums text-slate-700">
                              {company.rcNumber ? `RC ${company.rcNumber}` : '—'}
                            </div>
                            <div className="text-slate-500 mt-0.5">
                              {company.city || '—'}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-slate-700 max-w-xs truncate">
                            {company.taxRegime || '—'}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            {company.isArchived ? (
                              <span className="text-xs font-medium text-slate-500">
                                Archivé
                              </span>
                            ) : (
                              <StatusText status={company.status} />
                            )}
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openDetails(company.id)}
                                className="px-2.5 py-1.5 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Fiche & Accès
                              </button>
                              <button
                                type="button"
                                onClick={() => openEdit(company)}
                                className="px-2.5 py-1.5 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Modifier
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Page {listData.page} sur {listData.totalPages} ·{' '}
                    {listData.total} entreprise
                    {listData.total > 1 ? 's' : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={listData.page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Précédent</span>
                    </button>
                    <button
                      type="button"
                      disabled={listData.page >= listData.totalPages}
                      onClick={() =>
                        setPage((p) => Math.min(listData.totalPages, p + 1))
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                    >
                      <span>Suivant</span>
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* VIEW 2 & 3: CREATE OR EDIT FORM */}
      {(view === 'CREATE' || view === 'EDIT') && (
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                view === 'EDIT' && selectedId
                  ? openDetails(selectedId)
                  : setView('LIST')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retour</span>
            </button>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {view === 'CREATE'
                  ? 'Ajouter un client (nouvelle entreprise)'
                  : `Modifier « ${formState.companyName} »`}
              </h2>
              <p className="text-xs text-slate-500">
                Renseignez les identifiants fiscaux marocains et les paramètres
                du dossier
              </p>
            </div>
          </div>

          <form
            onSubmit={handleFormSubmit}
            className="bg-white border border-slate-200 rounded-lg p-4 sm:p-8 space-y-6"
          >
            {formError && (
              <div
                role="alert"
                className="p-3.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800"
              >
                {formError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              <div className="lg:col-span-2">
                <label
                  htmlFor="f-companyName"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Raison sociale *
                </label>
                <input
                  id="f-companyName"
                  type="text"
                  required
                  value={formState.companyName}
                  onChange={(e) =>
                    setFormState({ ...formState, companyName: e.target.value })
                  }
                  placeholder="Ex. ATLAS NEGOCE SARL"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-legalForm"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Forme juridique *
                </label>
                <select
                  id="f-legalForm"
                  value={formState.legalForm}
                  onChange={(e) =>
                    setFormState({ ...formState, legalForm: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                >
                  {LEGAL_FORMS.map((lf) => (
                    <option key={lf} value={lf}>
                      {lf}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="f-ifNumber"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Identifiant Fiscal (IF) *
                </label>
                <input
                  id="f-ifNumber"
                  type="text"
                  required
                  value={formState.ifNumber}
                  onChange={(e) =>
                    setFormState({ ...formState, ifNumber: e.target.value })
                  }
                  placeholder="Ex. 45891234"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-iceNumber"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  ICE (15 chiffres au Maroc)
                </label>
                <input
                  id="f-iceNumber"
                  type="text"
                  value={formState.iceNumber}
                  onChange={(e) =>
                    setFormState({ ...formState, iceNumber: e.target.value })
                  }
                  placeholder="Ex. 001234567000089"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-rcNumber"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Registre de Commerce (RC)
                </label>
                <input
                  id="f-rcNumber"
                  type="text"
                  value={formState.rcNumber}
                  onChange={(e) =>
                    setFormState({ ...formState, rcNumber: e.target.value })
                  }
                  placeholder="Ex. 412890"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-cnssNumber"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Numéro CNSS
                </label>
                <input
                  id="f-cnssNumber"
                  type="text"
                  value={formState.cnssNumber}
                  onChange={(e) =>
                    setFormState({ ...formState, cnssNumber: e.target.value })
                  }
                  placeholder="Ex. 9876543"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-mainActivity"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Activité principale
                </label>
                <input
                  id="f-mainActivity"
                  type="text"
                  value={formState.mainActivity}
                  onChange={(e) =>
                    setFormState({ ...formState, mainActivity: e.target.value })
                  }
                  placeholder="Ex. Commerce de gros / Conseil IT"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-taxRegime"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Régime fiscal
                </label>
                <select
                  id="f-taxRegime"
                  value={formState.taxRegime}
                  onChange={(e) =>
                    setFormState({ ...formState, taxRegime: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                >
                  {TAX_REGIMES.map((tr) => (
                    <option key={tr} value={tr}>
                      {tr}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="f-address"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Adresse du siège social
                </label>
                <input
                  id="f-address"
                  type="text"
                  value={formState.address}
                  onChange={(e) =>
                    setFormState({ ...formState, address: e.target.value })
                  }
                  placeholder="Ex. 42 Boulevard d'Anfa, Quartier Gautier"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-city"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Ville
                </label>
                <input
                  id="f-city"
                  type="text"
                  value={formState.city}
                  onChange={(e) =>
                    setFormState({ ...formState, city: e.target.value })
                  }
                  placeholder="Ex. Casablanca"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-phone"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Téléphone
                </label>
                <input
                  id="f-phone"
                  type="text"
                  value={formState.phone}
                  onChange={(e) =>
                    setFormState({ ...formState, phone: e.target.value })
                  }
                  placeholder="+212 5 22 00 00 00"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-email"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Email de contact
                </label>
                <input
                  id="f-email"
                  type="email"
                  value={formState.email}
                  onChange={(e) =>
                    setFormState({ ...formState, email: e.target.value })
                  }
                  placeholder="direction@entreprise.ma"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>

              <div>
                <label
                  htmlFor="f-status"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Statut du compte
                </label>
                <select
                  id="f-status"
                  value={formState.status}
                  onChange={(e) =>
                    setFormState({
                      ...formState,
                      status: e.target.value as 'ACTIVE' | 'SUSPENDED',
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                >
                  <option value="ACTIVE">Actif</option>
                  <option value="SUSPENDED">Suspendu</option>
                </select>
              </div>

              {view === 'CREATE' && (
                <div className="md:col-span-2 lg:col-span-3">
                  <label
                    htmlFor="f-customAccessCode"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Code d'accès initial (optionnel — laissé vide pour
                    génération automatique sécurisée)
                  </label>
                  <input
                    id="f-customAccessCode"
                    type="text"
                    value={formState.customAccessCode}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        customAccessCode: e.target.value,
                      })
                    }
                    placeholder="Laisser vide pour générer un code SC-XXXX-XXXX"
                    className="w-full max-w-md px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                  />
                </div>
              )}

              <div className="md:col-span-2 lg:col-span-3">
                <label
                  htmlFor="f-accountingNotes"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Notes internes comptables (strictement réservées à
                  l'Administrateur — jamais visibles par le client)
                </label>
                <textarea
                  id="f-accountingNotes"
                  rows={3}
                  value={formState.accountingNotes}
                  onChange={(e) =>
                    setFormState({
                      ...formState,
                      accountingNotes: e.target.value,
                    })
                  }
                  placeholder="Observations fiscales, particularités du dossier, historique interne..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-slate-200 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 sm:gap-3">
              <button
                type="button"
                onClick={() =>
                  view === 'EDIT' && selectedId
                    ? openDetails(selectedId)
                    : setView('LIST')
                }
                className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 text-center"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-60 text-center"
              >
                {submitting
                  ? 'Enregistrement...'
                  : view === 'CREATE'
                  ? "Créer l'entreprise et générer l'accès"
                  : 'Enregistrer les modifications'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VIEW 4: DETAIL & ACCESS MANAGEMENT */}
      {view === 'DETAIL' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setView('LIST')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] sm:min-h-0 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Liste des clients</span>
              </button>
              {details && (
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{details.company.legalForm}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      IF {details.company.ifNumber}
                    </span>
                    <span aria-hidden="true">·</span>
                    {details.company.isArchived ? (
                      <span className="font-medium text-slate-600">Archivé</span>
                    ) : (
                      <StatusText status={details.company.status} />
                    )}
                  </div>
                  <h2 className="text-lg font-semibold text-slate-900 break-words">
                    {details.company.companyName}
                  </h2>
                </div>
              )}
            </div>

            {details && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openEdit(details.company)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 w-full sm:w-auto"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Modifier la fiche</span>
                </button>
              </div>
            )}
          </div>

          {loadingDetails || !details ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 sm:p-8 text-xs text-slate-500">
              Chargement de la fiche détaillée...
            </div>
          ) : (
            <div className="space-y-6">
              {/* Company Details */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Informations légales, fiscales et coordonnées
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    Créé le {formatDateCasablanca(details.company.createdAt)}
                  </span>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 p-4 sm:p-6 text-xs">
                  <div>
                    <dt className="text-slate-500">Identifiant Fiscal (IF)</dt>
                    <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                      {details.company.ifNumber}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">ICE</dt>
                    <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                      {details.company.iceNumber || 'Non renseigné'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Registre de Commerce (RC)</dt>
                    <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                      {details.company.rcNumber || 'Non renseigné'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Numéro CNSS</dt>
                    <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                      {details.company.cnssNumber || 'Non renseigné'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Régime fiscal</dt>
                    <dd className="mt-1 font-medium text-slate-900">
                      {details.company.taxRegime || 'Non renseigné'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Activité principale</dt>
                    <dd className="mt-1 font-medium text-slate-900">
                      {details.company.mainActivity || 'Non renseignée'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Ville</dt>
                    <dd className="mt-1 text-slate-800">
                      {details.company.city || 'Non renseignée'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Adresse</dt>
                    <dd className="mt-1 text-slate-800">
                      {details.company.address || 'Non renseignée'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Téléphone</dt>
                    <dd className="mt-1 font-mono tabular-nums text-slate-800">
                      {details.company.phone || 'Non renseigné'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Email</dt>
                    <dd className="mt-1 text-slate-800">
                      {details.company.email || 'Non renseigné'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Dernière connexion client</dt>
                    <dd className="mt-1 font-mono tabular-nums text-slate-800">
                      {formatDateTimeCasablanca(details.company.lastLoginAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Dossiers rattachés</dt>
                    <dd className="mt-1 font-mono tabular-nums text-slate-800">
                      {details.stats.documentsCount} docs GED ·{' '}
                      {details.stats.legalDocumentsCount ?? 0} actes juridiques ·{' '}
                      {details.stats.deadlinesCount} échéances ·{' '}
                      {details.stats.quotationsCount} devis
                    </dd>
                  </div>
                </dl>

                <div className="px-4 sm:px-6 py-4 bg-slate-50 border-t border-slate-200 text-xs">
                  <p className="font-medium text-slate-700">
                    Notes internes comptables (Admin uniquement — invisibles sur
                    le portail client)
                  </p>
                  <p className="mt-1 text-slate-600 whitespace-pre-wrap">
                    {details.company.accountingNotes ||
                      'Aucune note interne enregistrée.'}
                  </p>
                </div>
              </section>

              {/* Access Management */}
              <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Gestion des accès au portail entreprise
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Identifiant de connexion : IF{' '}
                      <span className="font-mono font-medium text-slate-700">
                        {details.company.ifNumber}
                      </span>{' '}
                      · Code d'accès chiffré (bcrypt) :{' '}
                      {details.company.hasAccessCode
                        ? `Configuré (mis à jour le ${formatDateTimeCasablanca(
                            details.company.accessCodeUpdatedAt
                          )})`
                        : 'Non configuré'}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                  <div className="space-y-2">
                    <label
                      htmlFor="reset-custom-code"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Code personnalisé optionnel pour réinitialisation (min. 8
                      caractères)
                    </label>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        id="reset-custom-code"
                        type="text"
                        value={customResetCode}
                        onChange={(e) => setCustomResetCode(e.target.value)}
                        placeholder="Laisser vide pour génération aléatoire"
                        className="flex-1 min-w-0 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            type: 'RESET_CODE',
                            company: details.company,
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Réinitialiser le code</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end justify-start md:justify-end gap-2">
                    {details.company.status === 'ACTIVE' &&
                    !details.company.isArchived ? (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            type: 'SUSPEND',
                            company: details.company,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 whitespace-nowrap"
                      >
                        <ShieldAlert
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        <span>Suspendre le compte</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            type: 'ACTIVATE',
                            company: details.company,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 whitespace-nowrap"
                      >
                        <ShieldCheck
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        <span>Réactiver le compte</span>
                      </button>
                    )}

                    {!details.company.isArchived && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            type: 'ARCHIVE',
                            company: details.company,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Archiver</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setConfirmAction({
                          type: 'DELETE',
                          company: details.company,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Supprimer</span>
                    </button>
                  </div>
                </div>
              </section>

              {/* Dossier juridique (Google Drive — Admin uniquement) */}
              <LegalDossierSection
                companyId={details.company.id}
                companyName={details.company.companyName}
                driveConnected={driveConnected}
                onDocumentsChanged={() => {
                  void loadCompanyDetails(details.company.id);
                }}
              />

              {/* Activity History */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 sm:px-6 py-4 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Historique d'activité de l'entreprise
                  </h3>
                </div>

                {details.activityHistory.length === 0 ? (
                  <div className="p-4 sm:p-6 text-xs text-slate-500">
                    Aucune activité enregistrée pour cette entreprise.
                  </div>
                ) : (
                  <>
                    <div className="md:hidden divide-y divide-slate-100 text-xs">
                      {details.activityHistory.map((log) => (
                        <div key={log.id} className="p-4 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              {formatAuditAction(log.action)}
                            </span>
                            <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                              {formatDateTimeCasablanca(log.created_at)}
                            </span>
                          </div>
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
                            <th className="py-3 px-6">Horodatage (Casablanca)</th>
                            <th className="py-3 px-4">Acteur</th>
                            <th className="py-3 px-4">Événement</th>
                            <th className="py-3 px-6 text-right">IP</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {details.activityHistory.map((log) => (
                            <tr key={log.id} className="hover:bg-slate-50/70">
                              <td className="py-3 px-6 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {formatDateTimeCasablanca(log.created_at)}
                              </td>
                              <td className="py-3 px-4 text-slate-700">
                                {log.actor_label}
                              </td>
                              <td className="py-3 px-4 text-slate-900">
                                {formatAuditAction(log.action)}
                              </td>
                              <td className="py-3 px-6 font-mono tabular-nums text-slate-500 text-right whitespace-nowrap">
                                {log.ip_address || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {/* Confirmation Dialogs */}
      <ConfirmDialog
        open={confirmAction?.type === 'SUSPEND'}
        title="Suspendre le compte entreprise ?"
        description={`L'entreprise « ${confirmAction?.company.companyName} » ne pourra plus accéder à son portail et toutes ses sessions actives seront immédiatement fermées.`}
        confirmLabel="Suspendre le compte"
        tone="amber"
        loading={actionLoading}
        onConfirm={() => executeConfirmedAction()}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'ACTIVATE'}
        title="Réactiver le compte entreprise ?"
        description={`L'entreprise « ${confirmAction?.company.companyName} » retrouvera l'accès en lecture seule à son portail avec son IF et son code d'accès.`}
        confirmLabel="Réactiver le compte"
        tone="navy"
        loading={actionLoading}
        onConfirm={() => executeConfirmedAction()}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'RESET_CODE'}
        title="Réinitialiser le code d'accès client ?"
        description={`Un nouveau code chiffré sera généré pour « ${confirmAction?.company.companyName} » et les sessions actives de ce client seront révoquées.`}
        confirmLabel="Générer le nouveau code"
        tone="navy"
        loading={actionLoading}
        onConfirm={() => executeConfirmedAction()}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'ARCHIVE'}
        title="Archiver cette entreprise ?"
        description={`L'archivage suspend l'accès client tout en conservant l'intégralité de l'historique comptable et des documents de « ${confirmAction?.company.companyName} ».`}
        confirmLabel="Archiver l'entreprise"
        tone="amber"
        loading={actionLoading}
        onConfirm={() => executeConfirmedAction()}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'DELETE'}
        title="Supprimer définitivement l'entreprise ?"
        description={`Action irréversible. La suppression définitive n'est autorisée que si aucun document, devis ou échéance n'est lié à « ${confirmAction?.company.companyName} ». Préférez l'archivage si vous souhaitez conserver les traces.`}
        confirmLabel="Supprimer définitivement"
        tone="danger"
        requireMatchValue={confirmAction?.company.ifNumber}
        requireMatchLabel={`Saisissez l'IF (${confirmAction?.company.ifNumber}) pour confirmer`}
        loading={actionLoading}
        onConfirm={(typed) => executeConfirmedAction(typed)}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
