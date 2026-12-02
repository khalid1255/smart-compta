import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCheck2,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { StatusText } from '../components/StatusBadge';
import { DocumentPreviewModal } from '../components/DocumentPreviewModal';
import { formatDateCasablanca, formatMad } from '../utils/format';

type QuotationStatus = 'Brouillon' | 'Envoyé' | 'Accepté' | 'Refusé' | 'Expiré';
type PricingMode = 'FIXED' | 'VARIABLE' | 'MANUAL' | 'ON_REQUEST';

interface CompanyOption {
  id: number;
  companyName: string;
  ifNumber: string;
  city: string | null;
}

interface CatalogServiceOption {
  id: number;
  categoryId: number | null;
  categoryName: string | null;
  name: string;
  description: string | null;
  pricingMode: PricingMode;
  defaultPrice: number | null;
  unitLabel: string;
}

interface BusinessSettings {
  cabinetName: string;
  legalNotice: string | null;
  logoUrl: string | null;
  address: string | null;
  city: string;
  phone: string | null;
  email: string | null;
  ifNumber: string | null;
  iceNumber: string | null;
  rcNumber: string | null;
  defaultTvaRate: number;
  quotationPrefix: string;
  quotationValidityDays: number;
  defaultPaymentTerms: string | null;
  defaultConditions: string | null;
}

export interface QuotationItemDto {
  id: number;
  serviceId: number | null;
  categoryName: string | null;
  label: string;
  description: string | null;
  quantity: number;
  unitLabel: string;
  pricingMode: PricingMode;
  unitPrice: number;
  discountPercent: number;
  tvaRate: number;
  isTvaExempt: boolean;
  lineHt: number;
  lineTvaAmount: number;
  lineTtc: number;
}

export interface LinkedInvoiceSummary {
  id: number;
  reference: string;
  status: string;
  totalTtc: number;
  issueDate: string;
}

export interface QuotationDto {
  id: number;
  reference: string;
  companyId: number;
  companyName: string;
  companyIf: string;
  status: QuotationStatus;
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
  clientSnapshot: {
    companyName: string;
    legalForm: string;
    ifNumber: string;
    iceNumber: string | null;
    rcNumber: string | null;
    address: string | null;
    city: string | null;
    phone: string | null;
    email: string | null;
  };
  linkedInvoice?: LinkedInvoiceSummary | null;
  items?: QuotationItemDto[];
}

interface DraftLine {
  key: string;
  serviceId: number | null;
  categoryName: string;
  label: string;
  description: string;
  quantity: string;
  unitLabel: string;
  pricingMode: PricingMode;
  unitPrice: string;
  discountPercent: string;
  tvaRate: string;
  isTvaExempt: boolean;
}

const QUOTATION_STATUSES: QuotationStatus[] = [
  'Brouillon',
  'Envoyé',
  'Accepté',
  'Refusé',
  'Expiré',
];

const TVA_OPTIONS = [20, 14, 10, 7, 0];

function newLineKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function getTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function QuotationsPage({
  onOpenInvoiceInFinance,
}: {
  onOpenInvoiceInFinance?: () => void;
}) {
  const [viewMode, setViewMode] = useState<'list' | 'form' | 'detail'>('list');
  const [quotations, setQuotations] = useState<QuotationDto[]>([]);
  const [selectedQuotation, setSelectedQuotation] =
    useState<QuotationDto | null>(null);
  const [editingQuotationId, setEditingQuotationId] = useState<number | null>(
    null
  );

  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [catalogServices, setCatalogServices] = useState<
    CatalogServiceOption[]
  >([]);
  const [settings, setSettings] = useState<BusinessSettings | null>(null);

  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // List filters
  const [search, setSearch] = useState('');
  const [filterCompanyId, setFilterCompanyId] = useState('ALL');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');

  // Form state
  const [formCompanyId, setFormCompanyId] = useState('');
  const [formIssueDate, setFormIssueDate] = useState(getTodayIso());
  const [formValidUntil, setFormValidUntil] = useState(
    addDays(getTodayIso(), 30)
  );
  const [formStatus, setFormStatus] = useState<'Brouillon' | 'Envoyé'>(
    'Brouillon'
  );
  const [formDiscountPercent, setFormDiscountPercent] = useState('0');
  const [formAdditionalFees, setFormAdditionalFees] = useState('0');
  const [formAdditionalFeesLabel, setFormAdditionalFeesLabel] = useState('');
  const [formAdditionalFeesTvaRate, setFormAdditionalFeesTvaRate] =
    useState('20');
  const [formAdditionalFeesExempt, setFormAdditionalFeesExempt] =
    useState(false);
  const [formPaymentTerms, setFormPaymentTerms] = useState('');
  const [formConditions, setFormConditions] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formLines, setFormLines] = useState<DraftLine[]>([]);
  const [selectedCatalogServiceId, setSelectedCatalogServiceId] = useState('');
  const [savingForm, setSavingForm] = useState(false);

  // Preview PDF modal
  const [previewQuotation, setPreviewQuotation] = useState<{
    id: number;
    reference: string;
  } | null>(null);

  // Delete confirmation modal
  const [confirmDeleteQuote, setConfirmDeleteQuote] =
    useState<QuotationDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [convertingId, setConvertingId] = useState<number | null>(null);
  const loadRequestIdRef = useRef(0);

  // Business Settings Modal
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState<BusinessSettings | null>(
    null
  );
  const [savingSettings, setSavingSettings] = useState(false);

  const loadBootstrapData = useCallback(async () => {
    const [compRes, svcRes, setRes] = await Promise.all([
      apiRequest<{ items: CompanyOption[] }>(
        '/api/admin/clients?pageSize=200&status=ALL'
      ),
      apiRequest<{ items: CatalogServiceOption[] }>(
        '/api/admin/catalog/services?pageSize=200&status=ACTIVE'
      ),
      apiRequest<{ settings: BusinessSettings }>(
        '/api/admin/settings/business'
      ),
    ]);
    setCompanies(compRes.items);
    setCatalogServices(svcRes.items);
    setSettings(setRes.settings);
    return {
      companies: compRes.items,
      services: svcRes.items,
      settings: setRes.settings,
    };
  }, []);

  const loadQuotations = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '15',
      });
      if (filterCompanyId !== 'ALL') qs.set('companyId', filterCompanyId);
      if (filterStatus !== 'ALL') qs.set('status', filterStatus);
      if (filterDateFrom) qs.set('dateFrom', filterDateFrom);
      if (filterDateTo) qs.set('dateTo', filterDateTo);
      if (search.trim()) qs.set('search', search.trim());

      const res = await apiRequest<{
        items: QuotationDto[];
        total: number;
        totalPages: number;
      }>(`/api/admin/quotations?${qs.toString()}`);

      if (requestId !== loadRequestIdRef.current) return;

      setQuotations(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      if (requestId !== loadRequestIdRef.current) return;
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger la liste des devis.',
      });
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [page, filterCompanyId, filterStatus, filterDateFrom, filterDateTo, search]);

  useEffect(() => {
    void loadBootstrapData().catch(() => {});
  }, [loadBootstrapData]);

  useEffect(() => {
    void loadQuotations();
  }, [loadQuotations]);

  const openNewQuotation = () => {
    const today = getTodayIso();
    const validityDays = settings?.quotationValidityDays ?? 30;
    const defaultTva = String(settings?.defaultTvaRate ?? 20);
    setEditingQuotationId(null);
    setFormCompanyId(companies[0] ? String(companies[0].id) : '');
    setFormIssueDate(today);
    setFormValidUntil(addDays(today, validityDays));
    setFormStatus('Brouillon');
    setFormDiscountPercent('0');
    setFormAdditionalFees('0');
    setFormAdditionalFeesLabel('');
    setFormAdditionalFeesTvaRate(defaultTva);
    setFormAdditionalFeesExempt(false);
    setFormPaymentTerms(settings?.defaultPaymentTerms || '');
    setFormConditions(settings?.defaultConditions || '');
    setFormNotes('');
    setFormLines([
      {
        key: newLineKey(),
        serviceId: null,
        categoryName: 'Prestation personnalisée',
        label: '',
        description: '',
        quantity: '1',
        unitLabel: 'Forfait',
        pricingMode: 'MANUAL',
        unitPrice: '',
        discountPercent: '0',
        tvaRate: defaultTva,
        isTvaExempt: false,
      },
    ]);
    setSelectedCatalogServiceId('');
    setViewMode('form');
  };

  const openEditQuotation = async (quotationId: number) => {
    try {
      const res = await apiRequest<{ quotation: QuotationDto }>(
        `/api/admin/quotations/${quotationId}`
      );
      const q = res.quotation;
      if (q.status !== 'Brouillon') {
        setNotice({
          type: 'error',
          text: 'Seuls les devis au statut Brouillon peuvent être modifiés.',
        });
        return;
      }
      setEditingQuotationId(q.id);
      setFormCompanyId(String(q.companyId));
      setFormIssueDate(q.issueDate);
      setFormValidUntil(q.validUntil || '');
      setFormStatus('Brouillon');
      setFormDiscountPercent(String(q.discountPercent ?? 0));
      setFormAdditionalFees(String(q.additionalFees ?? 0));
      setFormAdditionalFeesLabel(q.additionalFeesLabel || '');
      setFormAdditionalFeesTvaRate(String(q.additionalFeesTvaRate ?? 20));
      setFormAdditionalFeesExempt(Boolean(q.additionalFeesIsTvaExempt));
      setFormPaymentTerms(q.paymentTerms || '');
      setFormConditions(q.conditions || '');
      setFormNotes(q.notes || '');
      setFormLines(
        (q.items || []).map((it) => ({
          key: newLineKey(),
          serviceId: it.serviceId,
          categoryName: it.categoryName || 'Prestation personnalisée',
          label: it.label,
          description: it.description || '',
          quantity: String(it.quantity),
          unitLabel: it.unitLabel || 'Forfait',
          pricingMode: it.pricingMode,
          unitPrice: String(it.unitPrice),
          discountPercent: String(it.discountPercent),
          tvaRate: String(it.tvaRate),
          isTvaExempt: Boolean(it.isTvaExempt),
        }))
      );
      setViewMode('form');
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger ce devis.',
      });
    }
  };

  const openDetailQuotation = async (quotationId: number) => {
    try {
      const res = await apiRequest<{ quotation: QuotationDto }>(
        `/api/admin/quotations/${quotationId}`
      );
      setSelectedQuotation(res.quotation);
      setViewMode('detail');
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger le détail du devis.',
      });
    }
  };

  const handleAddCatalogLine = () => {
    const svc = catalogServices.find(
      (s) => String(s.id) === selectedCatalogServiceId
    );
    if (!svc) return;
    const defaultTva = String(settings?.defaultTvaRate ?? 20);
    setFormLines((prev) => [
      ...prev,
      {
        key: newLineKey(),
        serviceId: svc.id,
        categoryName: svc.categoryName || 'Catalogue',
        label: svc.name,
        description: svc.description || '',
        quantity: '1',
        unitLabel: svc.unitLabel || 'Forfait',
        pricingMode: svc.pricingMode,
        unitPrice:
          svc.defaultPrice !== null && svc.defaultPrice !== undefined
            ? String(svc.defaultPrice)
            : '',
        discountPercent: '0',
        tvaRate: defaultTva,
        isTvaExempt: false,
      },
    ]);
    setSelectedCatalogServiceId('');
  };

  const handleAddCustomLine = () => {
    const defaultTva = String(settings?.defaultTvaRate ?? 20);
    setFormLines((prev) => [
      ...prev,
      {
        key: newLineKey(),
        serviceId: null,
        categoryName: 'Prestation personnalisée',
        label: '',
        description: '',
        quantity: '1',
        unitLabel: 'Forfait',
        pricingMode: 'MANUAL',
        unitPrice: '',
        discountPercent: '0',
        tvaRate: defaultTva,
        isTvaExempt: false,
      },
    ]);
  };

  const updateFormLine = (
    key: string,
    patch: Partial<DraftLine>
  ) => {
    setFormLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, ...patch } : l))
    );
  };

  const removeFormLine = (key: string) => {
    setFormLines((prev) => prev.filter((l) => l.key !== key));
  };

  // Client-side estimate only for visual preview; server remains authoritative
  const estimatedTotals = useMemo(() => {
    let grossCents = 0;
    let lineDiscountCents = 0;
    const lineNets: Array<{ netCents: number; tvaRate: number; exempt: boolean }> =
      [];

    for (const line of formLines) {
      const qty = Math.max(0, Number(line.quantity) || 0);
      const puCents = Math.round(Math.max(0, Number(line.unitPrice) || 0) * 100);
      const disc = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
      const tva = line.isTvaExempt
        ? 0
        : Math.min(100, Math.max(0, Number(line.tvaRate) || 0));

      const g = Math.round(qty * puCents);
      const d = Math.round((g * disc) / 100);
      const net = g - d;
      grossCents += g;
      lineDiscountCents += d;
      lineNets.push({ netCents: net, tvaRate: tva, exempt: line.isTvaExempt });
    }

    const afterLine = grossCents - lineDiscountCents;
    const globalDisc = Math.min(
      100,
      Math.max(0, Number(formDiscountPercent) || 0)
    );
    const globalDiscountCents = Math.round((afterLine * globalDisc) / 100);

    let taxableLines = 0;
    let tvaCents = 0;
    for (const ln of lineNets) {
      const share =
        afterLine > 0 ? Math.round((ln.netCents * globalDiscountCents) / afterLine) : 0;
      const base = Math.max(0, ln.netCents - share);
      taxableLines += base;
      if (!ln.exempt) {
        tvaCents += Math.round((base * ln.tvaRate) / 100);
      }
    }

    const feesCents = Math.round(
      Math.max(0, Number(formAdditionalFees) || 0) * 100
    );
    const feesTvaRate = formAdditionalFeesExempt
      ? 0
      : Math.min(100, Math.max(0, Number(formAdditionalFeesTvaRate) || 0));
    const feesTvaCents = Math.round((feesCents * feesTvaRate) / 100);

    const subtotalHt = (grossCents + feesCents) / 100;
    const discountAmount = (lineDiscountCents + globalDiscountCents) / 100;
    const taxableBase = (taxableLines + feesCents) / 100;
    const tvaAmount = (tvaCents + feesTvaCents) / 100;
    const totalTtc = (taxableLines + feesCents + tvaCents + feesTvaCents) / 100;

    return { subtotalHt, discountAmount, taxableBase, tvaAmount, totalTtc };
  }, [
    formLines,
    formDiscountPercent,
    formAdditionalFees,
    formAdditionalFeesTvaRate,
    formAdditionalFeesExempt,
  ]);

  const handleSubmitQuotation = async (
    e: FormEvent,
    overrideStatus?: 'Brouillon' | 'Envoyé'
  ) => {
    e.preventDefault();
    setSavingForm(true);
    setNotice(null);

    try {
      if (!formCompanyId) {
        throw new Error('Veuillez sélectionner une entreprise cliente.');
      }
      if (formLines.length === 0) {
        throw new Error('Ajoutez au moins une ligne de prestation.');
      }

      const itemsPayload = formLines.map((l, idx) => {
        if (l.unitPrice.trim() === '' || Number.isNaN(Number(l.unitPrice))) {
          throw new Error(
            `Ligne ${idx + 1} (« ${l.label || 'Sans titre'} ») : veuillez saisir le prix unitaire HT.`
          );
        }
        return {
          serviceId: l.serviceId,
          categoryName: l.categoryName,
          label: l.label.trim(),
          description: l.description.trim() || null,
          quantity: Number(l.quantity),
          unitLabel: l.unitLabel.trim() || 'Forfait',
          pricingMode: l.pricingMode,
          unitPrice: Number(l.unitPrice),
          discountPercent: Number(l.discountPercent || 0),
          tvaRate: l.isTvaExempt ? 0 : Number(l.tvaRate || 0),
          isTvaExempt: l.isTvaExempt,
        };
      });

      const payload = {
        companyId: Number(formCompanyId),
        issueDate: formIssueDate,
        validUntil: formValidUntil || null,
        status: overrideStatus ?? formStatus,
        discountPercent: Number(formDiscountPercent || 0),
        additionalFees: Number(formAdditionalFees || 0),
        additionalFeesLabel: formAdditionalFeesLabel.trim() || null,
        additionalFeesTvaRate: formAdditionalFeesExempt
          ? 0
          : Number(formAdditionalFeesTvaRate || 0),
        additionalFeesIsTvaExempt: formAdditionalFeesExempt,
        paymentTerms: formPaymentTerms.trim() || null,
        conditions: formConditions.trim() || null,
        notes: formNotes.trim() || null,
        items: itemsPayload,
      };

      let saved: QuotationDto;
      if (editingQuotationId) {
        const res = await apiRequest<{ quotation: QuotationDto }>(
          `/api/admin/quotations/${editingQuotationId}`,
          { method: 'PUT', body: JSON.stringify(payload) }
        );
        saved = res.quotation;
        setNotice({
          type: 'success',
          text: `Devis ${saved.reference} mis à jour.`,
        });
      } else {
        const res = await apiRequest<{ quotation: QuotationDto }>(
          '/api/admin/quotations',
          { method: 'POST', body: JSON.stringify(payload) }
        );
        saved = res.quotation;
        setNotice({
          type: 'success',
          text: `Devis ${saved.reference} généré avec succès.`,
        });
      }

      setSelectedQuotation(saved);
      setViewMode('detail');
      await loadQuotations();
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Erreur lors de la sauvegarde du devis.',
      });
    } finally {
      setSavingForm(false);
    }
  };

  const handleStatusChange = async (
    quotationId: number,
    status: QuotationStatus
  ) => {
    setNotice(null);
    try {
      const res = await apiRequest<{ quotation: QuotationDto }>(
        `/api/admin/quotations/${quotationId}/status`,
        { method: 'PATCH', body: JSON.stringify({ status }) }
      );
      if (selectedQuotation?.id === quotationId) {
        setSelectedQuotation(res.quotation);
      }
      setNotice({
        type: 'success',
        text: `Statut du devis ${res.quotation.reference} modifié en « ${status} ».`,
      });
      await loadQuotations();
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors du changement de statut.',
      });
    }
  };

  const handleDuplicate = async (quotationId: number) => {
    setNotice(null);
    try {
      const res = await apiRequest<{ quotation: QuotationDto }>(
        `/api/admin/quotations/${quotationId}/duplicate`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setNotice({
        type: 'success',
        text: `Devis dupliqué sous la référence ${res.quotation.reference}.`,
      });
      setSelectedQuotation(res.quotation);
      setViewMode('detail');
      await loadQuotations();
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la duplication du devis.',
      });
    }
  };

  const handleConvertToInvoice = async (quotation: QuotationDto) => {
    if (quotation.linkedInvoice || convertingId === quotation.id) return;
    setConvertingId(quotation.id);
    setNotice(null);
    try {
      const res = await apiRequest<{
        invoice: { id: number; reference: string; status: string };
        quotation: QuotationDto;
      }>(`/api/admin/quotations/${quotation.id}/convert-to-invoice`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (selectedQuotation?.id === quotation.id) {
        setSelectedQuotation(res.quotation);
      }
      setQuotations((prev) =>
        prev.map((item) => (item.id === quotation.id ? res.quotation : item))
      );
      setNotice({
        type: 'success',
        text: `Devis ${res.quotation.reference} converti en facture ${res.invoice.reference} (${res.invoice.status}).`,
      });
      await loadQuotations();
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Impossible de convertir ce devis en facture.',
      });
    } finally {
      setConvertingId(null);
    }
  };

  const handleDeleteDraft = async () => {
    if (!confirmDeleteQuote || deleting) return;
    const target = confirmDeleteQuote;
    setDeleting(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok?: boolean;
        deletedId?: number;
        reference?: string;
      }>(`/api/admin/quotations/${target.id}`, {
        method: 'DELETE',
      });

      if (!res?.ok || res.deletedId !== target.id) {
        throw new Error('La suppression du devis n’a pas été confirmée par le serveur.');
      }

      const deletedOnLastItemOfPage = quotations.length <= 1 && page > 1;
      setQuotations((prev) => prev.filter((item) => item.id !== target.id));
      setTotal((prev) => Math.max(0, prev - 1));

      if (selectedQuotation?.id === target.id) {
        setSelectedQuotation(null);
        setViewMode('list');
      }
      if (editingQuotationId === target.id) {
        setEditingQuotationId(null);
        if (viewMode === 'form') {
          setViewMode('list');
        }
      }
      if (previewQuotation?.id === target.id) {
        setPreviewQuotation(null);
      }

      setConfirmDeleteQuote(null);
      setNotice({
        type: 'success',
        text: `Brouillon ${res.reference || target.reference} supprimé.`,
      });

      if (deletedOnLastItemOfPage) {
        setPage((p) => Math.max(1, p - 1));
      } else {
        await loadQuotations();
      }
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Impossible de supprimer ce devis.',
      });
      setConfirmDeleteQuote(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleLogoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !settingsForm) return;
    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(file.type)) {
      setNotice({
        type: 'error',
        text: 'Format non pris en charge. Importez un fichier PNG ou JPG.',
      });
      return;
    }
    if (file.size > 320 * 1024) {
      setNotice({
        type: 'error',
        text: 'Le logo doit peser moins de 320 Ko.',
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSettingsForm({ ...settingsForm, logoUrl: reader.result });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settingsForm) return;
    setSavingSettings(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ settings: BusinessSettings }>(
        '/api/admin/settings/business',
        { method: 'PUT', body: JSON.stringify(settingsForm) }
      );
      setSettings(res.settings);
      setSettingsModalOpen(false);
      setNotice({
        type: 'success',
        text: 'Informations du cabinet et paramètres des devis enregistrés.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la sauvegarde des paramètres.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  // ================= VIEW: CREATE / EDIT FORM =================
  if (viewMode === 'form') {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retour</span>
            </button>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {editingQuotationId ? 'Modifier un devis (Brouillon)' : 'Nouveau devis'}
              </h2>
              <p className="text-xs text-slate-500">
                Calculs HT, remises, TVA multi-taux et TTC validés côté serveur
              </p>
            </div>
          </div>
        </div>

        {notice && (
          <div
            className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <form onSubmit={(e) => handleSubmitQuotation(e)} className="space-y-6">
          {/* Header Meta */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
            <div className="md:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">
                Entreprise cliente *
              </label>
              <select
                required
                value={formCompanyId}
                onChange={(e) => setFormCompanyId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
              >
                <option value="" disabled>
                  Sélectionner un client...
                </option>
                {companies.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.companyName} — IF {c.ifNumber}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Date d'émission *
              </label>
              <input
                type="date"
                required
                value={formIssueDate}
                onChange={(e) => setFormIssueDate(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Valable jusqu'au
              </label>
              <input
                type="date"
                value={formValidUntil}
                onChange={(e) => setFormValidUntil(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
              />
            </div>
          </div>

          {/* Add Service Controls */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Lignes de prestations
                </h3>
                <p className="text-xs text-slate-500">
                  Ajoutez une prestation du catalogue ou une ligne personnalisée,
                  saisissez le prix unitaire HT et la TVA applicable.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedCatalogServiceId}
                  onChange={(e) => setSelectedCatalogServiceId(e.target.value)}
                  aria-label="Choisir une prestation du catalogue"
                  className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white w-full sm:w-auto sm:max-w-xs"
                >
                  <option value="">Choisir dans le catalogue...</option>
                  {catalogServices.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      [{s.categoryName || 'Catalogue'}] {s.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedCatalogServiceId}
                  onClick={handleAddCatalogLine}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Ajouter du catalogue</span>
                </button>
                <button
                  type="button"
                  onClick={handleAddCustomLine}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Ligne personnalisée</span>
                </button>
              </div>
            </div>

            {formLines.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
                Aucune ligne ajoutée. Sélectionnez une prestation du catalogue ou
                créez une ligne personnalisée.
              </div>
            ) : (
              <div className="space-y-3">
                {formLines.map((line, index) => {
                  const qty = Math.max(0, Number(line.quantity) || 0);
                  const pu = Math.max(0, Number(line.unitPrice) || 0);
                  const disc = Math.min(
                    100,
                    Math.max(0, Number(line.discountPercent) || 0)
                  );
                  const gross = qty * pu;
                  const netHt = gross - (gross * disc) / 100;

                  return (
                    <div
                      key={line.key}
                      className="border border-slate-200 rounded-md p-4 bg-slate-50/40 space-y-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-700">
                          Ligne {index + 1} · {line.categoryName}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeFormLine(line.key)}
                          className="inline-flex items-center gap-1 text-red-700 hover:text-red-900"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Retirer</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                        <div className="md:col-span-4">
                          <label className="block text-slate-600 mb-1">
                            Libellé *
                          </label>
                          <input
                            type="text"
                            required
                            value={line.label}
                            onChange={(e) =>
                              updateFormLine(line.key, { label: e.target.value })
                            }
                            placeholder="Intitulé de la prestation"
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded"
                          />
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-slate-600 mb-1">
                            Qté *
                          </label>
                          <input
                            type="number"
                            required
                            step="0.01"
                            min="0.01"
                            value={line.quantity}
                            onChange={(e) =>
                              updateFormLine(line.key, {
                                quantity: e.target.value,
                              })
                            }
                            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono tabular-nums"
                          />
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-slate-600 mb-1">
                            P.U. HT (DH) *
                          </label>
                          <input
                            type="number"
                            required
                            step="0.01"
                            min="0"
                            value={line.unitPrice}
                            onChange={(e) =>
                              updateFormLine(line.key, {
                                unitPrice: e.target.value,
                              })
                            }
                            placeholder="0.00"
                            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono tabular-nums"
                          />
                        </div>

                        <div className="md:col-span-1">
                          <label className="block text-slate-600 mb-1">
                            Remise %
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="100"
                            value={line.discountPercent}
                            onChange={(e) =>
                              updateFormLine(line.key, {
                                discountPercent: e.target.value,
                              })
                            }
                            className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded font-mono tabular-nums"
                          />
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-slate-600 mb-1">
                            Régime TVA
                          </label>
                          <select
                            value={
                              line.isTvaExempt ? 'EXEMPT' : line.tvaRate
                            }
                            onChange={(e) => {
                              if (e.target.value === 'EXEMPT') {
                                updateFormLine(line.key, {
                                  isTvaExempt: true,
                                  tvaRate: '0',
                                });
                              } else {
                                updateFormLine(line.key, {
                                  isTvaExempt: false,
                                  tvaRate: e.target.value,
                                });
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                          >
                            {TVA_OPTIONS.map((rate) => (
                              <option key={rate} value={String(rate)}>
                                TVA {rate}%
                              </option>
                            ))}
                            <option value="EXEMPT">Exonéré de TVA</option>
                          </select>
                        </div>

                        <div className="md:col-span-1 text-right">
                          <span className="block text-slate-600 mb-1">
                            Net HT
                          </span>
                          <span className="inline-block py-1.5 font-mono tabular-nums font-semibold text-slate-900">
                            {formatMad(netHt)}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        <div className="md:col-span-3">
                          <input
                            type="text"
                            value={line.description}
                            onChange={(e) =>
                              updateFormLine(line.key, {
                                description: e.target.value,
                              })
                            }
                            placeholder="Description complémentaire affichée sous le libellé sur le devis PDF (optionnel)..."
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded"
                          />
                        </div>
                        <div>
                          <input
                            type="text"
                            value={line.unitLabel}
                            onChange={(e) =>
                              updateFormLine(line.key, {
                                unitLabel: e.target.value,
                              })
                            }
                            placeholder="Unité (Forfait, Mois...)"
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Discounts, Additional Fees, Notes & Totals */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 text-xs">
              <h3 className="text-sm font-semibold text-slate-900">
                Remise globale, frais additionnels et conditions
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Remise globale (%)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={formDiscountPercent}
                    onChange={(e) => setFormDiscountPercent(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Frais additionnels (DH)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formAdditionalFees}
                    onChange={(e) => setFormAdditionalFees(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Libellé des frais
                  </label>
                  <input
                    type="text"
                    value={formAdditionalFeesLabel}
                    onChange={(e) => setFormAdditionalFeesLabel(e.target.value)}
                    placeholder="Débours, timbre..."
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    TVA sur frais
                  </label>
                  <select
                    value={
                      formAdditionalFeesExempt
                        ? 'EXEMPT'
                        : formAdditionalFeesTvaRate
                    }
                    onChange={(e) => {
                      if (e.target.value === 'EXEMPT') {
                        setFormAdditionalFeesExempt(true);
                        setFormAdditionalFeesTvaRate('0');
                      } else {
                        setFormAdditionalFeesExempt(false);
                        setFormAdditionalFeesTvaRate(e.target.value);
                      }
                    }}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    {TVA_OPTIONS.map((rate) => (
                      <option key={rate} value={String(rate)}>
                        TVA {rate}%
                      </option>
                    ))}
                    <option value="EXEMPT">Exonéré</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Modalités de règlement
                </label>
                <textarea
                  rows={2}
                  value={formPaymentTerms}
                  onChange={(e) => setFormPaymentTerms(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Notes pour le client
                  </label>
                  <textarea
                    rows={3}
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="Précisions complémentaires sur la mission..."
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Conditions particulières
                  </label>
                  <textarea
                    rows={3}
                    value={formConditions}
                    onChange={(e) => setFormConditions(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>
            </div>

            {/* Live Totals & Save Actions */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Récapitulatif financier
                </h3>
                <dl className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-slate-600">Total HT brut</dt>
                    <dd className="font-mono tabular-nums text-slate-900">
                      {formatMad(estimatedTotals.subtotalHt)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-600">Remises</dt>
                    <dd className="font-mono tabular-nums text-slate-900">
                      - {formatMad(estimatedTotals.discountAmount)}
                    </dd>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-slate-100 font-medium">
                    <dt className="text-slate-700">Base imposable HT</dt>
                    <dd className="font-mono tabular-nums text-slate-900">
                      {formatMad(estimatedTotals.taxableBase)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-600">Total TVA</dt>
                    <dd className="font-mono tabular-nums text-slate-900">
                      {formatMad(estimatedTotals.tvaAmount)}
                    </dd>
                  </div>
                  <div className="flex justify-between pt-3 border-t border-slate-200 text-sm font-semibold text-navy-900">
                    <dt>Total TTC</dt>
                    <dd className="font-mono tabular-nums">
                      {formatMad(estimatedTotals.totalTtc)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="space-y-2">
                <button
                  type="submit"
                  disabled={savingForm}
                  onClick={() => setFormStatus('Brouillon')}
                  className="w-full py-2.5 px-4 rounded-md text-xs font-medium border border-navy-900 text-navy-900 bg-white hover:bg-slate-50 disabled:opacity-60"
                >
                  {savingForm
                    ? 'Enregistrement...'
                    : editingQuotationId
                      ? 'Enregistrer le brouillon'
                      : 'Enregistrer comme brouillon'}
                </button>
                {!editingQuotationId && (
                  <button
                    type="button"
                    disabled={savingForm}
                    onClick={(e) => handleSubmitQuotation(e, 'Envoyé')}
                    className="w-full py-2.5 px-4 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                  >
                    Créer et marquer « Envoyé »
                  </button>
                )}
              </div>
            </div>
          </div>
        </form>
      </div>
    );
  }

  // ================= VIEW: DETAIL =================
  if (viewMode === 'detail' && selectedQuotation) {
    const q = selectedQuotation;
    const isDraft = q.status === 'Brouillon';

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 print:hidden"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Liste des devis</span>
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {q.reference}
                </span>
                <span aria-hidden="true">·</span>
                <StatusText status={q.status} />
              </div>
              <h2 className="text-lg font-semibold text-slate-900 break-words">
                {q.clientSnapshot.companyName}
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <select
              value={q.status}
              onChange={(e) =>
                handleStatusChange(q.id, e.target.value as QuotationStatus)
              }
              aria-label="Changer le statut du devis"
              className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              {QUOTATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  Statut : {st}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() =>
                setPreviewQuotation({ id: q.id, reference: q.reference })
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Aperçu PDF</span>
            </button>

            <a
              href={`/api/admin/quotations/${q.id}/pdf`}
              download={`${q.reference}.pdf`}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Télécharger PDF</span>
            </a>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Imprimer</span>
            </button>

            <button
              type="button"
              onClick={() => handleDuplicate(q.id)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Dupliquer</span>
            </button>

            {(q.status === 'Accepté' || Boolean(q.linkedInvoice)) && (
              <button
                type="button"
                disabled={Boolean(q.linkedInvoice) || convertingId === q.id}
                onClick={() => handleConvertToInvoice(q)}
                title={
                  q.linkedInvoice
                    ? `Facture déjà créée : ${q.linkedInvoice.reference}`
                    : 'Convertir ce devis accepté en facture client'
                }
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  q.linkedInvoice
                    ? 'border border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                    : 'bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-60'
                }`}
              >
                <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {convertingId === q.id
                    ? 'Conversion...'
                    : 'Convertir en facture'}
                </span>
              </button>
            )}

            {isDraft && (
              <>
                <button
                  type="button"
                  onClick={() => openEditQuotation(q.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Modifier</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteQuote(q)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium border border-red-200 text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Supprimer</span>
                </button>
              </>
            )}
          </div>
        </div>

        {notice && (
          <div
            className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between print:hidden ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Snapshot Info */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6 text-xs print-avoid-break">
          <div>
            <p className="text-slate-500">Client (instantané du devis)</p>
            <p className="font-semibold text-slate-900 mt-1">
              {q.clientSnapshot.companyName} ({q.clientSnapshot.legalForm})
            </p>
            <p className="text-slate-600 mt-0.5 font-mono tabular-nums">
              IF {q.clientSnapshot.ifNumber}
              {q.clientSnapshot.iceNumber
                ? ` · ICE ${q.clientSnapshot.iceNumber}`
                : ''}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Dates</p>
            <p className="mt-1 text-slate-800 font-mono tabular-nums">
              Émission : {formatDateCasablanca(q.issueDate)}
            </p>
            <p className="mt-0.5 text-slate-800 font-mono tabular-nums">
              Validité : {formatDateCasablanca(q.validUntil)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Montant total TTC</p>
            <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-navy-900">
              {formatMad(q.totalTtc)}
            </p>
          </div>
        </div>

        {q.linkedInvoice && (
          <div className="bg-emerald-50/60 border border-emerald-200 rounded-lg px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold text-emerald-900">
                Facture liée :
              </span>
              <span className="font-mono tabular-nums font-semibold text-navy-900">
                {q.linkedInvoice.reference}
              </span>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <StatusText status={q.linkedInvoice.status} />
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="font-mono tabular-nums text-slate-700">
                {formatMad(q.linkedInvoice.totalTtc)}
              </span>
              <span className="text-slate-500">
                ({formatDateCasablanca(q.linkedInvoice.issueDate)})
              </span>
            </div>
            {onOpenInvoiceInFinance && (
              <button
                type="button"
                onClick={onOpenInvoiceInFinance}
                className="inline-flex items-center gap-1 font-medium text-navy-900 hover:text-gold-600 self-start sm:self-auto"
              >
                <span>Voir dans Facturation</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {/* Items Table */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden print:overflow-visible">
          <div className="md:hidden print:hidden divide-y divide-slate-100 text-xs">
            {(q.items || []).map((it) => (
              <div key={it.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 break-words">
                      {it.label}
                    </p>
                    {(it.categoryName || it.description) && (
                      <p className="text-slate-500 mt-0.5 text-[11px]">
                        {[it.categoryName, it.description]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                    {formatMad(it.lineTtc)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-600 bg-slate-50 border border-slate-100 rounded p-2">
                  <span>
                    Qté : <strong className="font-mono tabular-nums text-slate-800">{it.quantity} {it.unitLabel}</strong>
                  </span>
                  <span className="text-right">
                    P.U. HT : <strong className="font-mono tabular-nums text-slate-800">{formatMad(it.unitPrice)}</strong>
                  </span>
                  <span>
                    TVA : {it.isTvaExempt ? 'Exonéré' : `${it.tvaRate}%`}
                    {it.discountPercent > 0 ? ` · Remise ${it.discountPercent}%` : ''}
                  </span>
                  <span className="text-right">
                    HT : <strong className="font-mono tabular-nums text-slate-800">{formatMad(it.lineHt)}</strong>
                  </span>
                </div>
              </div>
            ))}
            {q.additionalFees > 0 && (
              <div className="p-4 bg-slate-50/50 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">
                    {q.additionalFeesLabel || 'Frais additionnels'}
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {formatMad(
                      q.additionalFees *
                        (1 +
                          (q.additionalFeesIsTvaExempt
                            ? 0
                            : q.additionalFeesTvaRate) /
                            100)
                    )}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                  HT {formatMad(q.additionalFees)} · TVA{' '}
                  {q.additionalFeesIsTvaExempt
                    ? 'Exonéré'
                    : `${q.additionalFeesTvaRate}%`}
                </p>
              </div>
            )}
          </div>

          <div className="hidden md:block print:block overflow-x-auto print:overflow-visible">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Prestation</th>
                  <th className="py-3 px-4 text-right">Qté</th>
                  <th className="py-3 px-4 text-right">P.U. HT</th>
                  <th className="py-3 px-4 text-right">Remise</th>
                  <th className="py-3 px-4 text-right">TVA</th>
                  <th className="py-3 px-4 text-right">Total HT</th>
                  <th className="py-3 px-5 text-right">Total TTC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {(q.items || []).map((it) => (
                  <tr key={it.id}>
                    <td className="py-3.5 px-5">
                      <p className="font-semibold text-slate-900">{it.label}</p>
                      <p className="text-slate-500 mt-0.5">
                        {[it.categoryName, it.description]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {it.quantity} {it.unitLabel}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {formatMad(it.unitPrice)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {it.discountPercent > 0 ? `${it.discountPercent}%` : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {it.isTvaExempt ? 'Exonéré' : `${it.tvaRate}%`}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {formatMad(it.lineHt)}
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatMad(it.lineTtc)}
                    </td>
                  </tr>
                ))}
                {q.additionalFees > 0 && (
                  <tr className="bg-slate-50/50">
                    <td className="py-3 px-5 font-medium text-slate-900">
                      {q.additionalFeesLabel || 'Frais additionnels'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      1
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      {formatMad(q.additionalFees)}
                    </td>
                    <td className="py-3 px-4 text-right">—</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      {q.additionalFeesIsTvaExempt
                        ? 'Exonéré'
                        : `${q.additionalFeesTvaRate}%`}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      {formatMad(q.additionalFees)}
                    </td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold">
                      {formatMad(
                        q.additionalFees *
                          (1 +
                            (q.additionalFeesIsTvaExempt
                              ? 0
                              : q.additionalFeesTvaRate) /
                              100)
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Summary & Notes */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-6 space-y-4 print-avoid-break">
            {q.paymentTerms && (
              <div>
                <h4 className="font-semibold text-slate-900">
                  Modalités de règlement
                </h4>
                <p className="text-slate-600 mt-1 whitespace-pre-line">
                  {q.paymentTerms}
                </p>
              </div>
            )}
            {q.notes && (
              <div>
                <h4 className="font-semibold text-slate-900">Notes</h4>
                <p className="text-slate-600 mt-1 whitespace-pre-line">
                  {q.notes}
                </p>
              </div>
            )}
            {q.conditions && (
              <div>
                <h4 className="font-semibold text-slate-900">
                  Conditions particulières
                </h4>
                <p className="text-slate-600 mt-1 whitespace-pre-line">
                  {q.conditions}
                </p>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-2.5 print-avoid-break">
            <div className="flex justify-between">
              <span className="text-slate-600">Total HT brut</span>
              <span className="font-mono tabular-nums text-slate-900">
                {formatMad(q.subtotalHt)}
              </span>
            </div>
            {q.discountAmount > 0 && (
              <div className="flex justify-between">
                <span className="text-slate-600">Remises</span>
                <span className="font-mono tabular-nums text-slate-900">
                  - {formatMad(q.discountAmount)}
                </span>
              </div>
            )}
            <div className="flex justify-between pt-2 border-t border-slate-100 font-medium">
              <span className="text-slate-700">Base imposable HT</span>
              <span className="font-mono tabular-nums text-slate-900">
                {formatMad(q.taxableBase)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Total TVA</span>
              <span className="font-mono tabular-nums text-slate-900">
                {formatMad(q.tvaAmount)}
              </span>
            </div>
            <div className="flex justify-between pt-3 border-t border-slate-200 text-sm font-semibold text-navy-900">
              <span>Total TTC</span>
              <span className="font-mono tabular-nums">
                {formatMad(q.totalTtc)}
              </span>
            </div>
          </div>
        </div>

        <DocumentPreviewModal
          open={Boolean(previewQuotation)}
          title={
            previewQuotation ? `Devis ${previewQuotation.reference}` : ''
          }
          filename={
            previewQuotation ? `${previewQuotation.reference}.pdf` : ''
          }
          mimeType="application/pdf"
          downloadUrl={
            previewQuotation
              ? `/api/admin/quotations/${previewQuotation.id}/pdf`
              : ''
          }
          onClose={() => setPreviewQuotation(null)}
        />

        {confirmDeleteQuote && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Supprimer le brouillon
              </h3>
              <p className="text-xs text-slate-600">
                Confirmez-vous la suppression définitive du devis{' '}
                <strong className="font-mono text-slate-900">
                  {confirmDeleteQuote.reference}
                </strong>{' '}
                ?
              </p>
              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDeleteQuote(null)}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs border border-slate-200 text-slate-700 disabled:opacity-50"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDeleteDraft}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs bg-red-700 text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {deleting ? 'Suppression...' : 'Supprimer'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ================= VIEW: LIST =================
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Gestion des devis
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Numérotation séquentielle automatique · PDF SMART COMPTA · Conservation
            historique des prix
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => {
              if (settings) {
                setSettingsForm({ ...settings });
                setSettingsModalOpen(true);
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap flex-1 sm:flex-initial"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Identité & PDF</span>
          </button>
          <button
            type="button"
            onClick={openNewQuotation}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800 whitespace-nowrap flex-1 sm:flex-initial"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Nouveau devis</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="relative">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="N° devis ou client..."
            aria-label="Rechercher un devis"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
          />
        </div>

        <select
          value={filterCompanyId}
          onChange={(e) => {
            setFilterCompanyId(e.target.value);
            setPage(1);
          }}
          aria-label="Filtrer par client"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Tous les clients</option>
          {companies.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {c.companyName}
            </option>
          ))}
        </select>

        <select
          value={filterStatus}
          onChange={(e) => {
            setFilterStatus(e.target.value);
            setPage(1);
          }}
          aria-label="Filtrer par statut"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Tous statuts</option>
          {QUOTATION_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <input
          type="date"
          value={filterDateFrom}
          onChange={(e) => {
            setFilterDateFrom(e.target.value);
            setPage(1);
          }}
          aria-label="Émis à partir du"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
        />

        <input
          type="date"
          value={filterDateTo}
          onChange={(e) => {
            setFilterDateTo(e.target.value);
            setPage(1);
          }}
          aria-label="Émis jusqu'au"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
        />
      </div>

      {/* Quotations Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            {total} devis enregistré{total > 1 ? 's' : ''}
          </span>
          <button
            type="button"
            onClick={loadQuotations}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Actualiser</span>
          </button>
        </div>

        {loading && quotations.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des devis...
          </div>
        ) : quotations.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-xs text-slate-500">
              Aucun devis ne correspond à votre recherche.
            </p>
            <button
              type="button"
              onClick={openNewQuotation}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Créer un premier devis</span>
            </button>
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {quotations.map((q) => (
                <div key={q.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => openDetailQuotation(q.id)}
                        className="font-mono tabular-nums font-semibold text-navy-900 hover:underline"
                      >
                        {q.reference}
                      </button>
                      <p className="font-medium text-slate-900 mt-0.5 break-words">
                        {q.companyName}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                        IF {q.companyIf}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums font-semibold text-slate-900">
                        {formatMad(q.totalTtc)}
                      </p>
                      <StatusText status={q.status} />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="font-mono tabular-nums">
                      {formatDateCasablanca(q.issueDate)} → {formatDateCasablanca(q.validUntil)}
                    </span>
                    {q.linkedInvoice && (
                      <span className="font-mono tabular-nums text-emerald-700 font-medium">
                        {q.linkedInvoice.reference} · {q.linkedInvoice.status}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => openDetailQuotation(q.id)}
                      className="px-3 py-1.5 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50 font-medium"
                    >
                      Détail
                    </button>
                    {(q.status === 'Accepté' || Boolean(q.linkedInvoice)) && (
                      <button
                        type="button"
                        disabled={Boolean(q.linkedInvoice) || convertingId === q.id}
                        onClick={() => handleConvertToInvoice(q)}
                        className={`px-3 py-1.5 min-h-[38px] rounded font-medium transition-colors ${
                          q.linkedInvoice
                            ? 'border border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                            : 'bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-60'
                        }`}
                      >
                        {convertingId === q.id
                          ? 'Conversion...'
                          : 'Convertir en facture'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewQuotation({ id: q.id, reference: q.reference })
                      }
                      aria-label={`Aperçu PDF ${q.reference}`}
                      className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                    <a
                      href={`/api/admin/quotations/${q.id}/pdf`}
                      download={`${q.reference}.pdf`}
                      aria-label={`Télécharger PDF ${q.reference}`}
                      className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded bg-navy-900 text-white hover:bg-navy-800"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDuplicate(q.id)}
                      aria-label={`Dupliquer ${q.reference}`}
                      className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    {q.status === 'Brouillon' && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditQuotation(q.id)}
                          aria-label={`Modifier ${q.reference}`}
                          className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteQuote(q)}
                          aria-label={`Supprimer ${q.reference}`}
                          className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded border border-red-200 text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Numéro</th>
                    <th className="py-3 px-4">Entreprise cliente</th>
                    <th className="py-3 px-4">Émission · Validité</th>
                    <th className="py-3 px-4 text-right">Montant TTC</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {quotations.map((q) => (
                    <tr key={q.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5 font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openDetailQuotation(q.id)}
                          className="hover:underline"
                        >
                          {q.reference}
                        </button>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-900">
                          {q.companyName}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums">
                          IF {q.companyIf}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateCasablanca(q.issueDate)} →{' '}
                        {formatDateCasablanca(q.validUntil)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatMad(q.totalTtc)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <StatusText status={q.status} />
                        {q.linkedInvoice && (
                          <p className="mt-0.5 text-[11px] font-mono tabular-nums text-emerald-700">
                            {q.linkedInvoice.reference} · {q.linkedInvoice.status}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDetailQuotation(q.id)}
                            className="px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            Détail
                          </button>
                          {(q.status === 'Accepté' || Boolean(q.linkedInvoice)) && (
                            <button
                              type="button"
                              disabled={
                                Boolean(q.linkedInvoice) || convertingId === q.id
                              }
                              onClick={() => handleConvertToInvoice(q)}
                              title={
                                q.linkedInvoice
                                  ? `Facture déjà créée : ${q.linkedInvoice.reference}`
                                  : `Convertir ${q.reference} en facture`
                              }
                              className={`px-2.5 py-1.5 rounded font-medium transition-colors ${
                                q.linkedInvoice
                                  ? 'border border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                                  : 'bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-60'
                              }`}
                            >
                              {convertingId === q.id
                                ? 'Conversion...'
                                : 'Convertir en facture'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewQuotation({
                                id: q.id,
                                reference: q.reference,
                              })
                            }
                            aria-label={`Aperçu PDF ${q.reference}`}
                            className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          <a
                            href={`/api/admin/quotations/${q.id}/pdf`}
                            download={`${q.reference}.pdf`}
                            aria-label={`Télécharger PDF ${q.reference}`}
                            className="p-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => handleDuplicate(q.id)}
                            aria-label={`Dupliquer ${q.reference}`}
                            className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          {q.status === 'Brouillon' && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditQuotation(q.id)}
                                aria-label={`Modifier ${q.reference}`}
                                className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteQuote(q)}
                                aria-label={`Supprimer ${q.reference}`}
                                className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Page {page} / {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
              >
                Précédent
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
              >
                Suivant
              </button>
            </div>
          </div>
        )}
      </div>

      <DocumentPreviewModal
        open={Boolean(previewQuotation)}
        title={previewQuotation ? `Devis ${previewQuotation.reference}` : ''}
        filename={previewQuotation ? `${previewQuotation.reference}.pdf` : ''}
        mimeType="application/pdf"
        downloadUrl={
          previewQuotation
            ? `/api/admin/quotations/${previewQuotation.id}/pdf`
            : ''
        }
        onClose={() => setPreviewQuotation(null)}
      />

      {confirmDeleteQuote && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Supprimer le brouillon
            </h3>
            <p className="text-xs text-slate-600">
              Voulez-vous supprimer définitivement le devis{' '}
              <strong className="font-mono text-slate-900">
                {confirmDeleteQuote.reference}
              </strong>{' '}
              ?
            </p>
              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDeleteQuote(null)}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs border border-slate-200 text-slate-700 disabled:opacity-50"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDeleteDraft}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs bg-red-700 text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {deleting ? 'Suppression...' : 'Supprimer'}
                </button>
              </div>
          </div>
        </div>
      )}

      {/* Business & PDF Settings Modal */}
      {settingsModalOpen && settingsForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl max-h-[92dvh] bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">
                Identité du cabinet & Paramètres des devis PDF
              </h3>
              <button
                type="button"
                onClick={() => setSettingsModalOpen(false)}
                className="p-1.5 rounded text-slate-500 hover:text-slate-900"
                aria-label="Fermer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveSettings}
              className="p-4 sm:p-6 space-y-4 overflow-y-auto text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Raison sociale du cabinet *
                  </label>
                  <input
                    type="text"
                    required
                    value={settingsForm.cabinetName}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        cabinetName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 mb-1">
                    Logo du cabinet (PNG ou JPG, max 320 Ko)
                  </label>
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      onChange={handleLogoUpload}
                      className="text-xs text-slate-600 w-full min-w-0 max-w-full"
                    />
                    {settingsForm.logoUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setSettingsForm({ ...settingsForm, logoUrl: null })
                        }
                        className="text-red-700 hover:underline shrink-0"
                      >
                        Retirer
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    IF du cabinet
                  </label>
                  <input
                    type="text"
                    value={settingsForm.ifNumber || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        ifNumber: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    ICE du cabinet
                  </label>
                  <input
                    type="text"
                    value={settingsForm.iceNumber || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        iceNumber: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    RC du cabinet
                  </label>
                  <input
                    type="text"
                    value={settingsForm.rcNumber || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        rcNumber: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Adresse
                  </label>
                  <input
                    type="text"
                    value={settingsForm.address || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        address: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Ville
                  </label>
                  <input
                    type="text"
                    value={settingsForm.city || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        city: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Téléphone
                  </label>
                  <input
                    type="text"
                    value={settingsForm.phone || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        phone: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-medium text-slate-700 mb-1">
                    E-mail professionnel
                  </label>
                  <input
                    type="email"
                    value={settingsForm.email || ''}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        email: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Préfixe devis
                  </label>
                  <input
                    type="text"
                    required
                    value={settingsForm.quotationPrefix}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        quotationPrefix: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Validité (jours)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="365"
                    required
                    value={settingsForm.quotationValidityDays}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        quotationValidityDays: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Mention légale de pied de page PDF
                </label>
                <input
                  type="text"
                  value={settingsForm.legalNotice || ''}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      legalNotice: e.target.value,
                    })
                  }
                  placeholder="SARL au capital de ... — Patente ... — Casablanca"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Modalités de règlement par défaut
                </label>
                <textarea
                  rows={2}
                  value={settingsForm.defaultPaymentTerms || ''}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      defaultPaymentTerms: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Conditions particulières par défaut
                </label>
                <textarea
                  rows={2}
                  value={settingsForm.defaultConditions || ''}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      defaultConditions: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex flex-col-reverse sm:flex-row justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSettingsModalOpen(false)}
                  className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {savingSettings ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
