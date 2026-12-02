import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  BellRing,
  Bot,
  Building2,
  Database,
  Download,
  FileSpreadsheet,
  HardDriveUpload,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  Wallet,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FinanceSettingsTab } from '../components/finance/FinanceSettingsTab';
import { formatDateTimeCasablanca, formatFileSize } from '../utils/format';

type SettingsSectionId =
  | 'cabinet'
  | 'finance'
  | 'ai_security'
  | 'reminders'
  | 'exports'
  | 'backups';

interface BusinessSettingsDto {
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
  currency: string;
  timezone: string;
  defaultTvaRate: number;
  quotationPrefix: string;
  quotationValidityDays: number;
  defaultPaymentTerms: string | null;
  defaultConditions: string | null;
  sessionTtlHours: number;
  updatedAt: string;
}

interface AiSettingsDto {
  clientAccessEnabled: boolean;
  maxMessagesPerUser: number;
  maxMessageLength: number;
  dailyUsageLimit: number;
  enableWebSearch: boolean;
  updatedAt: string;
}

interface AiAdminUsageStatsDto {
  totalRequestsAllTime: number;
  totalRequestsToday: number;
  adminRequestsAllTime: number;
  clientRequestsAllTime: number;
  documentAnalysesAllTime: number;
  activeUsersToday: number;
}

interface TaxReminderSettingDto {
  id: number;
  ruleKey: string;
  label: string;
  enabled: boolean;
  offsetDays: number;
  categories: string[];
  companyIds: number[];
  channelInternal: boolean;
  channelEmailPrepared: boolean;
  channelWhatsappPrepared: boolean;
  updatedAt: string;
}

interface SecuritySummaryDto {
  sessionTtlHours: number;
  envControlled: boolean;
  adminConfigured: boolean;
  csrfProtectionEnabled: boolean;
  cookieMode: string;
}

interface SettingsOverviewResponse {
  business: BusinessSettingsDto;
  ai: {
    settings: AiSettingsDto;
    apiKeyConfigured: boolean;
    modelName: string;
    modelValid: boolean;
    globalUsage: AiAdminUsageStatsDto;
  };
  reminders: TaxReminderSettingDto[];
  security: SecuritySummaryDto;
}

interface BackupMetadataDto {
  filename: string;
  createdAt: string;
  sizeBytes: number;
  status: 'VALID' | 'INVALID';
  integrityResult: string;
  kind: 'MANUAL' | 'PRE_RESTORE' | 'UPLOADED';
  createdBy: string;
  notes: string | null;
}

interface BackupsListResponse {
  backups: BackupMetadataDto[];
  backupsDirectoryLabel: string;
  journalMode: string | null;
}

interface CsvExportItem {
  id: string;
  title: string;
  description: string;
  endpoint: string;
  filenamePrefix: string;
  supportsDates: boolean;
}

const CSV_EXPORTS: CsvExportItem[] = [
  {
    id: 'clients',
    title: 'Clients & entreprises',
    description:
      'Raison sociale, forme juridique, IF, ICE, RC, régime fiscal, coordonnées et statut.',
    endpoint: '/api/admin/exports/clients.csv',
    filenamePrefix: 'clients',
    supportsDates: false,
  },
  {
    id: 'quotations',
    title: 'Devis & propositions',
    description:
      'Références, dates, statuts, remises, totaux HT, TVA et montants TTC en MAD.',
    endpoint: '/api/admin/exports/quotations.csv',
    filenamePrefix: 'devis',
    supportsDates: true,
  },
  {
    id: 'invoices',
    title: 'Factures clients',
    description:
      'Factures, échéances, montants HT/TVA/TTC, encaissements, soldes restants et devis liés.',
    endpoint: '/api/admin/exports/invoices.csv',
    filenamePrefix: 'factures',
    supportsDates: true,
  },
  {
    id: 'payments',
    title: 'Paiements encaissés',
    description:
      'Numéros de reçu, factures, clients, modes de paiement, références et montants en MAD.',
    endpoint: '/api/admin/exports/payments.csv',
    filenamePrefix: 'paiements',
    supportsDates: true,
  },
  {
    id: 'expenses',
    title: 'Dépenses du cabinet',
    description:
      'Fournisseurs, catégories, statuts de règlement, dates, montants TTC et justificatifs.',
    endpoint: '/api/admin/exports/expenses.csv',
    filenamePrefix: 'depenses',
    supportsDates: true,
  },
  {
    id: 'cash-movements',
    title: 'Mouvements de trésorerie',
    description:
      'Entrées, sorties, catégories, sources, dates et montants cumulés en MAD.',
    endpoint: '/api/admin/exports/cash-movements.csv',
    filenamePrefix: 'tresorerie',
    supportsDates: true,
  },
  {
    id: 'audit-logs',
    title: "Journal d'audit",
    description:
      'Actions système, rôles, acteurs, cibles, adresses IP et horodatage complet.',
    endpoint: '/api/admin/exports/audit-logs.csv',
    filenamePrefix: 'journal_audit',
    supportsDates: true,
  },
];

const CURRENCY_OPTIONS = ['MAD', 'EUR', 'USD'];
const TIMEZONE_OPTIONS = [
  'Africa/Casablanca',
  'UTC',
  'Europe/Paris',
  'Europe/London',
  'Africa/Tunis',
];
const TVA_OPTIONS = [20, 14, 10, 7, 0];

