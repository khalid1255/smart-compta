import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Cloud,
  RefreshCw,
  Link2,
  Unlink,
  FolderSync,
  Eye,
  Download,
  CheckCircle2,
  AlertTriangle,
  Search,
  ExternalLink,
  X,
  UserCheck,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { ConfirmDialog } from '../ConfirmDialog';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import type { CompanyOption } from '../../types/ged';
import {
  LEGAL_DOCUMENT_CATEGORIES,
  type AdminLegalDocumentsOverviewResponse,
  type GoogleDriveStatusDto,
  type LegalDocumentCategory,
  type LegalDocumentDto,
} from '../../types/legalDossier';
import { formatDateTimeCasablanca, formatFileSize } from '../../utils/format';

interface GoogleDriveAdminPanelProps {
  companies: CompanyOption[];
  initialOAuthMessage?: { type: 'success' | 'error'; message: string } | null;
}

export function GoogleDriveAdminPanel({
  companies,
  initialOAuthMessage = null,
}: GoogleDriveAdminPanelProps) {
  const [status, setStatus] = useState<GoogleDriveStatusDto | null>(null);
  const [overview, setOverview] =
    useState<AdminLegalDocumentsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [folderIdInput, setFolderIdInput] = useState('');
  const [savingFolder, setSavingFolder] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(initialOAuthMessage);

  // Filters
  const [matchFilter, setMatchFilter] = useState<string>('NEEDS_REVIEW');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Preview & Assignment modal
  const [previewDoc, setPreviewDoc] = useState<LegalDocumentDto | null>(null);
  const [assignDoc, setAssignDoc] = useState<LegalDocumentDto | null>(null);
  const [assignCompanyId, setAssignCompanyId] = useState<string>('');
  const [assignCategory, setAssignCategory] = useState<LegalDocumentCategory>(
    LEGAL_DOCUMENT_CATEGORIES[0]
  );
  const [assignTitle, setAssignTitle] = useState('');
  const [assignNotes, setAssignNotes] = useState('');
  const [savingAssign, setSavingAssign] = useState(false);

  useEffect(() => {
    if (initialOAuthMessage) {
      setNotice(initialOAuthMessage);
    }
  }, [initialOAuthMessage]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (matchFilter !== 'ALL') qs.set('matchStatus', matchFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const [st, ov] = await Promise.all([
        apiRequest<GoogleDriveStatusDto>('/api/admin/google-drive/status'),
        apiRequest<AdminLegalDocumentsOverviewResponse>(
          `/api/admin/legal-dossier/documents?${qs.toString()}`
        ),
      ]);
      setStatus(st);
      setFolderIdInput((prev) => prev || st.rootFolderId || '');
      setOverview(ov);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors du chargement de la configuration Google Drive.',
      });
    } finally {
      setLoading(false);
    }
  }, [matchFilter, categoryFilter, searchQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleStartOAuth = async () => {
    setStartingOAuth(true);
    setNotice(null);
    setPendingAuthUrl(null);
    try {
      const res = await apiRequest<{
        authorizationUrl: string;
        redirectUri: string;
      }>('/api/admin/google-drive/oauth/start', { method: 'POST' });

      setPendingAuthUrl(res.authorizationUrl);
      try {
        if (window.top && window.top !== window.self) {
          window.top.location.assign(res.authorizationUrl);
          return;
        }
        window.location.assign(res.authorizationUrl);
      } catch {
        // Cross-origin iframe prevented programmatic top navigation; user can click the explicit target="_top" link rendered below.
      }
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de démarrer l’authentification Google Drive.',
      });
    } finally {
      setStartingOAuth(false);
    }
  };

  const handleSaveFolder = async (e: FormEvent) => {
    e.preventDefault();
    setSavingFolder(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        rootFolderId: string;
        rootFolderName: string | null;
        status: GoogleDriveStatusDto;
      }>('/api/admin/google-drive/config', {
        method: 'POST',
        body: JSON.stringify({ rootFolderId: folderIdInput.trim() }),
      });
      setStatus(res.status);
      setNotice({
        type: 'success',
        message: res.rootFolderName
          ? `Dossier partagé vérifié : « ${res.rootFolderName} ».`
          : 'Identifiant du dossier partagé enregistré.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de sauvegarder cet identifiant de dossier.',
      });
    } finally {
      setSavingFolder(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        filesScanned: number;
        matchedCount: number;
        ambiguousCount: number;
        unmatchedCount: number;
        missingCount: number;
      }>('/api/admin/legal-dossier/sync', { method: 'POST' });
      setNotice({
        type: 'success',
        message: `Synchronisation terminée : ${res.filesScanned} fichier(s) analysé(s) — ${res.matchedCount} classé(s), ${res.ambiguousCount} ambigu(s), ${res.unmatchedCount} non identifié(s).`,
      });
      await loadAll();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Échec de la synchronisation Google Drive.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ status: GoogleDriveStatusDto }>(
        '/api/admin/google-drive/disconnect',
        { method: 'POST' }
      );
      setStatus(res.status);
      setDisconnectOpen(false);
      setNotice({
        type: 'success',
        message:
          'Compte Google Drive déconnecté et jeton chiffré supprimé du serveur.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la déconnexion.',
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const openAssignModal = (doc: LegalDocumentDto) => {
    setAssignDoc(doc);
    setAssignCompanyId(
      doc.companyId
        ? String(doc.companyId)
        : doc.candidateCompanyIds[0]
          ? String(doc.candidateCompanyIds[0])
          : ''
    );
    setAssignCategory(doc.legalCategory);
    setAssignTitle(doc.title);
    setAssignNotes(doc.adminNotes || '');
  };

  const handleSaveAssign = async (e: FormEvent) => {
    e.preventDefault();
    if (!assignDoc) return;
    setSavingAssign(true);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/legal-dossier/documents/${assignDoc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          companyId: assignCompanyId ? Number(assignCompanyId) : null,
          legalCategory: assignCategory,
          title: assignTitle.trim(),
          adminNotes: assignNotes.trim() || null,
        }),
      });
      setAssignDoc(null);
      setNotice({
        type: 'success',
        message: 'Document juridique affecté et classé.',
      });
      await loadAll();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible d'enregistrer l'affectation.",
      });
    } finally {
      setSavingAssign(false);
    }
  };

  const companyById = new Map(companies.map((c) => [c.id, c]));

  return (
    <div className="space-y-6">
      {notice && (
        <div
          className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Server configuration warning when Google OAuth secrets are missing */}
      {status && !status.oauthConfigured && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-5 space-y-2 text-xs text-amber-950">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 text-amber-700" />
            <span>Configuration serveur Google OAuth 2.0 requise</span>
          </div>
          <p className="text-amber-900 leading-relaxed">
            L’authentification Google Drive s’exécute exclusivement côté serveur. Ajoutez les variables d’environnement suivantes sur votre serveur (Fly.io Secrets) sans jamais les exposer au frontend :
          </p>
          <p className="font-mono text-[11px] text-amber-900">
            Variables manquantes : {status.missingEnvVars.join(', ')}
          </p>
          {status.expectedRedirectUri && (
            <p className="text-[11px] text-amber-900">
              URI de redirection autorisée à déclarer dans Google Cloud Console :{' '}
              <span className="font-mono font-semibold">
                {status.expectedRedirectUri}
              </span>
            </p>
          )}
        </div>
      )}

      {/* Connection & Shared Folder Card */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-10 w-10 rounded-md bg-navy-900 text-gold-400 flex items-center justify-center shrink-0">
              <Cloud className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Connexion Google Drive — Dossier juridique partagé
                </h2>
                {status?.connected ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Connecté
                  </span>
                ) : (
                  <span className="text-xs font-medium text-slate-500">
                    Non connecté
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5 break-words">
                {status?.connected
                  ? `Compte cabinet connecté : ${status.googleEmail || 'Compte Google'}${status.lastSyncAt ? ` · Dernière synchro : ${formatDateTimeCasablanca(status.lastSyncAt)}` : ''}`
                  : 'Connectez le compte Google Drive du cabinet pour analyser le dossier partagé unique et classer les actes par entreprise.'}
              </p>
              {status?.lastSyncError && (
                <p className="text-xs text-red-700 mt-1 break-words">
                  Dernière erreur : {status.lastSyncError}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {status?.connected ? (
              <>
                <button
                  type="button"
                  onClick={handleSync}
                  disabled={syncing || !status.rootFolderId}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50"
                >
                  <FolderSync
                    className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {syncing
                      ? 'Synchronisation...'
                      : 'Synchroniser depuis Drive'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectOpen(true)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  <span>Déconnecter</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleStartOAuth}
                disabled={startingOAuth || !status?.oauthConfigured}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50"
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>
                  {startingOAuth
                    ? 'Préparation OAuth...'
                    : 'Connecter Google Drive (OAuth 2.0)'}
                </span>
              </button>
            )}
          </div>
        </div>

        {pendingAuthUrl && (
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <span className="text-slate-700">
              Si la redirection automatique ne s’ouvre pas dans cet onglet, ouvrez l’écran de consentement Google :
            </span>
            <a
              href={pendingAuthUrl}
              target="_top"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded-md font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap"
            >
              <span>Autoriser sur Google</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        )}

        <form
          onSubmit={handleSaveFolder}
          className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-end gap-3"
        >
          <div className="flex-1">
            <label
              htmlFor="drive-root-folder-id"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Identifiant du dossier partagé Google Drive (Folder ID)
              {status?.rootFolderName && (
                <span className="ml-2 font-normal text-slate-500">
                  — Dossier actuel : « {status.rootFolderName} »
                </span>
              )}
            </label>
            <input
              id="drive-root-folder-id"
              type="text"
              value={folderIdInput}
              onChange={(e) => setFolderIdInput(e.target.value)}
              placeholder="Ex. 1AbCdEfGhIjKlMnOpQrStUvWxYz"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
            />
          </div>
          <button
            type="submit"
            disabled={savingFolder || !folderIdInput.trim()}
            className="w-full sm:w-auto px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            {savingFolder ? 'Vérification...' : 'Enregistrer le dossier'}
          </button>
        </form>
      </section>

      {/* Summary KPIs */}
      {overview && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Documents juridiques indexés</p>
            <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
              {overview.counts.total}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Rattachés à une entreprise</p>
            <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-emerald-700">
              {overview.counts.matched}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Correspondances ambiguës</p>
            <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-amber-700">
              {overview.counts.ambiguous}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">À identifier manuellement</p>
            <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-800">
              {overview.counts.unmatched}
            </p>
          </div>
        </div>
      )}

      {/* Triage & Legal Index Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Révision des correspondances & index juridique
            </h3>
            <p className="text-xs text-slate-500">
              Les fichiers ambigus ou non reconnus restent isolés ici jusqu’à votre affectation manuelle.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
            <select
              value={matchFilter}
              onChange={(e) => setMatchFilter(e.target.value)}
              className="w-full sm:w-auto px-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="NEEDS_REVIEW">
                À vérifier (Ambigus & Non identifiés)
              </option>
              <option value="ALL">Tous les documents</option>
              <option value="AMBIGUOUS">Ambigus uniquement</option>
              <option value="UNMATCHED">Non identifiés uniquement</option>
              <option value="MATCHED">Détection automatique</option>
              <option value="MANUAL">Affectation manuelle</option>
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full sm:w-auto px-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="ALL">Toutes catégories</option>
              {LEGAL_DOCUMENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSearchQuery(searchInput);
              }}
              className="flex items-center gap-1.5 w-full sm:w-auto"
            >
              <div className="relative flex-1 sm:flex-none">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Rechercher..."
                  className="w-full sm:w-44 pl-8 pr-2.5 py-2 sm:py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <button
                type="button"
                onClick={loadAll}
                aria-label="Actualiser"
                className="p-2 sm:p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500">Chargement...</div>
        ) : !overview || overview.items.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Aucun document dans cette file de filtre.
          </div>
        ) : (
          <>
            {/* Mobile cards (< md) */}
            <div className="md:hidden divide-y divide-slate-200">
              {overview.items.map((doc) => (
                <div key={doc.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-words">
                        {doc.title}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 break-all mt-0.5">
                        {doc.driveSubfolderName
                          ? `${doc.driveSubfolderName} / ${doc.driveName}`
                          : doc.driveName}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-medium text-[11px] ${
                        doc.matchStatus === 'AMBIGUOUS'
                          ? 'text-amber-700'
                          : doc.matchStatus === 'UNMATCHED'
                            ? 'text-red-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {doc.matchStatus === 'AMBIGUOUS'
                        ? 'Ambigu'
                        : doc.matchStatus === 'UNMATCHED'
                          ? 'Non identifié'
                          : doc.matchStatus === 'MANUAL'
                            ? 'Validé'
                            : 'Identifié'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                    <span>{doc.legalCategory}</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {doc.fileSize !== null
                        ? formatFileSize(doc.fileSize)
                        : 'Google Doc'}
                    </span>
                  </div>

                  {doc.companyName ? (
                    <p className="text-xs text-slate-800">
                      <span className="font-medium">{doc.companyName}</span>{' '}
                      <span className="font-mono text-[11px] text-slate-500">
                        (IF {doc.companyIf})
                      </span>
                    </p>
                  ) : (
                    <div className="text-xs">
                      <span className="text-amber-800 font-medium">
                        Non affecté
                      </span>
                      {doc.candidateCompanyIds.length > 0 && (
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Candidats :{' '}
                          {doc.candidateCompanyIds
                            .map((id) => companyById.get(id)?.companyName || `#${id}`)
                            .join(', ')}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(doc)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Aperçu</span>
                    </button>
                    <a
                      href={`/api/admin/legal-dossier/documents/${doc.id}/download`}
                      download={doc.driveName}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Télécharger</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => openAssignModal(doc)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>Affecter</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Fichier Google Drive</th>
                    <th className="py-3 px-4">Entreprise affectée</th>
                    <th className="py-3 px-4">Catégorie juridique</th>
                    <th className="py-3 px-4">Correspondance</th>
                    <th className="py-3 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {overview.items.map((doc) => (
                    <tr key={doc.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-6">
                        <p className="font-medium text-slate-900">{doc.title}</p>
                        <p className="text-[11px] font-mono text-slate-500 truncate max-w-xs">
                          {doc.driveSubfolderName
                            ? `${doc.driveSubfolderName} / ${doc.driveName}`
                            : doc.driveName}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-slate-400">
                          {doc.fileSize !== null
                            ? formatFileSize(doc.fileSize)
                            : 'Google Doc'}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        {doc.companyName ? (
                          <div>
                            <p className="font-medium text-slate-900">
                              {doc.companyName}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500">
                              IF {doc.companyIf}
                            </p>
                          </div>
                        ) : (
                          <div>
                            <span className="text-amber-800 font-medium">
                              Non affecté
                            </span>
                            {doc.candidateCompanyIds.length > 0 && (
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                Candidats :{' '}
                                {doc.candidateCompanyIds
                                  .map((id) => companyById.get(id)?.companyName || `#${id}`)
                                  .join(', ')}
                              </p>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {doc.legalCategory}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-medium ${
                            doc.matchStatus === 'AMBIGUOUS'
                              ? 'text-amber-700'
                              : doc.matchStatus === 'UNMATCHED'
                                ? 'text-red-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {doc.matchStatus === 'AMBIGUOUS'
                            ? 'Ambigu — à confirmer'
                            : doc.matchStatus === 'UNMATCHED'
                              ? 'Non identifié'
                              : doc.matchStatus === 'MANUAL'
                                ? 'Validé manuellement'
                                : 'Identifié'}
                        </span>
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Aperçu</span>
                          </button>
                          <a
                            href={`/api/admin/legal-dossier/documents/${doc.id}/download`}
                            download={doc.driveName}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => openAssignModal(doc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            <span>Affecter</span>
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
      </section>

      {/* Preview Modal */}
      <DocumentPreviewModal
        open={Boolean(previewDoc)}
        title={previewDoc?.title || ''}
        filename={previewDoc?.driveName || ''}
        mimeType={
          previewDoc?.mimeType.startsWith('application/vnd.google-apps.')
            ? 'application/pdf'
            : previewDoc?.mimeType || 'application/octet-stream'
        }
        downloadUrl={
          previewDoc
            ? `/api/admin/legal-dossier/documents/${previewDoc.id}/download`
            : ''
        }
        onClose={() => setPreviewDoc(null)}
      />

      {/* Assign Company & Category Modal */}
      {assignDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[92dvh] flex flex-col bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">
                Affecter et classer le document juridique
              </h3>
              <button
                type="button"
                onClick={() => setAssignDoc(null)}
                className="p-1 text-slate-400 hover:text-slate-700 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveAssign} className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto">
              <div className="p-3 rounded bg-slate-50 border border-slate-200">
                <p className="font-mono text-[11px] text-slate-700 break-all">
                  {assignDoc.driveSubfolderName
                    ? `${assignDoc.driveSubfolderName} / ${assignDoc.driveName}`
                    : assignDoc.driveName}
                </p>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Entreprise *
                </label>
                <select
                  value={assignCompanyId}
                  onChange={(e) => setAssignCompanyId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                >
                  <option value="">— Aucune entreprise (laisser non affecté) —</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.companyName} (IF {c.ifNumber})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Catégorie juridique *
                </label>
                <select
                  value={assignCategory}
                  onChange={(e) =>
                    setAssignCategory(e.target.value as LegalDocumentCategory)
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                >
                  {LEGAL_DOCUMENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Titre du document *
                </label>
                <input
                  type="text"
                  required
                  value={assignTitle}
                  onChange={(e) => setAssignTitle(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Notes internes cabinet
                </label>
                <textarea
                  rows={2}
                  value={assignNotes}
                  onChange={(e) => setAssignNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setAssignDoc(null)}
                  className="px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingAssign}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50"
                >
                  {savingAssign ? 'Enregistrement...' : 'Valider le classement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={disconnectOpen}
        title="Déconnecter le compte Google Drive ?"
        description="Le jeton chiffré stocké sur le serveur sera révoqué et supprimé. Les fiches d’index déjà synchronisées seront conservées, mais aucune synchronisation ni téléversement Drive ne sera possible avant une nouvelle connexion."
        confirmLabel="Déconnecter Google Drive"
        tone="danger"
        loading={disconnecting}
        onConfirm={handleDisconnect}
        onCancel={() => setDisconnectOpen(false)}
      />
    </div>
  );
}
