import { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  FileText,
  CalendarClock,
  Shield,
  Download,
  Eye,
  Search,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { StatCard } from '../components/StatCard';
import { StatusText } from '../components/StatusBadge';
import { DocumentPreviewModal } from '../components/DocumentPreviewModal';
import {
  ClientDocumentsWorkspace,
  type ClientGedRubric,
} from '../components/ged/ClientDocumentsWorkspace';
import { ClientLegalDossierSection } from '../components/legal/ClientLegalDossierSection';
import {
  formatAuditAction,
  formatDateCasablanca,
  formatDateTimeCasablanca,
  formatFileSize,
  formatMad,
} from '../utils/format';

export type ClientTabId =
  | 'overview'
  | 'documents'
  | 'legal-dossier'
  | 'deadlines'
  | 'quotations'
  | 'invoices';

interface ClientDocumentItem {
  id: number;
  title: string;
  category: string;
  description: string | null;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
}

interface ClientDeadlineItem {
  id: number;
  title: string;
  taxCategory: string;
  description: string | null;
  dueDate: string;
  periodLabel: string | null;
  declaredAt: string | null;
  paidAt: string | null;
  status: string;
  isGlobal: boolean;
  linkedDocuments?: ClientDocumentItem[];
}

interface ClientQuotationItemDto {
  id: number;
  categoryName: string | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  unitPrice: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHt: number;
  lineTtc: number;
}

interface ClientQuotationDto {
  id: number;
  reference: string;
  status: string;
  issueDate: string;
  validUntil: string | null;
  discountPercent: number;
  discountAmount: number;
  subtotalHt: number;
  taxableBase: number;
  additionalFees: number;
  additionalFeesTvaRate: number;
  additionalFeesIsTvaExempt: boolean;
  additionalFeesLabel: string | null;
  tvaAmount: number;
  totalTtc: number;
  paymentTerms: string | null;
  conditions: string | null;
  notes: string | null;
  items?: ClientQuotationItemDto[];
}

interface ClientInvoiceItemDto {
  id: number;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  unitPrice: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHt: number;
  lineTtc: number;
}

interface ClientInvoicePaymentDto {
  id: number;
  receiptReference: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
  paymentReference: string | null;
}

interface ClientInvoiceDto {
  id: number;
  reference: string;
  status: string;
  paymentStatus: 'Non payée' | 'Partiellement payée' | 'Payée';
  paymentProgressPercent: number;
  issueDate: string;
  dueDate: string | null;
  discountPercent: number;
  discountAmount: number;
  subtotalHt: number;
  taxableBase: number;
  additionalFees: number;
  tvaAmount: number;
  totalTtc: number;
  amountPaid: number;
  remainingBalance: number;
  paymentTerms: string | null;
  observations: string | null;
  items?: ClientInvoiceItemDto[];
  payments?: ClientInvoicePaymentDto[];
}

interface ClientPaymentOverviewResponse {
  summary: {
    totalInvoiced: number;
    totalPaid: number;
    outstandingBalance: number;
    paymentProgressPercent: number;
    invoicesCount: number;
    unpaidInvoicesCount: number;
    partialInvoicesCount: number;
    paidInvoicesCount: number;
    overdueInvoicesCount: number;
    activePaymentsCount: number;
  };
  payments: Array<{
    id: number;
    receiptReference: string;
    invoiceId: number;
    invoiceReference: string;
    invoiceStatus: string;
    invoicePaymentStatus: 'Non payée' | 'Partiellement payée' | 'Payée';
    amount: number;
    paymentDate: string;
    paymentMethod: string;
    paymentReference: string | null;
    createdAt: string;
  }>;
}

interface ClientOverviewResponse {
  company: {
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
    status: string;
    createdAt: string;
    lastLoginAt: string | null;
  };
  stats: {
    documentsCount: number;
    upcomingDeadlinesCount: number;
    overdueDeadlinesCount: number;
  };
  documents: ClientDocumentItem[];
  deadlines: ClientDeadlineItem[];
  recentActivity: Array<{
    id: number;
    action: string;
    createdAt: string;
  }>;
}

const TAX_CATEGORIES = [
  'TVA',
  'IS',
  'IR',
  'RAS / Retenue à la source',
  'CNSS',
  'Paie et déclarations sociales',
  'Déclarations fiscales diverses',
  'Obligations juridiques et administratives',
  'Autres obligations personnalisées',
];

const DEADLINE_STATUSES = [
  'À venir',
  'À traiter',
  'En cours',
  'Déclarée',
  'Payée',
  'En retard',
  'Annulée',
];

export function ClientPortalPage({
  activeTab,
  onNavigateTab,
  initialDocumentRubric = 'documents',
  onUnreadNotificationsChange,
}: {
  activeTab: ClientTabId;
  onNavigateTab: (tab: ClientTabId) => void;
  initialDocumentRubric?: ClientGedRubric;
  onUnreadNotificationsChange?: (count: number) => void;
}) {
  const [overview, setOverview] = useState<ClientOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Preview doc for linked documents in Deadlines tab
  const [previewDoc, setPreviewDoc] = useState<ClientDocumentItem | null>(null);

  // Deadlines tab state
  const [deadlines, setDeadlines] = useState<ClientDeadlineItem[]>([]);
  const [loadingDeadlines, setLoadingDeadlines] = useState(false);
  const [dlSearch, setDlSearch] = useState('');
  const [dlCategory, setDlCategory] = useState('ALL');
  const [dlStatus, setDlStatus] = useState('ALL');
  const [dlMonth, setDlMonth] = useState('');

  // Quotations tab state
  const [quotations, setQuotations] = useState<ClientQuotationDto[]>([]);
  const [loadingQuotations, setLoadingQuotations] = useState(false);
  const [quoteSearch, setQuoteSearch] = useState('');
  const [quoteStatus, setQuoteStatus] = useState('ALL');
  const [selectedQuote, setSelectedQuote] =
    useState<ClientQuotationDto | null>(null);
  const [previewQuote, setPreviewQuote] = useState<{
    id: number;
    reference: string;
  } | null>(null);

  // Invoices tab state
  const [invoices, setInvoices] = useState<ClientInvoiceDto[]>([]);
  const [paymentOverview, setPaymentOverview] =
    useState<ClientPaymentOverviewResponse | null>(null);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [invSearch, setInvSearch] = useState('');
  const [invStatus, setInvStatus] = useState('ALL');
  const [invPaymentStatus, setInvPaymentStatus] = useState('ALL');
  const [selectedInvoice, setSelectedInvoice] =
    useState<ClientInvoiceDto | null>(null);
  const [previewInvoicePdf, setPreviewInvoicePdf] = useState<{
    title: string;
    filename: string;
    url: string;
  } | null>(null);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setError(null);
    try {
      const res = await apiRequest<ClientOverviewResponse>(
        '/api/client/overview'
      );
      setOverview(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les données de votre entreprise.'
      );
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  const loadClientDeadlines = useCallback(async () => {
    setLoadingDeadlines(true);
    try {
      const qs = new URLSearchParams();
      if (dlCategory !== 'ALL') qs.set('category', dlCategory);
      if (dlStatus !== 'ALL') qs.set('status', dlStatus);
      if (dlMonth) qs.set('month', dlMonth);
      if (dlSearch.trim()) qs.set('search', dlSearch.trim());

      const res = await apiRequest<{ items: ClientDeadlineItem[] }>(
        `/api/client/deadlines?${qs.toString()}`
      );
      setDeadlines(res.items);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger vos échéances fiscales.'
      );
    } finally {
      setLoadingDeadlines(false);
    }
  }, [dlCategory, dlStatus, dlMonth, dlSearch]);

  const loadClientQuotations = useCallback(async () => {
    setLoadingQuotations(true);
    try {
      const qs = new URLSearchParams({ pageSize: '50' });
      if (quoteStatus !== 'ALL') qs.set('status', quoteStatus);
      if (quoteSearch.trim()) qs.set('search', quoteSearch.trim());

      const res = await apiRequest<{ items: ClientQuotationDto[] }>(
        `/api/client/quotations?${qs.toString()}`
      );
      setQuotations(res.items);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger vos devis.'
      );
    } finally {
      setLoadingQuotations(false);
    }
  }, [quoteStatus, quoteSearch]);

  const openClientQuotationDetail = async (id: number) => {
    try {
      const res = await apiRequest<{ quotation: ClientQuotationDto }>(
        `/api/client/quotations/${id}`
      );
      setSelectedQuote(res.quotation);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger le détail du devis.'
      );
    }
  };

  const loadClientInvoices = useCallback(async () => {
    setLoadingInvoices(true);
    try {
      const qs = new URLSearchParams();
      if (invStatus !== 'ALL') qs.set('status', invStatus);
      if (invPaymentStatus !== 'ALL') qs.set('paymentStatus', invPaymentStatus);
      if (invSearch.trim()) qs.set('search', invSearch.trim());
      const [invRes, ovRes] = await Promise.all([
        apiRequest<{ items: ClientInvoiceDto[] }>(
          `/api/client/invoices?${qs.toString()}`
        ),
        apiRequest<ClientPaymentOverviewResponse>(
          '/api/client/payments/overview'
        ),
      ]);
      setInvoices(invRes.items);
      setPaymentOverview(ovRes);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger vos factures.'
      );
    } finally {
      setLoadingInvoices(false);
    }
  }, [invStatus, invPaymentStatus, invSearch]);

  const openClientInvoiceDetail = async (id: number) => {
    try {
      const res = await apiRequest<{ invoice: ClientInvoiceDto }>(
        `/api/client/invoices/${id}`
      );
      setSelectedInvoice(res.invoice);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger le détail de la facture.'
      );
    }
  };

  useEffect(() => {
    if (activeTab === 'overview') {
      void loadOverview();
    } else if (activeTab === 'deadlines') {
      void loadClientDeadlines();
    } else if (activeTab === 'quotations') {
      void loadClientQuotations();
    } else if (activeTab === 'invoices') {
      void loadClientInvoices();
    }
  }, [
    activeTab,
    loadOverview,
    loadClientDeadlines,
    loadClientQuotations,
    loadClientInvoices,
  ]);

  // Tab: Mes documents (Phase 8 GED Workspace)
  if (activeTab === 'documents') {
    return (
      <ClientDocumentsWorkspace
        initialRubric={initialDocumentRubric}
        onUnreadCountChange={onUnreadNotificationsChange}
      />
    );
  }

  // Tab: Dossier juridique (company-isolated Google Drive legal documents)
  if (activeTab === 'legal-dossier') {
    return <ClientLegalDossierSection />;
  }

  // Tab: Mes échéances fiscales
  if (activeTab === 'deadlines') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Mes échéances fiscales
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Échéances globales et obligations assignées à votre société ·
              Lecture seule
            </p>
          </div>
          <button
            type="button"
            onClick={loadClientDeadlines}
            disabled={loadingDeadlines}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 self-start sm:self-auto"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingDeadlines ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Actualiser</span>
          </button>
        </div>

        {/* Filters */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={dlSearch}
              onChange={(e) => setDlSearch(e.target.value)}
              placeholder="Rechercher une échéance..."
              aria-label="Rechercher mes échéances"
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>

          <select
            value={dlCategory}
            onChange={(e) => setDlCategory(e.target.value)}
            aria-label="Filtrer par catégorie fiscale"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Toutes catégories</option>
            {TAX_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={dlStatus}
            onChange={(e) => setDlStatus(e.target.value)}
            aria-label="Filtrer par statut"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts</option>
            {DEADLINE_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <input
            type="month"
            value={dlMonth}
            onChange={(e) => setDlMonth(e.target.value)}
            aria-label="Filtrer par mois"
            className="min-h-[42px] sm:min-h-0 px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
          />
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loadingDeadlines && deadlines.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              Chargement des échéances fiscales...
            </div>
          ) : deadlines.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucune échéance fiscale enregistrée pour les critères sélectionnés.
            </div>
          ) : (
            <>
              {/* Mobile Deadline Cards */}
              <div className="md:hidden divide-y divide-slate-100 text-xs">
                {deadlines.map((dl) => (
                  <div key={dl.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">{dl.title}</p>
                        <p className="text-slate-500 mt-0.5">
                          {dl.taxCategory} ·{' '}
                          {dl.periodLabel
                            ? `${dl.periodLabel} · `
                            : ''}
                          {dl.isGlobal ? 'Obligation générale' : 'Dossier société'}
                        </p>
                      </div>
                      <div className="shrink-0">
                        <StatusText status={dl.status} />
                      </div>
                    </div>
                    {dl.description && (
                      <p className="text-slate-600">{dl.description}</p>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-slate-700 bg-slate-50 border border-slate-100 rounded p-2.5">
                      <span>Échéance : {formatDateCasablanca(dl.dueDate)}</span>
                      {dl.declaredAt && (
                        <span>Déclarée : {formatDateCasablanca(dl.declaredAt)}</span>
                      )}
                      {dl.paidAt && (
                        <span>Payée : {formatDateCasablanca(dl.paidAt)}</span>
                      )}
                    </div>
                    {dl.linkedDocuments && dl.linkedDocuments.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {dl.linkedDocuments.slice(0, 2).map((doc) => (
                          <div
                            key={doc.id}
                            className="flex items-center justify-between gap-2 border border-slate-200 rounded px-2.5 py-1.5"
                          >
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              className="text-navy-900 hover:underline truncate text-left flex-1 min-w-0"
                            >
                              {doc.title}
                            </button>
                            <a
                              href={`/api/client/documents/${doc.id}/download`}
                              download={doc.originalFilename}
                              className="p-1.5 text-slate-600 hover:text-navy-900 shrink-0"
                              title="Télécharger"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            </a>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Desktop Deadlines Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-5">Obligation & Période</th>
                      <th className="py-3 px-4">Catégorie</th>
                      <th className="py-3 px-4">Date limite</th>
                      <th className="py-3 px-4">Déclaration / Paiement</th>
                      <th className="py-3 px-4">Documents liés</th>
                      <th className="py-3 px-5 text-right">Statut</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {deadlines.map((dl) => (
                      <tr key={dl.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-5">
                          <p className="font-semibold text-slate-900">
                            {dl.title}
                          </p>
                          {dl.periodLabel && (
                            <p className="text-slate-600 mt-0.5 font-medium">
                              {dl.periodLabel} ·{' '}
                              {dl.isGlobal
                                ? 'Obligation générale'
                                : 'Dossier société'}
                            </p>
                          )}
                          {!dl.periodLabel && (
                            <p className="text-slate-500 mt-0.5">
                              {dl.isGlobal
                                ? 'Obligation générale'
                                : 'Dossier société'}
                            </p>
                          )}
                          {dl.description && (
                            <p className="text-slate-500 mt-0.5">
                              {dl.description}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                          {dl.taxCategory}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                          {formatDateCasablanca(dl.dueDate)}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {dl.declaredAt || dl.paidAt ? (
                            <div className="space-y-0.5">
                              {dl.declaredAt && (
                                <p>Déclarée : {formatDateCasablanca(dl.declaredAt)}</p>
                              )}
                              {dl.paidAt && (
                                <p>Payée : {formatDateCasablanca(dl.paidAt)}</p>
                              )}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {dl.linkedDocuments && dl.linkedDocuments.length > 0 ? (
                            <div className="space-y-1">
                              {dl.linkedDocuments.slice(0, 2).map((doc) => (
                                <div
                                  key={doc.id}
                                  className="flex items-center gap-2"
                                >
                                  <button
                                    type="button"
                                    onClick={() => setPreviewDoc(doc)}
                                    className="text-navy-900 hover:underline truncate max-w-[160px]"
                                  >
                                    {doc.title}
                                  </button>
                                  <a
                                    href={`/api/client/documents/${doc.id}/download`}
                                    download={doc.originalFilename}
                                    className="text-slate-500 hover:text-navy-900"
                                    title="Télécharger"
                                  >
                                    <Download
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                  </a>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-400">Aucun</span>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <StatusText status={dl.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <DocumentPreviewModal
          open={Boolean(previewDoc)}
          title={previewDoc?.title || ''}
          filename={previewDoc?.originalFilename || ''}
          mimeType={previewDoc?.mimeType || ''}
          downloadUrl={
            previewDoc ? `/api/client/documents/${previewDoc.id}/download` : ''
          }
          onClose={() => setPreviewDoc(null)}
        />
      </div>
    );
  }

  // Tab: Mes devis
  if (activeTab === 'quotations') {
    if (selectedQuote) {
      return (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedQuote(null)}
                className="min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 print:hidden"
              >
                Retour à mes devis
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {selectedQuote.reference}
                  </span>
                  <span aria-hidden="true">·</span>
                  <StatusText status={selectedQuote.status} />
                </div>
                <h2 className="text-base sm:text-lg font-semibold text-slate-900">
                  Détail du devis · Lecture seule
                </h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <button
                type="button"
                onClick={() =>
                  setPreviewQuote({
                    id: selectedQuote.id,
                    reference: selectedQuote.reference,
                  })
                }
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Aperçu PDF</span>
              </button>
              <a
                href={`/api/client/quotations/${selectedQuote.id}/pdf`}
                download={`${selectedQuote.reference}.pdf`}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Télécharger PDF</span>
              </a>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-6 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs print-avoid-break">
            <div>
              <p className="text-slate-500">Date d'émission</p>
              <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                {formatDateCasablanca(selectedQuote.issueDate)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Valable jusqu'au</p>
              <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                {formatDateCasablanca(selectedQuote.validUntil)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Montant total TTC</p>
              <p className="mt-1 font-mono tabular-nums font-semibold text-base text-navy-900">
                {formatMad(selectedQuote.totalTtc)}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden print:overflow-visible">
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Prestation</th>
                    <th className="py-3 px-4 text-right">Qté</th>
                    <th className="py-3 px-4 text-right">P.U. HT</th>
                    <th className="py-3 px-4 text-right">Remise</th>
                    <th className="py-3 px-4 text-right">TVA</th>
                    <th className="py-3 px-5 text-right">Total HT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {(selectedQuote.items || []).map((it) => (
                    <tr key={it.id}>
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {it.label}
                        </p>
                        {it.description && (
                          <p className="text-slate-500 mt-0.5">
                            {it.description}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {it.quantity} {it.unitLabel}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatMad(it.unitPrice)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {it.discountPercent > 0 ? `${it.discountPercent}%` : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {it.isTvaExempt ? 'Exonéré' : `${it.tvaRate}%`}
                      </td>
                      <td className="py-3.5 px-5 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                        {formatMad(it.lineHt)}
                      </td>
                    </tr>
                  ))}
                  {selectedQuote.additionalFees > 0 && (
                    <tr className="bg-slate-50/50">
                      <td className="py-3 px-5 font-medium text-slate-900">
                        {selectedQuote.additionalFeesLabel ||
                          'Frais additionnels'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono">1</td>
                      <td className="py-3 px-4 text-right font-mono">
                        {formatMad(selectedQuote.additionalFees)}
                      </td>
                      <td className="py-3 px-4 text-right">—</td>
                      <td className="py-3 px-4 text-right font-mono">
                        {selectedQuote.additionalFeesIsTvaExempt
                          ? 'Exonéré'
                          : `${selectedQuote.additionalFeesTvaRate}%`}
                      </td>
                      <td className="py-3 px-5 text-right font-mono font-semibold">
                        {formatMad(selectedQuote.additionalFees)}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-6 space-y-3 print-avoid-break">
              {selectedQuote.paymentTerms && (
                <div>
                  <h4 className="font-semibold text-slate-900">
                    Modalités de règlement
                  </h4>
                  <p className="text-slate-600 mt-1">
                    {selectedQuote.paymentTerms}
                  </p>
                </div>
              )}
              {selectedQuote.notes && (
                <div>
                  <h4 className="font-semibold text-slate-900">Notes</h4>
                  <p className="text-slate-600 mt-1">{selectedQuote.notes}</p>
                </div>
              )}
              {selectedQuote.conditions && (
                <div>
                  <h4 className="font-semibold text-slate-900">
                    Conditions particulières
                  </h4>
                  <p className="text-slate-600 mt-1">
                    {selectedQuote.conditions}
                  </p>
                </div>
              )}
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-2 print-avoid-break">
              <div className="flex justify-between">
                <span className="text-slate-600">Total HT brut</span>
                <span className="font-mono tabular-nums">
                  {formatMad(selectedQuote.subtotalHt)}
                </span>
              </div>
              {selectedQuote.discountAmount > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-600">Remises</span>
                  <span className="font-mono tabular-nums">
                    - {formatMad(selectedQuote.discountAmount)}
                  </span>
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-slate-100 font-medium">
                <span>Base imposable HT</span>
                <span className="font-mono tabular-nums">
                  {formatMad(selectedQuote.taxableBase)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Total TVA</span>
                <span className="font-mono tabular-nums">
                  {formatMad(selectedQuote.tvaAmount)}
                </span>
              </div>
              <div className="flex justify-between pt-3 border-t border-slate-200 text-sm font-semibold text-navy-900">
                <span>Total TTC</span>
                <span className="font-mono tabular-nums">
                  {formatMad(selectedQuote.totalTtc)}
                </span>
              </div>
            </div>
          </div>

          <DocumentPreviewModal
            open={Boolean(previewQuote)}
            title={previewQuote ? `Devis ${previewQuote.reference}` : ''}
            filename={previewQuote ? `${previewQuote.reference}.pdf` : ''}
            mimeType="application/pdf"
            downloadUrl={
              previewQuote ? `/api/client/quotations/${previewQuote.id}/pdf` : ''
            }
            onClose={() => setPreviewQuote(null)}
          />
        </div>
      );
    }

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Mes devis</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Consultation et téléchargement PDF de vos devis · Lecture seule
            </p>
          </div>
          <button
            type="button"
            onClick={loadClientQuotations}
            disabled={loadingQuotations}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 self-start sm:self-auto"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingQuotations ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Actualiser</span>
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="relative">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={quoteSearch}
              onChange={(e) => setQuoteSearch(e.target.value)}
              placeholder="Rechercher par numéro de devis..."
              aria-label="Rechercher mes devis"
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>
          <select
            value={quoteStatus}
            onChange={(e) => setQuoteStatus(e.target.value)}
            aria-label="Filtrer par statut"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts</option>
            {['Brouillon', 'Envoyé', 'Accepté', 'Refusé', 'Expiré'].map(
              (st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              )
            )}
          </select>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loadingQuotations && quotations.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              Chargement de vos devis...
            </div>
          ) : quotations.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucun devis disponible pour votre entreprise.
            </div>
          ) : (
            <>
              {/* Mobile Quotations Cards */}
              <div className="md:hidden divide-y divide-slate-100 text-xs">
                {quotations.map((q) => (
                  <div key={q.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => openClientQuotationDetail(q.id)}
                          className="font-mono font-semibold text-navy-900 hover:underline"
                        >
                          {q.reference}
                        </button>
                        <p className="font-mono text-slate-500 mt-0.5">
                          Émis {formatDateCasablanca(q.issueDate)}
                          {q.validUntil ? ` · Valide ${formatDateCasablanca(q.validUntil)}` : ''}
                        </p>
                      </div>
                      <StatusText status={q.status} />
                    </div>
                    <p className="font-mono font-semibold text-sm text-slate-900">
                      {formatMad(q.totalTtc)} TTC
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openClientQuotationDetail(q.id)}
                        className="min-h-[40px] px-3 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        Détail
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewQuote({
                            id: q.id,
                            reference: q.reference,
                          })
                        }
                        className="inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Aperçu</span>
                      </button>
                      <a
                        href={`/api/client/quotations/${q.id}/pdf`}
                        download={`${q.reference}.pdf`}
                        className="inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>PDF</span>
                      </a>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Quotations Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-5">Numéro</th>
                      <th className="py-3 px-4">Date d'émission</th>
                      <th className="py-3 px-4">Validité</th>
                      <th className="py-3 px-4 text-right">Montant TTC</th>
                      <th className="py-3 px-4">Statut</th>
                      <th className="py-3 px-5 text-right">Consultation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {quotations.map((q) => (
                      <tr key={q.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-5 font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openClientQuotationDetail(q.id)}
                            className="hover:underline"
                          >
                            {q.reference}
                          </button>
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatDateCasablanca(q.issueDate)}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {formatDateCasablanca(q.validUntil)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                          {formatMad(q.totalTtc)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <StatusText status={q.status} />
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openClientQuotationDetail(q.id)}
                              className="px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              Détail
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewQuote({
                                  id: q.id,
                                  reference: q.reference,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Aperçu</span>
                            </button>
                            <a
                              href={`/api/client/quotations/${q.id}/pdf`}
                              download={`${q.reference}.pdf`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>PDF</span>
                            </a>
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

        <DocumentPreviewModal
          open={Boolean(previewQuote)}
          title={previewQuote ? `Devis ${previewQuote.reference}` : ''}
          filename={previewQuote ? `${previewQuote.reference}.pdf` : ''}
          mimeType="application/pdf"
          downloadUrl={
            previewQuote ? `/api/client/quotations/${previewQuote.id}/pdf` : ''
          }
          onClose={() => setPreviewQuote(null)}
        />
      </div>
    );
  }

  // Tab: Mes factures (strictly read-only & isolated)
  if (activeTab === 'invoices') {
    if (selectedInvoice) {
      return (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                className="min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 print:hidden"
              >
                Retour à mes factures
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {selectedInvoice.reference}
                  </span>
                  <span aria-hidden="true">·</span>
                  <StatusText status={selectedInvoice.status} />
                </div>
                <h2 className="text-base sm:text-lg font-semibold text-slate-900">
                  Détail de la facture · Lecture seule
                </h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <button
                type="button"
                onClick={() =>
                  setPreviewInvoicePdf({
                    title: `Facture ${selectedInvoice.reference}`,
                    filename: `${selectedInvoice.reference}.pdf`,
                    url: `/api/client/invoices/${selectedInvoice.id}/pdf`,
                  })
                }
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Aperçu PDF</span>
              </button>
              <a
                href={`/api/client/invoices/${selectedInvoice.id}/pdf`}
                download={`${selectedInvoice.reference}.pdf`}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Télécharger Facture PDF</span>
              </a>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-6 grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs print-avoid-break">
            <div>
              <p className="text-slate-500">Date d'émission</p>
              <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                {formatDateCasablanca(selectedInvoice.issueDate)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Échéance</p>
              <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                {formatDateCasablanca(selectedInvoice.dueDate)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Total TTC / Payé</p>
              <p className="mt-1 font-mono tabular-nums font-semibold text-slate-900">
                {formatMad(selectedInvoice.totalTtc)} · Payé :{' '}
                {formatMad(selectedInvoice.amountPaid)}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      selectedInvoice.paymentProgressPercent === 100
                        ? 'bg-emerald-600'
                        : 'bg-navy-900'
                    }`}
                    style={{
                      width: `${selectedInvoice.paymentProgressPercent}%`,
                    }}
                  />
                </div>
                <span className="font-mono text-slate-600">
                  {selectedInvoice.paymentProgressPercent}%
                </span>
              </div>
            </div>
            <div>
              <p className="text-slate-500">Reste à payer</p>
              <p className="mt-1 font-mono tabular-nums font-semibold text-base text-navy-900">
                {formatMad(selectedInvoice.remainingBalance)}
              </p>
              <p className="mt-1">
                <StatusText
                  status={
                    selectedInvoice.status === 'Annulée'
                      ? 'Annulée'
                      : selectedInvoice.paymentStatus
                  }
                />
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden print:overflow-visible">
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                    <th className="py-3 px-5">Prestation</th>
                    <th className="py-3 px-4 text-right">Qté</th>
                    <th className="py-3 px-4 text-right">P.U. HT</th>
                    <th className="py-3 px-4 text-right">TVA</th>
                    <th className="py-3 px-5 text-right">Total HT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(selectedInvoice.items || []).map((it) => (
                    <tr key={it.id}>
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">{it.label}</p>
                        {it.description && (
                          <p className="text-slate-500 mt-0.5">{it.description}</p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        {it.quantity} {it.unitLabel}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        {formatMad(it.unitPrice)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        {it.isTvaExempt ? 'Exonéré' : `${it.tvaRate}%`}
                      </td>
                      <td className="py-3.5 px-5 text-right font-mono tabular-nums font-semibold">
                        {formatMad(it.lineHt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">
              Mes paiements et reçus PDF
            </h3>
            {(selectedInvoice.payments || []).length === 0 ? (
              <p className="text-slate-500">
                Aucun paiement enregistré pour cette facture à ce jour.
              </p>
            ) : (
              <div className="space-y-2">
                {selectedInvoice.payments!.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-slate-200 rounded p-3 print-avoid-break"
                  >
                    <div>
                      <p className="font-mono font-semibold text-navy-900">
                        Reçu {p.receiptReference} · {p.paymentMethod}
                      </p>
                      <p className="text-slate-500 mt-0.5">
                        Date : {formatDateCasablanca(p.paymentDate)}
                        {p.paymentReference ? ` · Réf. ${p.paymentReference}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                      <span className="font-mono tabular-nums font-semibold text-emerald-700 mr-auto sm:mr-0">
                        {formatMad(p.amount)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewInvoicePdf({
                            title: `Reçu ${p.receiptReference}`,
                            filename: `${p.receiptReference}.pdf`,
                            url: `/api/client/payments/${p.id}/receipt-pdf`,
                          })
                        }
                        className="inline-flex items-center gap-1 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 print:hidden"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Aperçu reçu</span>
                      </button>
                      <a
                        href={`/api/client/payments/${p.id}/receipt-pdf`}
                        download={`${p.receiptReference}.pdf`}
                        className="inline-flex items-center gap-1 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800 print:hidden"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reçu PDF</span>
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <DocumentPreviewModal
            open={Boolean(previewInvoicePdf)}
            title={previewInvoicePdf?.title || ''}
            filename={previewInvoicePdf?.filename || ''}
            mimeType="application/pdf"
            downloadUrl={previewInvoicePdf?.url || ''}
            onClose={() => setPreviewInvoicePdf(null)}
          />
        </div>
      );
    }

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Mes factures et suivi des règlements
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Consultation en lecture seule de vos factures, paiements et reçus PDF
            </p>
          </div>
          <button
            type="button"
            onClick={loadClientInvoices}
            disabled={loadingInvoices}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 self-start sm:self-auto"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingInvoices ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Actualiser</span>
          </button>
        </div>

        {/* Client Financial Summary */}
        {paymentOverview && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <StatCard
                label="Total facturé TTC"
                value={formatMad(paymentOverview.summary.totalInvoiced)}
                detail={`${paymentOverview.summary.invoicesCount} facture(s) émise(s)`}
              />
              <StatCard
                label="Total payé"
                value={formatMad(paymentOverview.summary.totalPaid)}
                detail={`${paymentOverview.summary.activePaymentsCount} règlement(s) reçu(s)`}
                tone="gold"
              />
              <StatCard
                label="Solde restant dû"
                value={formatMad(paymentOverview.summary.outstandingBalance)}
                detail={`${paymentOverview.summary.unpaidInvoicesCount} impayée(s) · ${paymentOverview.summary.partialInvoicesCount} partielle(s)`}
                tone={
                  paymentOverview.summary.outstandingBalance > 0
                    ? 'danger'
                    : 'neutral'
                }
              />
              <StatCard
                label="Progression des règlements"
                value={`${paymentOverview.summary.paymentProgressPercent} %`}
                detail={`${paymentOverview.summary.paidInvoicesCount} facture(s) intégralement réglée(s)`}
              />
            </div>

            <div className="bg-white border border-slate-200 rounded-lg px-5 py-3.5">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-medium text-slate-700">
                  Avancement global des règlements
                </span>
                <span className="font-mono font-semibold text-navy-900">
                  {formatMad(paymentOverview.summary.totalPaid)} /{' '}
                  {formatMad(paymentOverview.summary.totalInvoiced)} (
                  {paymentOverview.summary.paymentProgressPercent} %)
                </span>
              </div>
              <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    paymentOverview.summary.paymentProgressPercent === 100
                      ? 'bg-emerald-600'
                      : 'bg-navy-900'
                  }`}
                  style={{
                    width: `${paymentOverview.summary.paymentProgressPercent}%`,
                  }}
                />
              </div>
            </div>
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="relative">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={invSearch}
              onChange={(e) => setInvSearch(e.target.value)}
              placeholder="Rechercher par numéro de facture..."
              aria-label="Rechercher mes factures"
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>
          <select
            value={invPaymentStatus}
            onChange={(e) => setInvPaymentStatus(e.target.value)}
            aria-label="Filtrer par statut de règlement"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts de règlement</option>
            <option value="Non payée">Non payée</option>
            <option value="Partiellement payée">Partiellement payée</option>
            <option value="Payée">Payée</option>
          </select>
          <select
            value={invStatus}
            onChange={(e) => setInvStatus(e.target.value)}
            aria-label="Filtrer par statut de facture"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts facture</option>
            {[
              'Émise',
              'Envoyée',
              'Partiellement payée',
              'Payée',
              'En retard',
              'Annulée',
            ].map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loadingInvoices && invoices.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              Chargement de vos factures...
            </div>
          ) : invoices.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucune facture disponible pour votre entreprise.
            </div>
          ) : (
            <>
              {/* Mobile Client Invoices Cards */}
              <div className="md:hidden divide-y divide-slate-100 text-xs">
                {invoices.map((inv) => (
                  <div key={inv.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => openClientInvoiceDetail(inv.id)}
                          className="font-mono font-semibold text-navy-900 hover:underline"
                        >
                          {inv.reference}
                        </button>
                        <p className="font-mono text-slate-500 mt-0.5">
                          {formatDateCasablanca(inv.issueDate)}
                          {inv.dueDate ? ` · Éch. ${formatDateCasablanca(inv.dueDate)}` : ''}
                        </p>
                      </div>
                      <StatusText
                        status={
                          inv.status === 'Annulée'
                            ? 'Annulée'
                            : inv.paymentStatus || inv.status
                        }
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2 bg-slate-50 border border-slate-100 rounded p-2.5">
                      <div>
                        <p className="text-[11px] text-slate-500">Montant</p>
                        <p className="font-mono font-semibold text-slate-900">
                          {formatMad(inv.totalTtc)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500">Payé</p>
                        <p className="font-mono font-medium text-emerald-700">
                          {formatMad(inv.amountPaid)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500">Reste dû</p>
                        <p className="font-mono font-semibold text-navy-900">
                          {formatMad(inv.remainingBalance)}
                        </p>
                      </div>
                    </div>

                    {inv.status !== 'Annulée' && (
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              inv.paymentProgressPercent === 100
                                ? 'bg-emerald-600'
                                : 'bg-navy-900'
                            }`}
                            style={{ width: `${inv.paymentProgressPercent}%` }}
                          />
                        </div>
                        <span className="font-mono text-slate-600">
                          {inv.paymentProgressPercent}%
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openClientInvoiceDetail(inv.id)}
                        className="flex-1 min-h-[40px] px-3 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 font-medium"
                      >
                        Détail & Reçus
                      </button>
                      <a
                        href={`/api/client/invoices/${inv.id}/pdf`}
                        download={`${inv.reference}.pdf`}
                        className="inline-flex items-center justify-center gap-1 min-h-[40px] px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800 font-medium"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>PDF</span>
                      </a>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Client Invoices Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                      <th className="py-3 px-5">Numéro</th>
                      <th className="py-3 px-4">Date / Échéance</th>
                      <th className="py-3 px-4 text-right">Montant TTC</th>
                      <th className="py-3 px-4 text-right">Payé</th>
                      <th className="py-3 px-4 text-right">Reste à payer</th>
                      <th className="py-3 px-4">Règlement</th>
                      <th className="py-3 px-5 text-right">Consultation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-5 font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openClientInvoiceDetail(inv.id)}
                            className="hover:underline"
                          >
                            {inv.reference}
                          </button>
                          {(inv.payments || []).length > 0 && (
                            <p className="text-slate-400 font-sans font-normal mt-0.5">
                              {inv.payments!.length} règlement(s)
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          <p>{formatDateCasablanca(inv.issueDate)}</p>
                          <p className="text-slate-400">
                            Éch. {formatDateCasablanca(inv.dueDate)}
                          </p>
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                          {formatMad(inv.totalTtc)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                          {formatMad(inv.amountPaid)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                          {formatMad(inv.remainingBalance)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <StatusText
                            status={
                              inv.status === 'Annulée'
                                ? 'Annulée'
                                : inv.paymentStatus || inv.status
                            }
                          />
                          {inv.status !== 'Annulée' && (
                            <div className="mt-1 flex items-center gap-1.5 min-w-[90px]">
                              <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    inv.paymentProgressPercent === 100
                                      ? 'bg-emerald-600'
                                      : 'bg-navy-900'
                                  }`}
                                  style={{
                                    width: `${inv.paymentProgressPercent}%`,
                                  }}
                                />
                              </div>
                              <span className="font-mono text-slate-500">
                                {inv.paymentProgressPercent}%
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openClientInvoiceDetail(inv.id)}
                              className="px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              Détail & Reçus
                            </button>
                            <a
                              href={`/api/client/invoices/${inv.id}/pdf`}
                              download={`${inv.reference}.pdf`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>PDF</span>
                            </a>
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

        {/* Client Chronological Payment History (Read-Only) */}
        {paymentOverview && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Historique détaillé de mes règlements ({paymentOverview.payments.length})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Justificatifs officiels de vos paiements enregistrés par votre cabinet comptable
                </p>
              </div>
            </div>

            {paymentOverview.payments.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Aucun règlement enregistré sur votre compte à ce jour.
              </div>
            ) : (
              <>
                {/* Mobile Client Payment History Cards */}
                <div className="md:hidden divide-y divide-slate-100 text-xs">
                  {paymentOverview.payments.map((p) => (
                    <div key={p.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-mono font-semibold text-navy-900">
                            {p.receiptReference}
                          </p>
                          <button
                            type="button"
                            onClick={() => openClientInvoiceDetail(p.invoiceId)}
                            className="font-mono text-slate-600 hover:underline mt-0.5"
                          >
                            Facture {p.invoiceReference}
                          </button>
                        </div>
                        <div className="text-right">
                          <p className="font-mono font-semibold text-emerald-700">
                            {formatMad(p.amount)}
                          </p>
                          <p className="font-mono text-slate-500">
                            {formatDateCasablanca(p.paymentDate)}
                          </p>
                        </div>
                      </div>
                      <p className="text-slate-700">
                        {p.paymentMethod}
                        {p.paymentReference ? ` · Réf. ${p.paymentReference}` : ''}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewInvoicePdf({
                              title: `Reçu ${p.receiptReference}`,
                              filename: `${p.receiptReference}.pdf`,
                              url: `/api/client/payments/${p.id}/receipt-pdf`,
                            })
                          }
                          className="inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Aperçu</span>
                        </button>
                        <a
                          href={`/api/client/payments/${p.id}/receipt-pdf`}
                          download={`${p.receiptReference}.pdf`}
                          className="inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Reçu PDF</span>
                        </a>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Client Payment History Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                        <th className="py-3 px-5">Date</th>
                        <th className="py-3 px-4">N° Reçu</th>
                        <th className="py-3 px-4">Facture</th>
                        <th className="py-3 px-4">Mode & Référence</th>
                        <th className="py-3 px-4 text-right">Montant réglé</th>
                        <th className="py-3 px-5 text-right">Reçu PDF</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paymentOverview.payments.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatDateCasablanca(p.paymentDate)}
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-navy-900 whitespace-nowrap">
                            {p.receiptReference}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openClientInvoiceDetail(p.invoiceId)}
                              className="font-mono font-medium text-navy-900 hover:underline"
                            >
                              {p.invoiceReference}
                            </button>
                          </td>
                          <td className="py-3 px-4 text-slate-700">
                            <span className="font-medium">{p.paymentMethod}</span>
                            {p.paymentReference && (
                              <span className="text-slate-500 font-mono">
                                {' '}
                                · Réf. {p.paymentReference}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                            {formatMad(p.amount)}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewInvoicePdf({
                                    title: `Reçu ${p.receiptReference}`,
                                    filename: `${p.receiptReference}.pdf`,
                                    url: `/api/client/payments/${p.id}/receipt-pdf`,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                              >
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Aperçu</span>
                              </button>
                              <a
                                href={`/api/client/payments/${p.id}/receipt-pdf`}
                                download={`${p.receiptReference}.pdf`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-navy-900 text-white hover:bg-navy-800"
                              >
                                <Download
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                <span>PDF</span>
                              </a>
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

        <DocumentPreviewModal
          open={Boolean(previewInvoicePdf)}
          title={previewInvoicePdf?.title || ''}
          filename={previewInvoicePdf?.filename || ''}
          mimeType="application/pdf"
          downloadUrl={previewInvoicePdf?.url || ''}
          onClose={() => setPreviewInvoicePdf(null)}
        />
      </div>
    );
  }

  // Tab: Overview
  if (loadingOverview && !overview) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-32 bg-white border border-slate-200 rounded-lg animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (error && !overview) {
    return (
      <div className="bg-white border border-red-200 rounded-lg p-6 space-y-3">
        <p className="text-sm font-medium text-red-800">{error}</p>
        <button
          type="button"
          onClick={loadOverview}
          className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800"
        >
          Réessayer
        </button>
      </div>
    );
  }

  if (!overview) return null;

  const { company, stats, documents, deadlines: recentDeadlines, recentActivity } =
    overview;

  return (
    <div className="space-y-6 sm:space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
            <span>{company.legalForm}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              IF {company.ifNumber}
            </span>
            <span aria-hidden="true">·</span>
            <StatusText status={company.status} />
          </div>
          <h2 className="text-xl font-semibold text-slate-900 mt-1">
            {company.companyName}
          </h2>
        </div>

        <button
          type="button"
          onClick={loadOverview}
          disabled={loadingOverview}
          className="inline-flex items-center gap-2 min-h-[40px] sm:min-h-0 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loadingOverview ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Actualiser</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Documents disponibles"
          value={stats.documentsCount}
          detail="Pièces mises à disposition par votre cabinet"
          tone="gold"
        />
        <StatCard
          label="Échéances à venir"
          value={stats.upcomingDeadlinesCount}
          detail="Obligations fiscales applicables"
        />
        <StatCard
          label="Échéances en retard"
          value={stats.overdueDeadlinesCount}
          detail="Échéances nécessitant votre attention"
          tone={stats.overdueDeadlinesCount > 0 ? 'danger' : 'neutral'}
        />
      </div>

      {/* Company Legal & Fiscal Information */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Fiche signalétique fiscale et juridique
          </h3>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">
              Consultation en lecture seule
            </span>
            <button
              type="button"
              onClick={() => onNavigateTab('legal-dossier')}
              className="text-xs font-medium text-navy-900 hover:text-gold-600 whitespace-nowrap"
            >
              Ouvrir le dossier juridique
            </button>
          </div>
        </div>

        <dl className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 p-4 sm:p-6 text-xs">
          <div>
            <dt className="text-slate-500">Identifiant Fiscal (IF)</dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {company.ifNumber}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">
              Identifiant Commun de l'Entreprise (ICE)
            </dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {company.iceNumber || 'Non renseigné'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Registre de Commerce (RC)</dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {company.rcNumber || 'Non renseigné'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Numéro d'affiliation CNSS</dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {company.cnssNumber || 'Non renseigné'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Régime fiscal</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {company.taxRegime || 'Non renseigné'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Activité principale</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {company.mainActivity || 'Non renseignée'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Adresse et ville</dt>
            <dd className="mt-1 text-slate-800">
              {[company.address, company.city].filter(Boolean).join(', ') ||
                'Non renseignées'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Coordonnées</dt>
            <dd className="mt-1 text-slate-800">
              {company.phone || '—'} · {company.email || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Dernière connexion</dt>
            <dd className="mt-1 font-mono tabular-nums text-slate-800">
              {formatDateTimeCasablanca(company.lastLoginAt)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Recent Documents & Deadlines Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-gold-600" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900">
                Documents récents
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('documents')}
              className="text-xs font-medium text-navy-900 hover:text-gold-600 shrink-0"
            >
              Tout voir
            </button>
          </div>

          {documents.length === 0 ? (
            <div className="p-4 sm:p-6 text-xs text-slate-500">
              Aucun document n'a encore été déposé pour votre entreprise par le
              cabinet comptable.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {documents.slice(0, 5).map((doc) => (
                <li
                  key={doc.id}
                  className="px-4 sm:px-6 py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-slate-900 truncate">
                      {doc.title}
                    </p>
                    <p className="text-slate-500 mt-0.5 truncate">
                      {doc.category} · {formatFileSize(doc.fileSize)} ·{' '}
                      {formatDateCasablanca(doc.createdAt)}
                    </p>
                  </div>
                  <a
                    href={`/api/client/documents/${doc.id}/download`}
                    download={doc.originalFilename}
                    className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Télécharger</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CalendarClock
                className="h-4 w-4 text-navy-900"
                aria-hidden="true"
              />
              <h3 className="text-sm font-semibold text-slate-900">
                Prochaines échéances fiscales
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('deadlines')}
              className="text-xs font-medium text-navy-900 hover:text-gold-600 shrink-0"
            >
              Tout voir
            </button>
          </div>

          {recentDeadlines.length === 0 ? (
            <div className="p-4 sm:p-6 text-xs text-slate-500">
              Aucune échéance fiscale enregistrée pour le moment.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {recentDeadlines.slice(0, 5).map((dl) => (
                <li
                  key={dl.id}
                  className="px-4 sm:px-6 py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-slate-900 truncate">
                      {dl.title}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      <span>{dl.taxCategory}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono tabular-nums">
                        Échéance {formatDateCasablanca(dl.dueDate)}
                      </span>
                    </p>
                  </div>
                  <StatusText status={dl.status} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Recent Relevant Client Session Activity */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center gap-2">
          <Shield className="h-4 w-4 text-slate-500" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900">
            Activité récente de votre espace entreprise
          </h3>
        </div>

        {recentActivity.length === 0 ? (
          <div className="p-4 sm:p-6 text-xs text-slate-500">
            Aucune activité récente enregistrée.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {recentActivity.map((item) => (
              <li
                key={item.id}
                className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 sm:gap-4"
              >
                <span className="text-slate-800">
                  {formatAuditAction(item.action)}
                </span>
                <span className="font-mono tabular-nums text-slate-500 whitespace-nowrap">
                  {formatDateTimeCasablanca(item.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