function extractFilenameFromHeader(
  headerValue: string | null,
  fallback: string
): string {
  if (!headerValue) return fallback;
  const match = /filename="([^"]+)"/i.exec(headerValue);
  return match?.[1] || fallback;
}

async function downloadAuthenticatedFile(
  url: string,
  fallbackFilename: string
): Promise<void> {
  const response = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    headers: {
      'X-Requested-With': 'SmartCompta',
    },
  });

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as { error?: string };
      throw new Error(payload.error || `Erreur serveur (${response.status})`);
    }
    throw new Error(`Impossible de télécharger le fichier (${response.status}).`);
  }

  const blob = await response.blob();
  const filename = extractFilenameFromHeader(
    response.headers.get('content-disposition'),
    fallbackFilename
  );

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

function formatBackupKindLabel(kind: BackupMetadataDto['kind']): string {
  if (kind === 'PRE_RESTORE') return 'Sécurité pré-restauration';
  if (kind === 'UPLOADED') return 'Fichier importé';
  return 'Sauvegarde manuelle';
}

export function AdminSettingsPage() {
  const [section, setSection] = useState<SettingsSectionId>('cabinet');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Business + Security + AI + Reminders state
  const [business, setBusiness] = useState<BusinessSettingsDto | null>(null);
  const [security, setSecurity] = useState<SecuritySummaryDto | null>(null);
  const [sessionTtlInput, setSessionTtlInput] = useState('12');

  const [aiSettings, setAiSettings] = useState<AiSettingsDto | null>(null);
  const [aiMeta, setAiMeta] = useState<{
    apiKeyConfigured: boolean;
    modelName: string;
    modelValid: boolean;
    globalUsage: AiAdminUsageStatsDto;
  } | null>(null);

  const [reminders, setReminders] = useState<TaxReminderSettingDto[]>([]);

  // Saving flags
  const [savingBusiness, setSavingBusiness] = useState(false);
  const [savingSecurity, setSavingSecurity] = useState(false);
  const [savingAi, setSavingAi] = useState(false);
  const [savingRuleKey, setSavingRuleKey] = useState<string | null>(null);

  // CSV export state
  const [exportDateFrom, setExportDateFrom] = useState('');
  const [exportDateTo, setExportDateTo] = useState('');
  const [exportSearch, setExportSearch] = useState('');
  const [exportingId, setExportingId] = useState<string | null>(null);

  // Backups state
  const [backups, setBackups] = useState<BackupMetadataDto[]>([]);
  const [backupsDirLabel, setBackupsDirLabel] = useState('backups');
  const [journalMode, setJournalMode] = useState<string | null>(null);
  const [backupNotes, setBackupNotes] = useState('');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState<string | null>(
    null
  );
  const [restoreTargetFilename, setRestoreTargetFilename] = useState<
    string | null
  >(null);
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [confirmUploadRestore, setConfirmUploadRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const loadAllData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, backupsRes] = await Promise.all([
        apiRequest<SettingsOverviewResponse>('/api/admin/settings/overview'),
        apiRequest<BackupsListResponse>('/api/admin/backups'),
      ]);
      setBusiness(overviewRes.business);
      setSecurity(overviewRes.security);
      setSessionTtlInput(String(overviewRes.security.sessionTtlHours));
      setAiSettings(overviewRes.ai.settings);
      setAiMeta({
        apiKeyConfigured: overviewRes.ai.apiKeyConfigured,
        modelName: overviewRes.ai.modelName,
        modelValid: overviewRes.ai.modelValid,
        globalUsage: overviewRes.ai.globalUsage,
      });
      setReminders(overviewRes.reminders);
      setBackups(backupsRes.backups);
      setBackupsDirLabel(backupsRes.backupsDirectoryLabel);
      setJournalMode(backupsRes.journalMode);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les paramètres système.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllData();
  }, [loadAllData]);

  const handleLogoFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !business) return;

    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(file.type)) {
      setError('Veuillez sélectionner une image PNG ou JPG valide.');
      return;
    }
    if (file.size > 350 * 1024) {
      setError('Le logo ne doit pas dépasser 350 Ko.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setBusiness((prev) =>
          prev ? { ...prev, logoUrl: reader.result as string } : prev
        );
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBusiness = async (e: FormEvent) => {
    e.preventDefault();
    if (!business) return;
    setSavingBusiness(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ settings: BusinessSettingsDto }>(
        '/api/admin/settings/business',
        {
          method: 'PUT',
          body: JSON.stringify({
            cabinetName: business.cabinetName,
            legalNotice: business.legalNotice || '',
            logoUrl: business.logoUrl || '',
            address: business.address || '',
            city: business.city,
            phone: business.phone || '',
            email: business.email || '',
            ifNumber: business.ifNumber || '',
            iceNumber: business.iceNumber || '',
            rcNumber: business.rcNumber || '',
            currency: business.currency,
            timezone: business.timezone,
            defaultTvaRate: Number(business.defaultTvaRate),
            quotationPrefix: business.quotationPrefix,
            quotationValidityDays: Number(business.quotationValidityDays),
            defaultPaymentTerms: business.defaultPaymentTerms || '',
            defaultConditions: business.defaultConditions || '',
          }),
        }
      );
      setBusiness(res.settings);
      setFeedback('Paramètres du cabinet enregistrés avec succès.');
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la sauvegarde du profil cabinet.'
      );
    } finally {
      setSavingBusiness(false);
    }
  };

  const handleSaveSecurity = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSecurity(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ security: { sessionTtlHours: number } }>(
        '/api/admin/settings/security',
        {
          method: 'PUT',
          body: JSON.stringify({
            sessionTtlHours: Number(sessionTtlInput),
          }),
        }
      );
      setSecurity((prev) =>
        prev
          ? { ...prev, sessionTtlHours: res.security.sessionTtlHours }
          : prev
      );
      setBusiness((prev) =>
        prev
          ? { ...prev, sessionTtlHours: res.security.sessionTtlHours }
          : prev
      );
      setSessionTtlInput(String(res.security.sessionTtlHours));
      setFeedback(
        `Durée de session mise à jour (${res.security.sessionTtlHours} heures).`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de mettre à jour les paramètres de sécurité.'
      );
    } finally {
      setSavingSecurity(false);
    }
  };

  const handleSaveAi = async (e: FormEvent) => {
    e.preventDefault();
    if (!aiSettings) return;
    setSavingAi(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ settings: AiSettingsDto }>(
        '/api/admin/ai/settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            clientAccessEnabled: aiSettings.clientAccessEnabled,
            maxMessagesPerUser: Number(aiSettings.maxMessagesPerUser),
            maxMessageLength: Number(aiSettings.maxMessageLength),
            dailyUsageLimit: Number(aiSettings.dailyUsageLimit),
            enableWebSearch: aiSettings.enableWebSearch,
          }),
        }
      );
      setAiSettings(res.settings);
      setFeedback("Configuration de l'Assistant IA enregistrée avec succès.");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Impossible d'enregistrer les paramètres de l'Assistant IA."
      );
    } finally {
      setSavingAi(false);
    }
  };

  const handleSaveReminderRule = async (rule: TaxReminderSettingDto) => {
    setSavingRuleKey(rule.ruleKey);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ setting: TaxReminderSettingDto }>(
        `/api/admin/deadlines/reminder-settings/${encodeURIComponent(rule.ruleKey)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            label: rule.label,
            enabled: rule.enabled,
            offsetDays: Number(rule.offsetDays),
            channelInternal: rule.channelInternal,
            channelEmailPrepared: rule.channelEmailPrepared,
            channelWhatsappPrepared: rule.channelWhatsappPrepared,
          }),
        }
      );
      setReminders((prev) =>
        prev.map((item) =>
          item.ruleKey === rule.ruleKey ? res.setting : item
        )
      );
      setFeedback(`Règle de rappel « ${res.setting.label} » mise à jour.`);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de mettre à jour la règle de rappel.'
      );
    } finally {
      setSavingRuleKey(null);
    }
  };

  const handleExportCsv = async (item: CsvExportItem) => {
    setExportingId(item.id);
    setError(null);
    setFeedback(null);
    try {
      const params = new URLSearchParams();
      if (item.supportsDates && exportDateFrom) {
        params.set('dateFrom', exportDateFrom);
      }
      if (item.supportsDates && exportDateTo) {
        params.set('dateTo', exportDateTo);
      }
      if (exportSearch.trim()) {
        params.set('search', exportSearch.trim());
      }
      const query = params.toString();
      const url = query ? `${item.endpoint}?${query}` : item.endpoint;
      await downloadAuthenticatedFile(
        url,
        `smart_compta_${item.filenamePrefix}.csv`
      );
      setFeedback(`Export CSV « ${item.title} » téléchargé.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Erreur lors de la génération de l'export CSV."
      );
    } finally {
      setExportingId(null);
    }
  };

  const refreshBackups = async () => {
    const backupsRes = await apiRequest<BackupsListResponse>(
      '/api/admin/backups'
    );
    setBackups(backupsRes.backups);
    setBackupsDirLabel(backupsRes.backupsDirectoryLabel);
    setJournalMode(backupsRes.journalMode);
  };

  const handleCreateBackup = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingBackup(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ backup: BackupMetadataDto }>(
        '/api/admin/backups',
        {
          method: 'POST',
          body: JSON.stringify({
            notes: backupNotes.trim() || undefined,
          }),
        }
      );
      setBackupNotes('');
      await refreshBackups();
      setFeedback(
        `Sauvegarde créée et validée : ${res.backup.filename} (${formatFileSize(res.backup.sizeBytes)}).`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de créer la sauvegarde.'
      );
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDownloadBackup = async (filename: string) => {
    setDownloadingBackup(filename);
    setError(null);
    try {
      await downloadAuthenticatedFile(
        `/api/admin/backups/${encodeURIComponent(filename)}/download`,
        filename
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible de télécharger cette sauvegarde.'
      );
    } finally {
      setDownloadingBackup(null);
    }
  };

  const handleConfirmRestoreExisting = async () => {
    if (!restoreTargetFilename) return;
    setRestoring(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: true;
        restoredFrom: string;
        safetyBackup: BackupMetadataDto;
      }>(
        `/api/admin/backups/${encodeURIComponent(restoreTargetFilename)}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ confirmation: 'RESTAURER' }),
        }
      );
      setRestoreTargetFilename(null);
      await loadAllData();
      setFeedback(
        `Base restaurée depuis ${res.restoredFrom}. Sauvegarde de sécurité créée : ${res.safetyBackup.filename}.`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la restauration de la base de données.'
      );
      setRestoreTargetFilename(null);
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmRestoreUpload = async () => {
    if (!pendingUploadFile) return;
    setRestoring(true);
    setError(null);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append('file', pendingUploadFile);
      formData.append('confirmation', 'RESTAURER');

      const res = await apiRequest<{
        ok: true;
        restoredFrom: string;
        safetyBackup: BackupMetadataDto;
      }>('/api/admin/backups/restore-upload', {
        method: 'POST',
        body: formData,
      });
      setConfirmUploadRestore(false);
      setPendingUploadFile(null);
      if (uploadInputRef.current) {
        uploadInputRef.current.value = '';
      }
      await loadAllData();
      setFeedback(
        `Base restaurée depuis le fichier importé (${res.restoredFrom}). Sauvegarde de sécurité : ${res.safetyBackup.filename}.`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Le fichier importé a été rejeté ou la restauration a échoué.'
      );
      setConfirmUploadRestore(false);
    } finally {
      setRestoring(false);
    }
  };

  const navTabs: Array<{
    id: SettingsSectionId;
    label: string;
    icon: typeof Building2;
  }> = [
    { id: 'cabinet', label: 'Cabinet & Profil', icon: Building2 },
    { id: 'finance', label: 'Finance & Trésorerie', icon: Wallet },
    { id: 'ai_security', label: 'IA & Sécurité', icon: ShieldCheck },
    { id: 'reminders', label: 'Rappels fiscaux', icon: BellRing },
    { id: 'exports', label: 'Exports CSV', icon: FileSpreadsheet },
    { id: 'backups', label: 'Sauvegarde & Restauration', icon: Database },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Administration système, Exports & Sauvegardes
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Configuration centralisée du cabinet, règles de sécurité, exports comptables CSV et sauvegardes WAL vérifiées.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAllData()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 whitespace-nowrap shrink-0 w-full sm:w-auto disabled:opacity-60"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Actualiser</span>
        </button>
      </div>

      {/* Section Navigation */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap border-b border-slate-200 pb-3">
        {navTabs.map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSection(tab.id);
                setError(null);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-navy-900 text-white border border-navy-900'
                  : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 text-xs text-emerald-800">
          {feedback}
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-500">
          Chargement de la configuration du cabinet...
        </div>
      ) : (
        <>
          {/* ================= 1. CABINET & PROFIL ================= */}
          {section === 'cabinet' && business && (
            <form
              onSubmit={handleSaveBusiness}
              className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-6 text-xs"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Identité juridique, localisation & paramètres commerciaux
                  </h3>
                  <p className="text-slate-500 mt-0.5">
                    Dernière mise à jour :{' '}
                    {formatDateTimeCasablanca(business.updatedAt)}
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={savingBusiness}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-navy-900 text-white font-medium hover:bg-navy-800 whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {savingBusiness
                      ? 'Enregistrement...'
                      : 'Enregistrer le profil'}
                  </span>
                </button>
              </div>

              {/* Logo & Identity */}
              <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
                <div className="lg:col-span-1 border border-slate-200 rounded-md p-4 bg-slate-50/60 space-y-3">
                  <span className="block font-medium text-slate-700">
                    Logo du cabinet (PDF)
                  </span>
                  {business.logoUrl ? (
                    <div className="space-y-2">
                      <img
                        src={business.logoUrl}
                        alt="Logo cabinet"
                        className="h-16 max-w-full object-contain bg-white border border-slate-200 rounded p-1.5"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setBusiness({ ...business, logoUrl: null })
                        }
                        className="inline-flex items-center gap-1 text-red-700 hover:underline"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        <span>Retirer le logo</span>
                      </button>
                    </div>
                  ) : (
                    <p className="text-slate-400">Aucun logo configuré</p>
                  )}
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer">
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Importer PNG / JPG</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      onChange={handleLogoFileChange}
                      className="sr-only"
                    />
                  </label>
                </div>

                <div className="lg:col-span-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Raison sociale du cabinet *
                    </label>
                    <input
                      type="text"
                      required
                      value={business.cabinetName}
                      onChange={(e) =>
                        setBusiness({
                          ...business,
                          cabinetName: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      E-mail professionnel
                    </label>
                    <input
                      type="email"
                      value={business.email || ''}
                      onChange={(e) =>
                        setBusiness({ ...business, email: e.target.value })
                      }
                      placeholder="contact@cabinet.ma"
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Téléphone
                    </label>
                    <input
                      type="text"
                      value={business.phone || ''}
                      onChange={(e) =>
                        setBusiness({ ...business, phone: e.target.value })
                      }
                      placeholder="+212 5 22 ..."
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Ville
                    </label>
                    <input
                      type="text"
                      value={business.city}
                      onChange={(e) =>
                        setBusiness({ ...business, city: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-medium text-slate-700 mb-1">
                      Adresse complète
                    </label>
                    <input
                      type="text"
                      value={business.address || ''}
                      onChange={(e) =>
                        setBusiness({ ...business, address: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                </div>
              </div>

              {/* Tax Identifiers */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Identifiant Fiscal (IF)
                  </label>
                  <input
                    type="text"
                    value={business.ifNumber || ''}
                    onChange={(e) =>
                      setBusiness({ ...business, ifNumber: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    ICE
                  </label>
                  <input
                    type="text"
                    value={business.iceNumber || ''}
                    onChange={(e) =>
                      setBusiness({ ...business, iceNumber: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Registre de Commerce (RC)
                  </label>
                  <input
                    type="text"
                    value={business.rcNumber || ''}
                    onChange={(e) =>
                      setBusiness({ ...business, rcNumber: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              {/* Currency, Timezone, TVA & Quotations */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Devise comptable
                  </label>
                  <select
                    value={business.currency}
                    onChange={(e) =>
                      setBusiness({ ...business, currency: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white font-mono"
                  >
                    {CURRENCY_OPTIONS.map((curr) => (
                      <option key={curr} value={curr}>
                        {curr}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Fuseau horaire
                  </label>
                  <select
                    value={business.timezone}
                    onChange={(e) =>
                      setBusiness({ ...business, timezone: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    TVA par défaut (%)
                  </label>
                  <select
                    value={business.defaultTvaRate}
                    onChange={(e) =>
                      setBusiness({
                        ...business,
                        defaultTvaRate: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white font-mono"
                  >
                    {TVA_OPTIONS.map((rate) => (
                      <option key={rate} value={rate}>
                        {rate}%
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Préfixe des devis *
                  </label>
                  <input
                    type="text"
                    required
                    value={business.quotationPrefix}
                    onChange={(e) =>
                      setBusiness({
                        ...business,
                        quotationPrefix: e.target.value.toUpperCase(),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Validité devis (jours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={business.quotationValidityDays}
                    onChange={(e) =>
                      setBusiness({
                        ...business,
                        quotationValidityDays: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              {/* Terms & Legal Notices */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Modalités de paiement par défaut
                  </label>
                  <textarea
                    rows={3}
                    value={business.defaultPaymentTerms || ''}
                    onChange={(e) =>
                      setBusiness({
                        ...business,
                        defaultPaymentTerms: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Conditions générales des devis
                  </label>
                  <textarea
                    rows={3}
                    value={business.defaultConditions || ''}
                    onChange={(e) =>
                      setBusiness({
                        ...business,
                        defaultConditions: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Mentions légales du cabinet
                  </label>
                  <textarea
                    rows={3}
                    value={business.legalNotice || ''}
                    onChange={(e) =>
                      setBusiness({ ...business, legalNotice: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>
            </form>
          )}

          {/* ================= 2. FINANCE & TRÉSORERIE ================= */}
          {section === 'finance' && <FinanceSettingsTab />}

          {/* ================= 3. IA & SÉCURITÉ ================= */}
          {section === 'ai_security' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
              {/* Security Settings Card */}
              <form
                onSubmit={handleSaveSecurity}
                className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5"
              >
                <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Sessions & Politique de sécurité
                    </h3>
                    <p className="text-slate-500 mt-0.5">
                      Contrôle de la durée de validité des sessions et état des protections serveur.
                    </p>
                  </div>
                  <ShieldCheck
                    className="h-5 w-5 text-navy-900 shrink-0"
                    aria-hidden="true"
                  />
                </div>

                <div>
                  <label
                    htmlFor="session-ttl-input"
                    className="block font-medium text-slate-700 mb-1"
                  >
                    Durée de session (heures, entre 1 et 168 h)
                  </label>
                  <input
                    id="session-ttl-input"
                    type="number"
                    min={1}
                    max={168}
                    required
                    value={sessionTtlInput}
                    onChange={(e) => setSessionTtlInput(e.target.value)}
                    className="w-full max-w-xs px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                  />
                  <p className="text-slate-500 mt-1">
                    S'applique aux nouvelles connexions administrateur et client.
                  </p>
                </div>

                {security && (
                  <div className="border border-slate-200 rounded-md divide-y divide-slate-100 bg-slate-50/50">
                    <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-600">Cookies d'authentification</span>
                      <span className="font-mono font-medium text-slate-900">
                        {security.cookieMode} · SameSite=Lax
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-600">Protection CSRF API</span>
                      <span className="font-medium text-emerald-700">
                        {security.csrfProtectionEnabled ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-600">Identifiants administrateur</span>
                      <span className="font-medium text-slate-900">
                        {security.envControlled
                          ? 'Pilotés par variables serveur'
                          : security.adminConfigured
                          ? 'Compte enregistré en base (scrypt)'
                          : 'Non initialisé'}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingSecurity}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white font-medium hover:bg-navy-800 whitespace-nowrap shrink-0 w-full sm:w-auto disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {savingSecurity
                        ? 'Enregistrement...'
                        : 'Enregistrer la sécurité'}
                    </span>
                  </button>
                </div>
              </form>

              {/* AI Configuration Card */}
              {aiSettings && aiMeta && (
                <form
                  onSubmit={handleSaveAi}
                  className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5"
                >
                  <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Assistant Comptable IA (Configuration serveur)
                      </h3>
                      <p className="text-slate-500 mt-0.5">
                        Les clés API sont exclusivement gérées côté serveur et ne sont jamais exposées au navigateur.
                      </p>
                    </div>
                    <Bot
                      className="h-5 w-5 text-navy-900 shrink-0"
                      aria-hidden="true"
                    />
                  </div>

                  <div className="border border-slate-200 rounded-md divide-y divide-slate-100 bg-slate-50/50">
                    <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-600">Clé API Gemini serveur</span>
                      <span
                        className={`font-medium ${
                          aiMeta.apiKeyConfigured
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {aiMeta.apiKeyConfigured
                          ? 'Configurée (masquée)'
                          : 'Non configurée'}
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-600">Modèle actif</span>
                      <span className="font-mono font-medium text-slate-900">
                        {aiMeta.modelName}
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-600">Requêtes totales / aujourd'hui</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {aiMeta.globalUsage.totalRequestsAllTime} /{' '}
                        {aiMeta.globalUsage.totalRequestsToday}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={aiSettings.clientAccessEnabled}
                        onChange={(e) =>
                          setAiSettings({
                            ...aiSettings,
                            clientAccessEnabled: e.target.checked,
                          })
                        }
                      />
                      <span className="font-medium text-slate-800">
                        Autoriser l'accès à l'Assistant IA depuis le Portail Client
                      </span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={aiSettings.enableWebSearch}
                        onChange={(e) =>
                          setAiSettings({
                            ...aiSettings,
                            enableWebSearch: e.target.checked,
                          })
                        }
                      />
                      <span className="font-medium text-slate-800">
                        Activer la recherche réglementaire / fiscale en ligne
                      </span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        Quota quotidien / utilisateur
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        value={aiSettings.dailyUsageLimit}
                        onChange={(e) =>
                          setAiSettings({
                            ...aiSettings,
                            dailyUsageLimit: Number(e.target.value),
                          })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        Max messages / utilisateur
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        value={aiSettings.maxMessagesPerUser}
                        onChange={(e) =>
                          setAiSettings({
                            ...aiSettings,
                            maxMessagesPerUser: Number(e.target.value),
                          })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        Longueur max (caractères)
                      </label>
                      <input
                        type="number"
                        min={100}
                        max={20000}
                        value={aiSettings.maxMessageLength}
                        onChange={(e) =>
                          setAiSettings({
                            ...aiSettings,
                            maxMessageLength: Number(e.target.value),
                          })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingAi}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white font-medium hover:bg-navy-800 whitespace-nowrap shrink-0 w-full sm:w-auto disabled:opacity-60"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {savingAi ? 'Enregistrement...' : 'Enregistrer la config IA'}
                      </span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* ================= 4. RAPPELS FISCAUX ================= */}
          {section === 'reminders' && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5 text-xs">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Préférences d'automatisation des rappels fiscaux
                </h3>
                <p className="text-slate-500 mt-0.5">
                  Configurez les délais d'alerte avant/après échéance et les canaux de notification.
                </p>
              </div>

              {reminders.length === 0 ? (
                <p className="text-slate-500 py-4">
                  Aucune règle de rappel enregistrée.
                </p>
              ) : (
                <div className="space-y-3">
                  {reminders.map((rule) => (
                    <div
                      key={rule.ruleKey}
                      className="border border-slate-200 rounded-md p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            id={`rule-${rule.ruleKey}`}
                            checked={rule.enabled}
                            onChange={(e) =>
                              setReminders((prev) =>
                                prev.map((r) =>
                                  r.ruleKey === rule.ruleKey
                                    ? { ...r, enabled: e.target.checked }
                                    : r
                                )
                              )
                            }
                          />
                          <label
                            htmlFor={`rule-${rule.ruleKey}`}
                            className="font-semibold text-slate-900 cursor-pointer"
                          >
                            {rule.label}
                          </label>
                          <span className="font-mono text-slate-400">
                            ({rule.ruleKey})
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 pt-1 text-slate-700">
                          <label className="inline-flex items-center gap-1.5">
                            <span>Décalage (jours) :</span>
                            <input
                              type="number"
                              min={-90}
                              max={90}
                              value={rule.offsetDays}
                              onChange={(e) =>
                                setReminders((prev) =>
                                  prev.map((r) =>
                                    r.ruleKey === rule.ruleKey
                                      ? {
                                          ...r,
                                          offsetDays: Number(e.target.value),
                                        }
                                      : r
                                  )
                                )
                              }
                              className="w-20 px-2 py-1 border border-slate-200 rounded font-mono tabular-nums"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={rule.channelInternal}
                              onChange={(e) =>
                                setReminders((prev) =>
                                  prev.map((r) =>
                                    r.ruleKey === rule.ruleKey
                                      ? {
                                          ...r,
                                          channelInternal: e.target.checked,
                                        }
                                      : r
                                  )
                                )
                              }
                            />
                            <span>Notification interne</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={rule.channelEmailPrepared}
                              onChange={(e) =>
                                setReminders((prev) =>
                                  prev.map((r) =>
                                    r.ruleKey === rule.ruleKey
                                      ? {
                                          ...r,
                                          channelEmailPrepared:
                                            e.target.checked,
                                        }
                                      : r
                                  )
                                )
                              }
                            />
                            <span>E-mail préparé</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={rule.channelWhatsappPrepared}
                              onChange={(e) =>
                                setReminders((prev) =>
                                  prev.map((r) =>
                                    r.ruleKey === rule.ruleKey
                                      ? {
                                          ...r,
                                          channelWhatsappPrepared:
                                            e.target.checked,
                                        }
                                      : r
                                  )
                                )
                              }
                            />
                            <span>WhatsApp préparé</span>
                          </label>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleSaveReminderRule(rule)}
                        disabled={savingRuleKey === rule.ruleKey}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] lg:min-h-0 rounded-md bg-navy-900 text-white font-medium hover:bg-navy-800 whitespace-nowrap shrink-0 w-full lg:w-auto disabled:opacity-60"
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {savingRuleKey === rule.ruleKey
                            ? 'Sauvegarde...'
                            : 'Enregistrer'}
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ================= 5. EXPORTS CSV ================= */}
          {section === 'exports' && (
            <div className="space-y-5 text-xs">
              <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Exports comptables et administratifs CSV
                  </h3>
                  <p className="text-slate-500 mt-0.5">
                    Encodage UTF-8 avec BOM compatible Excel, montants en MAD, échappement strict et protection contre l'injection de formules.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                  <div>
                    <label
                      htmlFor="csv-date-from"
                      className="block font-medium text-slate-700 mb-1"
                    >
                      Date de début (optionnelle)
                    </label>
                    <input
                      id="csv-date-from"
                      type="date"
                      value={exportDateFrom}
                      onChange={(e) => setExportDateFrom(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="csv-date-to"
                      className="block font-medium text-slate-700 mb-1"
                    >
                      Date de fin (optionnelle)
                    </label>
                    <input
                      id="csv-date-to"
                      type="date"
                      value={exportDateTo}
                      onChange={(e) => setExportDateTo(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="csv-search"
                      className="block font-medium text-slate-700 mb-1"
                    >
                      Filtre mot-clé (optionnel)
                    </label>
                    <input
                      id="csv-search"
                      type="text"
                      value={exportSearch}
                      onChange={(e) => setExportSearch(e.target.value)}
                      placeholder="Référence, client, IF..."
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {CSV_EXPORTS.map((item) => (
                  <div
                    key={item.id}
                    className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <h4 className="text-sm font-semibold text-slate-900">
                        {item.title}
                      </h4>
                      <p className="text-slate-500 leading-relaxed">
                        {item.description}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {item.supportsDates
                          ? 'Filtres de dates et mot-clé appliqués'
                          : 'Filtre mot-clé appliqué'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleExportCsv(item)}
                      disabled={exportingId === item.id}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white font-medium hover:bg-navy-800 whitespace-nowrap shrink-0 w-full sm:w-auto disabled:opacity-60"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {exportingId === item.id ? 'Export...' : 'Exporter CSV'}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ================= 6. SAUVEGARDE & RESTAURATION ================= */}
          {section === 'backups' && (
            <div className="space-y-6 text-xs">
              {/* Backup Creation & Info */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <form
                  onSubmit={handleCreateBackup}
                  className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Créer une sauvegarde SQLite (WAL-safe)
                      </h3>
                      <p className="text-slate-500 mt-0.5">
                        Utilise l'API de sauvegarde en ligne SQLite et vérifie systématiquement{' '}
                        <span className="font-mono">PRAGMA integrity_check</span>.
                      </p>
                    </div>
                    <Database
                      className="h-5 w-5 text-navy-900 shrink-0"
                      aria-hidden="true"
                    />
                  </div>

                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="text-slate-500">Mode journalisation :</span>
                      <span className="font-mono font-semibold text-slate-900 uppercase">
                        {journalMode || 'WAL'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Répertoire persistant :</span>
                      <span className="font-mono font-medium text-slate-900">
                        /{backupsDirLabel}
                      </span>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="backup-notes-input"
                      className="block font-medium text-slate-700 mb-1"
                    >
                      Note de sauvegarde (optionnelle)
                    </label>
                    <input
                      id="backup-notes-input"
                      type="text"
                      maxLength={240}
                      value={backupNotes}
                      onChange={(e) => setBackupNotes(e.target.value)}
                      placeholder="Ex. Clôture mensuelle, avant mise à jour tarifaire..."
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={creatingBackup}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-navy-900 text-white font-medium hover:bg-navy-800 whitespace-nowrap shrink-0 disabled:opacity-60"
                    >
                      <Database className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {creatingBackup
                          ? 'Sauvegarde en cours...'
                          : 'Créer une sauvegarde'}
                      </span>
                    </button>
                  </div>
                </form>

                {/* Upload & Restore Card */}
                <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Restaurer depuis un fichier .sqlite externe
                      </h3>
                      <p className="text-slate-500 mt-0.5">
                        Le fichier est validé avant toute modification et une sauvegarde automatique de sécurité est créée avant la bascule.
                      </p>
                    </div>
                    <HardDriveUpload
                      className="h-5 w-5 text-amber-700 shrink-0"
                      aria-hidden="true"
                    />
                  </div>

                  <div className="border border-amber-200 bg-amber-50 rounded-md p-3 text-amber-900 leading-relaxed">
                    Attention : une restauration remplace les données actives par le contenu du fichier sélectionné. Les sauvegardes existantes ne sont jamais supprimées automatiquement.
                  </div>

                  <div className="space-y-3 min-w-0">
                    <input
                      ref={uploadInputRef}
                      type="file"
                      accept=".sqlite,application/x-sqlite3,application/octet-stream"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        setPendingUploadFile(file);
                      }}
                      className="block w-full max-w-full overflow-hidden text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border file:border-slate-200 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={!pendingUploadFile || restoring}
                        onClick={() => setConfirmUploadRestore(true)}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-red-700 text-white font-medium hover:bg-red-800 whitespace-nowrap shrink-0 w-full sm:w-auto disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Restaurer le fichier importé</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Backups History Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Historique des sauvegardes ({backups.length})
                    </h3>
                    <p className="text-slate-500 mt-0.5">
                      Téléchargez une archive ou restaurez un instantané vérifié.
                    </p>
                  </div>
                </div>

                {backups.length === 0 ? (
                  <div className="p-8 text-center text-slate-500">
                    Aucune sauvegarde enregistrée pour le moment.
                  </div>
                ) : (
                  <>
                    <div className="md:hidden divide-y divide-slate-100 text-xs">
                      {backups.map((b) => (
                        <div key={b.filename} className="p-4 space-y-2.5">
                          <div className="min-w-0">
                            <p className="font-mono font-medium text-slate-900 break-all">
                              {b.filename}
                            </p>
                            {b.notes && (
                              <p className="text-slate-500 mt-0.5">{b.notes}</p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                            <span>{formatBackupKindLabel(b.kind)}</span>
                            <span className="font-mono tabular-nums">
                              {formatFileSize(b.sizeBytes)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono tabular-nums text-slate-500">
                              {formatDateTimeCasablanca(b.createdAt)}
                            </span>
                            <span
                              className={`font-medium ${
                                b.status === 'VALID'
                                  ? 'text-emerald-700'
                                  : 'text-red-700'
                              }`}
                            >
                              {b.status === 'VALID'
                                ? 'Valide (integrity_check ok)'
                                : `Invalide (${b.integrityResult})`}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => void handleDownloadBackup(b.filename)}
                              disabled={downloadingBackup === b.filename}
                              className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 min-h-[38px] rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                {downloadingBackup === b.filename
                                  ? 'Envoi...'
                                  : 'Télécharger'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={b.status !== 'VALID' || restoring}
                              onClick={() => setRestoreTargetFilename(b.filename)}
                              className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 min-h-[38px] rounded border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Restaurer</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                            <th className="py-3 px-4">Fichier</th>
                            <th className="py-3 px-4">Type</th>
                            <th className="py-3 px-4">Date</th>
                            <th className="py-3 px-4 text-right">Taille</th>
                            <th className="py-3 px-4">Intégrité</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {backups.map((b) => (
                            <tr key={b.filename} className="hover:bg-slate-50/70">
                              <td className="py-3 px-4">
                                <p className="font-mono font-medium text-slate-900">
                                  {b.filename}
                                </p>
                                {b.notes && (
                                  <p className="text-slate-500 mt-0.5">
                                    {b.notes}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                                {formatBackupKindLabel(b.kind)}
                              </td>
                              <td className="py-3 px-4 text-slate-600 font-mono tabular-nums whitespace-nowrap">
                                {formatDateTimeCasablanca(b.createdAt)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                                {formatFileSize(b.sizeBytes)}
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                <span
                                  className={`font-medium ${
                                    b.status === 'VALID'
                                      ? 'text-emerald-700'
                                      : 'text-red-700'
                                  }`}
                                >
                                  {b.status === 'VALID'
                                    ? 'Valide (integrity_check ok)'
                                    : `Invalide (${b.integrityResult})`}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDownloadBackup(b.filename)
                                    }
                                    disabled={downloadingBackup === b.filename}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
                                  >
                                    <Download
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    <span>
                                      {downloadingBackup === b.filename
                                        ? 'Envoi...'
                                        : 'Télécharger'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={b.status !== 'VALID' || restoring}
                                    onClick={() =>
                                      setRestoreTargetFilename(b.filename)
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 whitespace-nowrap disabled:opacity-50"
                                  >
                                    <RotateCcw
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    <span>Restaurer</span>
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
            </div>
          )}
        </>
      )}

      {/* Restore Confirmation: Existing Backup */}
      <ConfirmDialog
        open={Boolean(restoreTargetFilename)}
        title="Confirmer la restauration de la base de données"
        description={`Vous êtes sur le point de restaurer la base active depuis « ${restoreTargetFilename ?? ''} ». Une sauvegarde de sécurité sera créée automatiquement avant l'opération. Toutes les modifications effectuées après cet instantané seront remplacées.`}
        confirmLabel="Restaurer la base"
        tone="danger"
        requireMatchValue="RESTAURER"
        requireMatchLabel='Saisissez exactement « RESTAURER » pour confirmer l’opération'
        loading={restoring}
        onConfirm={handleConfirmRestoreExisting}
        onCancel={() => {
          if (!restoring) setRestoreTargetFilename(null);
        }}
      />

      {/* Restore Confirmation: Uploaded Backup */}
      <ConfirmDialog
        open={confirmUploadRestore && Boolean(pendingUploadFile)}
        title="Restaurer depuis un fichier importé"
        description={`Le fichier « ${pendingUploadFile?.name ?? ''} » sera d'abord vérifié (en-tête SQLite, intégrité PRAGMA et schéma SMART COMPTA), puis une sauvegarde automatique de sécurité sera créée avant la restauration.`}
        confirmLabel="Valider et restaurer"
        tone="danger"
        requireMatchValue="RESTAURER"
        requireMatchLabel='Saisissez exactement « RESTAURER » pour confirmer l’opération'
        loading={restoring}
        onConfirm={handleConfirmRestoreUpload}
        onCancel={() => {
          if (!restoring) setConfirmUploadRestore(false);
        }}
      />
    </div>
  );
}
