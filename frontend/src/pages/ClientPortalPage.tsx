import { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  FileText,
  CalendarClock,
  Shield,
  Download,
  Eye,
  Search,
  Upload,
  CheckCircle2,
  XCircle,
  Bell,
  CheckCheck,
  AlertCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { StatCard } from '../components/StatCard';
import { StatusText } from '../components/StatusBadge';
import { DocumentPreviewModal } from '../components/DocumentPreviewModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { AiChatWorkspace } from '../components/AiChatWorkspace';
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
  | 'deadlines'
  | 'quotations'
  | 'invoices'
  | 'notifications'
  | 'assistant';

interface ClientDocumentItem {
  id: number;
  title: string;
  category: string;
  description: string | null;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  uploadedByRole?: 'ADMIN' | 'CLIENT';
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
  decisionStatus?: string | null;
  decisionAt?: string | null;
  decisionByCompanyId?: number | null;
  items?: ClientQuotationItemDto[];
}

interface ClientNotificationDto {
  id: number;
  recipientRole: 'ADMIN' | 'CLIENT';
  companyId: number | null;
  deadlineId: number | null;
  eventType: string | null;
  entityType: string | null;
  entityId: number | null;
  severity: 'INFO' | 'WARNING' | 'URGENT';
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

interface ClientAccountStatementSummary {
  totalInvoiced: number;
  totalPaid: number;
  totalRemaining: number;
  activeInvoicesCount: number;
  overdueInvoicesCount: number;
  paidInvoicesCount: number;
  unpaidOrPartialCount: number;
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
  onUnreadCountChange,
}: {
  activeTab: ClientTabId;
  onNavigateTab: (tab: ClientTabId) => void;
  onUnreadCountChange?: (count: number) => void;
}) {
  const [overview, setOverview] = useState<ClientOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Documents tab state
  const [docs, setDocs] = useState<ClientDocumentItem[]>([]);
  const [docCategories, setDocCategories] = useState<string[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docSearch, setDocSearch] = useState('');
  const [docCategory, setDocCategory] = useState('ALL');
  const [docDateFrom, setDocDateFrom] = useState('');
  const [docDateTo, setDocDateTo] = useState('');
  const [previewDoc, setPreviewDoc] = useState<ClientDocumentItem | null>(null);
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] = useState('Factures');
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);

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
  const [pendingDecision, setPendingDecision] = useState<{
    quotation: ClientQuotationDto;
    decision: 'Accepté' | 'Refusé';
  } | null>(null);
  const [submittingDecision, setSubmittingDecision] = useState(false);

  // Invoices & Account Statement tab state
  const [invoices, setInvoices] = useState<ClientInvoiceDto[]>([]);
  const [statementSummary, setStatementSummary] =
    useState<ClientAccountStatementSummary | null>(null);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [invSearch, setInvSearch] = useState('');
  const [invStatus, setInvStatus] = useState('ALL');
  const [selectedInvoice, setSelectedInvoice] =
    useState<ClientInvoiceDto | null>(null);
  const [previewInvoicePdf, setPreviewInvoicePdf] = useState<{
    title: string;
    filename: string;
    url: string;
  } | null>(null);

  // Notifications tab state
  const [notifications, setNotifications] = useState<ClientNotificationDto[]>([]);
  const [notifUnreadCount, setNotifUnreadCount] = useState(0);
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [notifOnlyUnread, setNotifOnlyUnread] = useState(false);
  const [notifSeverity, setNotifSeverity] = useState('ALL');
  const [markingNotifId, setMarkingNotifId] = useState<number | null>(null);
  const [markingAllNotifs, setMarkingAllNotifs] = useState(false);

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

  const loadClientDocuments = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const qs = new URLSearchParams({ pageSize: '50' });
      if (docCategory !== 'ALL') qs.set('category', docCategory);
      if (docDateFrom) qs.set('dateFrom', docDateFrom);
      if (docDateTo) qs.set('dateTo', docDateTo);
      if (docSearch.trim()) qs.set('search', docSearch.trim());

      const [res, catRes] = await Promise.all([
        apiRequest<{ items: ClientDocumentItem[] }>(
          `/api/client/documents?${qs.toString()}`
        ),
        apiRequest<{ categories: Array<{ id: number; name: string }> }>(
          '/api/client/documents/categories'
        ).catch(() => ({ categories: [] })),
      ]);
      setDocs(res.items);
      if (catRes.categories.length > 0) {
        const names = catRes.categories.map((c) => c.name);
        setDocCategories(names);
        setUploadCategory((prev) => (names.includes(prev) ? prev : names[0]));
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger vos documents.'
      );
    } finally {
      setLoadingDocs(false);
    }
  }, [docCategory, docDateFrom, docDateTo, docSearch]);

  const handleClientDocumentUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionFeedback(null);

    if (uploadTitle.trim().length < 2) {
      setActionFeedback({
        type: 'error',
        message: 'Le titre du document doit contenir au moins 2 caractères.',
      });
      return;
    }
    if (!uploadCategory.trim()) {
      setActionFeedback({
        type: 'error',
        message: 'Veuillez sélectionner une catégorie.',
      });
      return;
    }
    if (!uploadFile) {
      setActionFeedback({
        type: 'error',
        message: 'Veuillez sélectionner un fichier (PDF, JPG ou PNG).',
      });
      return;
    }

    const lowerName = uploadFile.name.toLowerCase();
    const validExt =
      lowerName.endsWith('.pdf') ||
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.png');
    if (!validExt) {
      setActionFeedback({
        type: 'error',
        message:
          'Format de fichier non autorisé. Formats acceptés : PDF, JPG, JPEG, PNG.',
      });
      return;
    }

    if (uploadFile.size > 10 * 1024 * 1024) {
      setActionFeedback({
        type: 'error',
        message: 'Le fichier dépasse la limite autorisée de 10 Mo.',
      });
      return;
    }

    const formData = new FormData();
    formData.append('title', uploadTitle.trim());
    formData.append('category', uploadCategory.trim());
    if (uploadDescription.trim()) {
      formData.append('description', uploadDescription.trim());
    }
    formData.append('file', uploadFile);

    setUploadingDoc(true);
    try {
      const res = await apiRequest<{ document: ClientDocumentItem }>(
        '/api/client/documents',
        {
          method: 'POST',
          body: formData,
        }
      );
      setActionFeedback({
        type: 'success',
        message: `Document « ${res.document.title} » déposé et transmis au cabinet.`,
      });
      setUploadTitle('');
      setUploadDescription('');
      setUploadFile(null);
      setShowUploadForm(false);
      await loadClientDocuments();
      if (onUnreadCountChange) {
        apiRequest<{ unreadCount: number }>(
          '/api/client/notifications?unreadOnly=true&limit=1'
        )
          .then((n) => onUnreadCountChange(n.unreadCount))
          .catch(() => {});
      }
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors du téléversement du document.',
      });
    } finally {
      setUploadingDoc(false);
    }
  };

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

  const handleConfirmQuotationDecision = async () => {
    if (!pendingDecision) return;
    setSubmittingDecision(true);
    setActionFeedback(null);
    try {
      const res = await apiRequest<{ quotation: ClientQuotationDto }>(
        `/api/client/quotations/${pendingDecision.quotation.id}/decision`,
        {
          method: 'POST',
          body: JSON.stringify({ decision: pendingDecision.decision }),
        }
      );
      setActionFeedback({
        type: 'success',
        message:
          pendingDecision.decision === 'Accepté'
            ? `Devis ${res.quotation.reference} accepté. Le cabinet a été notifié.`
            : `Devis ${res.quotation.reference} refusé. Le cabinet a été notifié.`,
      });
      if (selectedQuote && selectedQuote.id === res.quotation.id) {
        setSelectedQuote(res.quotation);
      }
      setPendingDecision(null);
      await loadClientQuotations();
      if (onUnreadCountChange) {
        apiRequest<{ unreadCount: number }>(
          '/api/client/notifications?unreadOnly=true&limit=1'
        )
          .then((n) => onUnreadCountChange(n.unreadCount))
          .catch(() => {});
      }
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible d’enregistrer votre décision sur ce devis.',
      });
      setPendingDecision(null);
    } finally {
      setSubmittingDecision(false);
    }
  };

  const loadClientInvoices = useCallback(async () => {
    setLoadingInvoices(true);
    try {
      const qs = new URLSearchParams();
      if (invStatus !== 'ALL') qs.set('status', invStatus);
      if (invSearch.trim()) qs.set('search', invSearch.trim());
      const [res, statementRes] = await Promise.all([
        apiRequest<{ items: ClientInvoiceDto[] }>(
          `/api/client/invoices?${qs.toString()}`
        ),
        apiRequest<{ summary: ClientAccountStatementSummary }>(
          '/api/client/account-statement'
        ).catch(() => null),
      ]);
      setInvoices(res.items);
      if (statementRes?.summary) {
        setStatementSummary(statementRes.summary);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger vos factures.'
      );
    } finally {
      setLoadingInvoices(false);
    }
  }, [invStatus, invSearch]);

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

  const loadClientNotifications = useCallback(async () => {
    setLoadingNotifs(true);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (notifOnlyUnread) qs.set('unreadOnly', 'true');
      if (notifSeverity !== 'ALL') qs.set('severity', notifSeverity);
      const res = await apiRequest<{
        items: ClientNotificationDto[];
        unreadCount: number;
      }>(`/api/client/notifications?${qs.toString()}`);
      setNotifications(res.items);
      setNotifUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger vos notifications.',
      });
    } finally {
      setLoadingNotifs(false);
    }
  }, [notifOnlyUnread, notifSeverity, onUnreadCountChange]);

  const handleMarkNotificationRead = async (notificationId: number) => {
    setMarkingNotifId(notificationId);
    try {
      const res = await apiRequest<{ unreadCount: number }>(
        `/api/client/notifications/${notificationId}/read`,
        { method: 'PATCH' }
      );
      setNotifUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
      await loadClientNotifications();
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de marquer cette notification comme lue.',
      });
    } finally {
      setMarkingNotifId(null);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    setMarkingAllNotifs(true);
    try {
      const res = await apiRequest<{ unreadCount: number }>(
        '/api/client/notifications/read-all',
        { method: 'POST' }
      );
      setNotifUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
      await loadClientNotifications();
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de marquer les notifications comme lues.',
      });
    } finally {
      setMarkingAllNotifs(false);
    }
  };

  useEffect(() => {
    setActionFeedback(null);
    if (activeTab === 'overview') {
      void loadOverview();
    } else if (activeTab === 'documents') {
      void loadClientDocuments();
    } else if (activeTab === 'deadlines') {
      void loadClientDeadlines();
    } else if (activeTab === 'quotations') {
      void loadClientQuotations();
    } else if (activeTab === 'invoices') {
      void loadClientInvoices();
    } else if (activeTab === 'notifications') {
      void loadClientNotifications();
    }
  }, [
    activeTab,
    loadOverview,
    loadClientDocuments,
    loadClientDeadlines,
    loadClientQuotations,
    loadClientInvoices,
    loadClientNotifications,
  ]);

  // Tab: Mes documents
  if (activeTab === 'documents') {
    const availableCategories =
      docCategories.length > 0
        ? docCategories
        : [
            'Déclarations TVA',
            'Déclarations IS',
            'Déclarations IR',
            'Documents CNSS',
            'Bilans',
            'États financiers',
            'Factures',
            'Contrats',
            'Attestations',
            'Documents juridiques',
            'Autres',
          ];

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Mes documents
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Consultation, téléchargement et dépôt de pièces justificatives pour votre entreprise
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => {
                setActionFeedback(null);
                setShowUploadForm((prev) => !prev);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{showUploadForm ? 'Fermer le formulaire' : 'Déposer un document'}</span>
            </button>
            <button
              type="button"
              onClick={loadClientDocuments}
              disabled={loadingDocs}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingDocs ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Actualiser</span>
            </button>
          </div>
        </div>

        {actionFeedback && (
          <div
            role="status"
            className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
              actionFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{actionFeedback.message}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="underline shrink-0"
            >
              Fermer
            </button>
          </div>
        )}

        {showUploadForm && (
          <form
            onSubmit={handleClientDocumentUpload}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Transmettre un document au cabinet
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Formats autorisés : PDF, JPG, JPEG, PNG (taille maximale : 10 Mo)
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="client-doc-title"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Titre du document *
                </label>
                <input
                  id="client-doc-title"
                  type="text"
                  required
                  minLength={2}
                  maxLength={180}
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  placeholder="Ex : Facture fournisseur Mars 2026"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label
                  htmlFor="client-doc-category"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Catégorie *
                </label>
                <select
                  id="client-doc-category"
                  value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
                >
                  {availableCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="client-doc-file"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Fichier (PDF, JPG, PNG) *
                </label>
                <input
                  id="client-doc-file"
                  type="file"
                  required
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white file:mr-3 file:py-1 file:px-2.5 file:rounded file:border-0 file:text-xs file:font-medium file:bg-slate-100 file:text-slate-700"
                />
              </div>
              <div>
                <label
                  htmlFor="client-doc-desc"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Commentaire / Précision (optionnel)
                </label>
                <input
                  id="client-doc-desc"
                  type="text"
                  maxLength={500}
                  value={uploadDescription}
                  onChange={(e) => setUploadDescription(e.target.value)}
                  placeholder="Précision utile pour votre comptable..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={() => setShowUploadForm(false)}
                disabled={uploadingDoc}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={uploadingDoc}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{uploadingDoc ? 'Envoi en cours...' : 'Envoyer le document'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Filters */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={docSearch}
              onChange={(e) => setDocSearch(e.target.value)}
              placeholder="Rechercher un document..."
              aria-label="Rechercher mes documents"
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>

          <select
            value={docCategory}
            onChange={(e) => setDocCategory(e.target.value)}
            aria-label="Filtrer par catégorie"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Toutes catégories</option>
            {availableCategories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <input
            type="date"
            value={docDateFrom}
            onChange={(e) => setDocDateFrom(e.target.value)}
            aria-label="Date de début"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
          />

          <input
            type="date"
            value={docDateTo}
            onChange={(e) => setDocDateTo(e.target.value)}
            aria-label="Date de fin"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
          />
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loadingDocs && docs.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              Chargement de vos documents...
            </div>
          ) : docs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucun document disponible pour votre entreprise selon les filtres
              sélectionnés.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Document</th>
                    <th className="py-3 px-4">Catégorie</th>
                    <th className="py-3 px-4">Source</th>
                    <th className="py-3 px-4">Date de dépôt</th>
                    <th className="py-3 px-5 text-right">Consultation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {docs.map((doc) => (
                    <tr key={doc.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {doc.title}
                        </p>
                        <p className="text-slate-500 mt-0.5 font-mono tabular-nums">
                          {doc.originalFilename} · {formatFileSize(doc.fileSize)}
                        </p>
                        {doc.description && (
                          <p className="text-slate-500 mt-0.5">
                            {doc.description}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                        {doc.category}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${
                            doc.uploadedByRole === 'CLIENT'
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          {doc.uploadedByRole === 'CLIENT'
                            ? 'Votre entreprise'
                            : 'Cabinet'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTimeCasablanca(doc.createdAt)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Aperçu</span>
                          </button>
                          <a
                            href={`/api/client/documents/${doc.id}/download`}
                            download={doc.originalFilename}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Télécharger</span>
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
            className="px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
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
            <div className="overflow-x-auto">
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
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedQuote(null)}
                className="px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Retour à mes devis
              </button>
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {selectedQuote.reference}
                  </span>
                  <span aria-hidden="true">·</span>
                  <StatusText status={selectedQuote.status} />
                </div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Détail du devis
                </h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedQuote.status === 'Envoyé' && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingDecision({
                        quotation: selectedQuote,
                        decision: 'Accepté',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Accepter</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingDecision({
                        quotation: selectedQuote,
                        decision: 'Refusé',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-red-700 text-white hover:bg-red-800"
                  >
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Refuser</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() =>
                  setPreviewQuote({
                    id: selectedQuote.id,
                    reference: selectedQuote.reference,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Aperçu PDF</span>
              </button>
              <a
                href={`/api/client/quotations/${selectedQuote.id}/pdf`}
                download={`${selectedQuote.reference}.pdf`}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Télécharger PDF</span>
              </a>
            </div>
          </div>

          {actionFeedback && (
            <div
              role="status"
              className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
                actionFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <span>{actionFeedback.message}</span>
              <button
                type="button"
                onClick={() => setActionFeedback(null)}
                className="underline shrink-0"
              >
                Fermer
              </button>
            </div>
          )}

          {selectedQuote.decisionAt && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 text-xs text-slate-700 flex items-center justify-between gap-3">
              <span>
                Décision enregistrée :{' '}
                <strong className="font-semibold">
                  {selectedQuote.decisionStatus || selectedQuote.status}
                </strong>
              </span>
              <span className="font-mono tabular-nums text-slate-500">
                {formatDateTimeCasablanca(selectedQuote.decisionAt)}
              </span>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg p-6 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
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

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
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
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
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
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-2">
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

          <ConfirmDialog
            open={Boolean(pendingDecision)}
            title={
              pendingDecision?.decision === 'Accepté'
                ? `Accepter le devis ${pendingDecision.quotation.reference}`
                : `Refuser le devis ${pendingDecision?.quotation.reference || ''}`
            }
            description={
              pendingDecision?.decision === 'Accepté'
                ? `Confirmez-vous l'acceptation définitive de ce devis d'un montant de ${formatMad(pendingDecision.quotation.totalTtc)} ? Cette décision est définitive et sera transmise immédiatement à votre cabinet.`
                : `Confirmez-vous le refus du devis ${pendingDecision?.quotation.reference || ''} ? Cette décision est définitive et sera transmise au cabinet.`
            }
            confirmLabel={
              pendingDecision?.decision === 'Accepté'
                ? 'Confirmer l’acceptation'
                : 'Confirmer le refus'
            }
            tone={pendingDecision?.decision === 'Accepté' ? 'navy' : 'danger'}
            loading={submittingDecision}
            onConfirm={handleConfirmQuotationDecision}
            onCancel={() => setPendingDecision(null)}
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
              Consultation, validation et téléchargement PDF de vos devis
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

        {actionFeedback && (
          <div
            role="status"
            className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
              actionFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{actionFeedback.message}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="underline shrink-0"
            >
              Fermer
            </button>
          </div>
        )}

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
            <div className="overflow-x-auto">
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
                        {q.decisionAt && (
                          <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                            {formatDateCasablanca(q.decisionAt)}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {q.status === 'Envoyé' && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingDecision({
                                    quotation: q,
                                    decision: 'Accepté',
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-700 text-white hover:bg-emerald-800"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Accepter</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingDecision({
                                    quotation: q,
                                    decision: 'Refusé',
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-red-700 text-white hover:bg-red-800"
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Refuser</span>
                              </button>
                            </>
                          )}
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

        <ConfirmDialog
          open={Boolean(pendingDecision)}
          title={
            pendingDecision?.decision === 'Accepté'
              ? `Accepter le devis ${pendingDecision.quotation.reference}`
              : `Refuser le devis ${pendingDecision?.quotation.reference || ''}`
          }
          description={
            pendingDecision?.decision === 'Accepté'
              ? `Confirmez-vous l'acceptation définitive de ce devis d'un montant de ${formatMad(pendingDecision.quotation.totalTtc)} ? Cette décision est définitive et sera transmise immédiatement à votre cabinet.`
              : `Confirmez-vous le refus du devis ${pendingDecision?.quotation.reference || ''} ? Cette décision est définitive et sera transmise au cabinet.`
          }
          confirmLabel={
            pendingDecision?.decision === 'Accepté'
              ? 'Confirmer l’acceptation'
              : 'Confirmer le refus'
          }
          tone={pendingDecision?.decision === 'Accepté' ? 'navy' : 'danger'}
          loading={submittingDecision}
          onConfirm={handleConfirmQuotationDecision}
          onCancel={() => setPendingDecision(null)}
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
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                className="px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Retour à mes factures
              </button>
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {selectedInvoice.reference}
                  </span>
                  <span aria-hidden="true">·</span>
                  <StatusText status={selectedInvoice.status} />
                </div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Détail de la facture · Lecture seule
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setPreviewInvoicePdf({
                    title: `Facture ${selectedInvoice.reference}`,
                    filename: `${selectedInvoice.reference}.pdf`,
                    url: `/api/client/invoices/${selectedInvoice.id}/pdf`,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Aperçu PDF</span>
              </button>
              <a
                href={`/api/client/invoices/${selectedInvoice.id}/pdf`}
                download={`${selectedInvoice.reference}.pdf`}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Télécharger Facture PDF</span>
              </a>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-6 grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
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
            </div>
            <div>
              <p className="text-slate-500">Reste à payer</p>
              <p className="mt-1 font-mono tabular-nums font-semibold text-base text-navy-900">
                {formatMad(selectedInvoice.remainingBalance)}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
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
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-slate-200 rounded p-3"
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
                    <div className="flex items-center gap-3">
                      <span className="font-mono tabular-nums font-semibold text-emerald-700">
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
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Aperçu reçu</span>
                      </button>
                      <a
                        href={`/api/client/payments/${p.id}/receipt-pdf`}
                        download={`${p.receiptReference}.pdf`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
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
              Mes factures, paiements et relevé de compte
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Consultation de vos factures, reçus PDF et téléchargement de votre relevé de compte
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() =>
                setPreviewInvoicePdf({
                  title: 'Relevé de compte client',
                  filename: 'Releve_Compte.pdf',
                  url: '/api/client/account-statement/pdf',
                })
              }
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Aperçu relevé PDF</span>
            </button>
            <a
              href="/api/client/account-statement/pdf"
              download="Releve_Compte.pdf"
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Télécharger relevé PDF</span>
            </a>
            <button
              type="button"
              onClick={loadClientInvoices}
              disabled={loadingInvoices}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingInvoices ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Actualiser</span>
            </button>
          </div>
        </div>

        {statementSummary && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              label="Total facturé TTC"
              value={formatMad(statementSummary.totalInvoiced)}
              detail={`${statementSummary.activeInvoicesCount} facture(s) active(s)`}
            />
            <StatCard
              label="Total payé"
              value={formatMad(statementSummary.totalPaid)}
              detail={`${statementSummary.paidInvoicesCount} facture(s) soldée(s)`}
            />
            <StatCard
              label="Solde restant dû"
              value={formatMad(statementSummary.totalRemaining)}
              detail={`${statementSummary.unpaidOrPartialCount} facture(s) à régler`}
              tone={statementSummary.totalRemaining > 0 ? 'gold' : 'neutral'}
            />
            <StatCard
              label="Factures en retard"
              value={statementSummary.overdueInvoicesCount}
              detail="Échéances dépassées"
              tone={
                statementSummary.overdueInvoicesCount > 0 ? 'danger' : 'neutral'
              }
            />
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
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
            value={invStatus}
            onChange={(e) => setInvStatus(e.target.value)}
            aria-label="Filtrer par statut"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts</option>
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
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                    <th className="py-3 px-5">Numéro</th>
                    <th className="py-3 px-4">Date / Échéance</th>
                    <th className="py-3 px-4 text-right">Montant TTC</th>
                    <th className="py-3 px-4 text-right">Payé</th>
                    <th className="py-3 px-4 text-right">Reste à payer</th>
                    <th className="py-3 px-4">Statut</th>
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
                        <StatusText status={inv.status} />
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

  // Tab: Notifications
  if (activeTab === 'notifications') {
    const severityStyle = (severity: ClientNotificationDto['severity']) => {
      if (severity === 'URGENT') {
        return 'bg-red-50 text-red-800 border-red-200';
      }
      if (severity === 'WARNING') {
        return 'bg-amber-50 text-amber-800 border-amber-200';
      }
      return 'bg-slate-100 text-slate-700 border-slate-200';
    };

    const getEntityAction = (n: ClientNotificationDto) => {
      if (n.entityType === 'QUOTATION') {
        return { label: 'Voir mes devis', tab: 'quotations' as ClientTabId };
      }
      if (n.entityType === 'INVOICE' || n.entityType === 'PAYMENT') {
        return { label: 'Voir mes factures', tab: 'invoices' as ClientTabId };
      }
      if (n.entityType === 'DOCUMENT') {
        return { label: 'Voir mes documents', tab: 'documents' as ClientTabId };
      }
      if (n.deadlineId) {
        return { label: 'Voir mes échéances', tab: 'deadlines' as ClientTabId };
      }
      return null;
    };

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-900">
                Mes notifications
              </h2>
              {notifUnreadCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-gold-500/15 text-gold-700 border border-gold-500/30 text-xs font-mono font-semibold">
                  {notifUnreadCount} non lue(s)
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Alertes sur vos devis, factures, paiements, documents et échéances fiscales
            </p>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            {notifUnreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllNotificationsRead}
                disabled={markingAllNotifs}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-60"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {markingAllNotifs ? 'Traitement...' : 'Tout marquer lu'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={loadClientNotifications}
              disabled={loadingNotifs}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingNotifs ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Actualiser</span>
            </button>
          </div>
        </div>

        {actionFeedback && (
          <div
            role="status"
            className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
              actionFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{actionFeedback.message}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="underline shrink-0"
            >
              Fermer
            </button>
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setNotifOnlyUnread(false)}
              className={`px-3 py-1.5 rounded text-xs font-medium border ${
                !notifOnlyUnread
                  ? 'bg-navy-900 text-white border-navy-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Toutes
            </button>
            <button
              type="button"
              onClick={() => setNotifOnlyUnread(true)}
              className={`px-3 py-1.5 rounded text-xs font-medium border ${
                notifOnlyUnread
                  ? 'bg-navy-900 text-white border-navy-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Non lues ({notifUnreadCount})
            </button>
          </div>

          <select
            value={notifSeverity}
            onChange={(e) => setNotifSeverity(e.target.value)}
            aria-label="Filtrer par priorité"
            className="px-3 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Toutes priorités</option>
            <option value="INFO">Information</option>
            <option value="WARNING">Attention</option>
            <option value="URGENT">Urgent</option>
          </select>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loadingNotifs && notifications.length === 0 ? (
            <div className="p-8 text-xs text-slate-500">
              Chargement de vos notifications...
            </div>
          ) : notifications.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Bell
                className="h-7 w-7 mx-auto text-slate-300"
                aria-hidden="true"
              />
              <p className="text-xs text-slate-500">
                Aucune notification à afficher pour les filtres sélectionnés.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {notifications.map((n) => {
                const action = getEntityAction(n);
                return (
                  <li
                    key={n.id}
                    className={`p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 ${
                      n.isRead ? 'bg-white' : 'bg-amber-50/35'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium ${severityStyle(
                            n.severity
                          )}`}
                        >
                          <AlertCircle className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {n.severity === 'URGENT'
                              ? 'Urgent'
                              : n.severity === 'WARNING'
                              ? 'Attention'
                              : 'Info'}
                          </span>
                        </span>
                        {!n.isRead && (
                          <span className="text-[11px] font-semibold text-gold-700">
                            Nouveau
                          </span>
                        )}
                        <span className="font-mono tabular-nums text-slate-400">
                          {formatDateTimeCasablanca(n.createdAt)}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        {n.title}
                      </h3>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {n.message}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {action && (
                        <button
                          type="button"
                          onClick={() => onNavigateTab(action.tab)}
                          className="px-3 py-1.5 rounded border border-slate-200 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 whitespace-nowrap"
                        >
                          {action.label}
                        </button>
                      )}
                      {!n.isRead && (
                        <button
                          type="button"
                          disabled={markingNotifId === n.id}
                          onClick={() => handleMarkNotificationRead(n.id)}
                          className="px-3 py-1.5 rounded bg-navy-900 text-white text-xs font-medium hover:bg-navy-800 whitespace-nowrap disabled:opacity-60"
                        >
                          {markingNotifId === n.id
                            ? 'Enregistrement...'
                            : 'Marquer lue'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  }

  // Tab: Assistant Comptable IA
  if (activeTab === 'assistant') {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Assistant Comptable IA
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Vos échanges sont strictement privés et réservés à votre entreprise
          </p>
        </div>
        <AiChatWorkspace role="CLIENT" />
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
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 text-xs text-slate-500">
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
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition-colors whitespace-nowrap self-start sm:self-auto"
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
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Fiche signalétique fiscale et juridique
          </h3>
          <span className="text-xs text-slate-500">
            Consultation en lecture seule
          </span>
        </div>

        <dl className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 p-6 text-xs">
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
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-gold-600" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900">
                Documents récents
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('documents')}
              className="text-xs font-medium text-navy-900 hover:text-gold-600"
            >
              Tout voir
            </button>
          </div>

          {documents.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">
              Aucun document n'a encore été déposé pour votre entreprise par le
              cabinet comptable.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {documents.slice(0, 5).map((doc) => (
                <li
                  key={doc.id}
                  className="px-6 py-3.5 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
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
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 shrink-0"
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
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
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
              className="text-xs font-medium text-navy-900 hover:text-gold-600"
            >
              Tout voir
            </button>
          </div>

          {recentDeadlines.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">
              Aucune échéance fiscale enregistrée pour le moment.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {recentDeadlines.slice(0, 5).map((dl) => (
                <li
                  key={dl.id}
                  className="px-6 py-3.5 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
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
        <div className="px-6 py-4 border-b border-slate-200 flex items-center gap-2">
          <Shield className="h-4 w-4 text-slate-500" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900">
            Activité récente de votre espace entreprise
          </h3>
        </div>

        {recentActivity.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            Aucune activité récente enregistrée.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {recentActivity.map((item) => (
              <li
                key={item.id}
                className="px-6 py-3 flex items-center justify-between gap-4"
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
