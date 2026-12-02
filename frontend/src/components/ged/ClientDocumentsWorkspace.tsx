import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  FolderOpen,
  Upload,
  FileWarning,
  AlertTriangle,
  History,
  Bell,
  Search,
  Eye,
  Download,
  Trash2,
  Folder,
  RefreshCw,
  CheckCheck,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import { StatusText } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import type {
  ClientNotificationDto,
  DocumentActivityLogDto,
  DocumentFolderDto,
  DocumentItemDto,
  DocumentLifecycleStatus,
  DocumentRequestDto,
  DocumentSubmissionDto,
  GedCategoryDto,
} from '../../types/ged';
import {
  formatDateCasablanca,
  formatDateTimeCasablanca,
  formatFileSize,
} from '../../utils/format';

export type ClientGedRubric =
  | 'documents'
  | 'upload'
  | 'requests'
  | 'corrections'
  | 'history'
  | 'notifications';

interface ClientDocumentsWorkspaceProps {
  initialRubric?: ClientGedRubric;
  onUnreadCountChange?: (count: number) => void;
}

const MONTHS_OPTIONS = [
  { value: '1', label: '01 - Janvier' },
  { value: '2', label: '02 - Février' },
  { value: '3', label: '03 - Mars' },
  { value: '4', label: '04 - Avril' },
  { value: '5', label: '05 - Mai' },
  { value: '6', label: '06 - Juin' },
  { value: '7', label: '07 - Juillet' },
  { value: '8', label: '08 - Août' },
  { value: '9', label: '09 - Septembre' },
  { value: '10', label: '10 - Octobre' },
  { value: '11', label: '11 - Novembre' },
  { value: '12', label: '12 - Décembre' },
];

const DOC_STATUSES: readonly DocumentLifecycleStatus[] = [
  'Envoyé',
  'Reçu',
  'En cours de traitement',
  'Validé',
  'Refusé',
  'Document à corriger',
];

export function ClientDocumentsWorkspace({
  initialRubric = 'documents',
  onUnreadCountChange,
}: ClientDocumentsWorkspaceProps) {
  const [rubric, setRubric] = useState<ClientGedRubric>(initialRubric);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Shared reference data
  const [categories, setCategories] = useState<GedCategoryDto[]>([]);
  const [folders, setFolders] = useState<DocumentFolderDto[]>([]);
  const [requests, setRequests] = useState<DocumentRequestDto[]>([]);
  const [submissions, setSubmissions] = useState<DocumentSubmissionDto[]>([]);
  const [notifications, setNotifications] = useState<ClientNotificationDto[]>(
    []
  );
  const [unreadNotifications, setUnreadNotifications] = useState(0);

  // Rubric 1: Mes documents
  const [docs, setDocs] = useState<DocumentItemDto[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docSearch, setDocSearch] = useState('');
  const [docCategory, setDocCategory] = useState('ALL');
  const [docYear, setDocYear] = useState('ALL');
  const [docMonth, setDocMonth] = useState('ALL');
  const [docStatus, setDocStatus] = useState('ALL');
  const [docDateFrom, setDocDateFrom] = useState('');
  const [docDateTo, setDocDateTo] = useState('');
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null);

  const [previewDoc, setPreviewDoc] = useState<{
    id: number;
    title: string;
    originalFilename: string;
    mimeType: string;
  } | null>(null);
  const [detailDoc, setDetailDoc] = useState<DocumentItemDto | null>(null);
  const [detailHistory, setDetailHistory] = useState<DocumentActivityLogDto[]>(
    []
  );
  const [deletingDoc, setDeletingDoc] = useState<DocumentItemDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Rubric 2: Transmettre un document
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] = useState('Documents comptables');
  const [uploadYear, setUploadYear] = useState(
    String(new Date().getFullYear())
  );
  const [uploadMonth, setUploadMonth] = useState(
    String(new Date().getMonth() + 1)
  );
  const [uploadPeriod, setUploadPeriod] = useState('');
  const [uploadFolderId, setUploadFolderId] = useState('');
  const [uploadRequestId, setUploadRequestId] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [submittingUpload, setSubmittingUpload] = useState(false);

  // Rubric 5: Historique filter
  const [subSearch, setSubSearch] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState('ALL');

  useEffect(() => {
    setRubric(initialRubric);
  }, [initialRubric]);

  const loadReferenceAndQueues = useCallback(async () => {
    try {
      const [catRes, folderRes, reqRes, subRes, notifRes] = await Promise.all([
        apiRequest<{ categories: GedCategoryDto[] }>(
          '/api/client/ged/categories'
        ),
        apiRequest<{ folders: DocumentFolderDto[] }>('/api/client/ged/folders'),
        apiRequest<{ items: DocumentRequestDto[] }>(
          '/api/client/document-requests'
        ),
        apiRequest<{ items: DocumentSubmissionDto[] }>(
          '/api/client/submissions'
        ),
        apiRequest<{ items: ClientNotificationDto[]; unreadCount: number }>(
          '/api/client/notifications'
        ),
      ]);
      setCategories(catRes.categories || []);
      setFolders(folderRes.folders || []);
      setRequests(reqRes.items || []);
      setSubmissions(subRes.items || []);
      setNotifications(notifRes.items || []);
      setUnreadNotifications(notifRes.unreadCount ?? 0);
      onUnreadCountChange?.(notifRes.unreadCount ?? 0);
    } catch {
      // Handled on individual tab actions
    }
  }, [onUnreadCountChange]);

  const loadClientDocuments = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const qs = new URLSearchParams({ pageSize: '50' });
      if (docCategory !== 'ALL') qs.set('category', docCategory);
      if (docYear !== 'ALL') qs.set('year', docYear);
      if (docMonth !== 'ALL') qs.set('month', docMonth);
      if (docStatus !== 'ALL') qs.set('status', docStatus);
      if (selectedFolderId) qs.set('folderId', String(selectedFolderId));
      if (docDateFrom) qs.set('dateFrom', docDateFrom);
      if (docDateTo) qs.set('dateTo', docDateTo);
      if (docSearch.trim()) qs.set('search', docSearch.trim());

      const res = await apiRequest<{ items: DocumentItemDto[] }>(
        `/api/client/documents?${qs.toString()}`
      );
      setDocs(res.items || []);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger vos documents.',
      });
    } finally {
      setLoadingDocs(false);
    }
  }, [
    docCategory,
    docYear,
    docMonth,
    docStatus,
    selectedFolderId,
    docDateFrom,
    docDateTo,
    docSearch,
  ]);

  useEffect(() => {
    void loadReferenceAndQueues();
  }, [loadReferenceAndQueues]);

  useEffect(() => {
    if (rubric === 'documents') {
      void loadClientDocuments();
    }
  }, [rubric, loadClientDocuments]);

  const handleOpenDetail = async (doc: DocumentItemDto) => {
    setDetailDoc(doc);
    try {
      const res = await apiRequest<{
        document: DocumentItemDto;
        history: DocumentActivityLogDto[];
      }>(`/api/client/documents/${doc.id}`);
      setDetailDoc(res.document);
      setDetailHistory(res.history);
    } catch {
      setDetailHistory([]);
    }
  };

  const handleDeleteDraft = async () => {
    if (!deletingDoc) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/client/documents/${deletingDoc.id}`, {
        method: 'DELETE',
      });
      setDeletingDoc(null);
      setNotice({
        type: 'success',
        message: 'Document retiré de votre dossier.',
      });
      void loadClientDocuments();
      void loadReferenceAndQueues();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Suppression non autorisée pour ce document.',
      });
      setDeletingDoc(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (uploadFiles.length === 0) {
      setNotice({
        type: 'error',
        message: 'Veuillez joindre au moins un fichier.',
      });
      return;
    }

    setSubmittingUpload(true);
    try {
      const formData = new FormData();
      if (uploadTitle.trim()) formData.append('title', uploadTitle.trim());
      formData.append('category', uploadCategory);
      if (uploadYear) formData.append('year', uploadYear);
      if (uploadMonth) formData.append('month', uploadMonth);
      if (uploadPeriod.trim())
        formData.append('periodLabel', uploadPeriod.trim());
      if (uploadFolderId) formData.append('folderId', uploadFolderId);
      if (uploadRequestId) formData.append('requestId', uploadRequestId);
      if (uploadTags.trim()) formData.append('tags', uploadTags.trim());
      if (uploadDescription.trim())
        formData.append('description', uploadDescription.trim());
      uploadFiles.forEach((f) => formData.append('files', f));

      const res = await fetch('/api/client/documents/submit', {
        method: 'POST',
        headers: { 'X-Requested-With': 'SmartCompta' },
        credentials: 'include',
        body: formData,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new ApiError(
          body?.error || 'Échec de la transmission.',
          res.status
        );
      }

      setUploadTitle('');
      setUploadPeriod('');
      setUploadTags('');
      setUploadDescription('');
      setUploadRequestId('');
      setUploadFiles([]);
      setNotice({
        type: 'success',
        message: `${body.documents?.length || 1} document(s) transmis au cabinet avec succès.`,
      });
      await loadReferenceAndQueues();
      await loadClientDocuments();
      setRubric('history');
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la transmission.',
      });
    } finally {
      setSubmittingUpload(false);
    }
  };

  const prefillUploadFromRequest = (req: DocumentRequestDto) => {
    setUploadRequestId(String(req.id));
    setUploadCategory(req.category);
    setUploadTitle(req.title);
    setUploadPeriod(req.periodLabel || '');
    setUploadDescription('');
    setRubric('upload');
  };

  const prefillUploadFromCorrection = (sub: DocumentSubmissionDto) => {
    setUploadRequestId(sub.requestId ? String(sub.requestId) : '');
    setUploadCategory(sub.category);
    setUploadTitle(`${sub.title} (Version corrigée)`);
    setUploadPeriod(sub.periodLabel || '');
    setRubric('upload');
  };

  const handleMarkNotifRead = async (id: number) => {
    try {
      const res = await apiRequest<{ unreadCount: number }>(
        `/api/client/notifications/${id}/read`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isRead: true }),
        }
      );
      setUnreadNotifications(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
      );
    } catch {
      // Ignore
    }
  };

  const handleMarkAllNotifsRead = async () => {
    try {
      await apiRequest('/api/client/notifications/read-all', {
        method: 'POST',
      });
      setUnreadNotifications(0);
      onUnreadCountChange?.(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch {
      // Ignore
    }
  };

  const topCategories = categories.filter(
    (c) => c.parentId === null && c.isActive
  );
  const yearOptions = Array.from(
    { length: 8 },
    (_, i) => new Date().getFullYear() + 1 - i
  );

  const openRequests = requests.filter(
    (r) =>
      r.status === 'En attente' ||
      r.status === 'En retard' ||
      r.status === 'Refusé'
  );
  const correctionSubmissions = submissions.filter(
    (s) => s.status === 'Document à corriger' || s.status === 'Refusé'
  );
  const filteredSubmissions = submissions.filter((s) => {
    if (subStatusFilter !== 'ALL' && s.status !== subStatusFilter) return false;
    if (subSearch.trim()) {
      const q = subSearch.trim().toLowerCase();
      return (
        s.title.toLowerCase().includes(q) ||
        s.originalFilename.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    }
    return true;
  });

  // Organize folder tree
  const rootFolders = folders.filter((f) => f.parentId === null);
  const childrenByParent = new Map<number, DocumentFolderDto[]>();
  for (const f of folders) {
    if (f.parentId !== null) {
      const list = childrenByParent.get(f.parentId) || [];
      list.push(f);
      childrenByParent.set(f.parentId, list);
    }
  }

  const renderClientFolder = (folder: DocumentFolderDto, depth = 0) => {
    const children = childrenByParent.get(folder.id) || [];
    const isSelected = selectedFolderId === folder.id;
    return (
      <div key={folder.id}>
        <button
          type="button"
          onClick={() => setSelectedFolderId(isSelected ? null : folder.id)}
          style={{ paddingLeft: `${depth * 14 + 10}px` }}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded text-xs text-left transition-colors ${
            isSelected
              ? 'bg-navy-900 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Folder
              className={`h-3.5 w-3.5 shrink-0 ${
                isSelected ? 'text-gold-400' : 'text-slate-400'
              }`}
            />
            <span className="truncate font-medium">{folder.name}</span>
          </span>
          <span
            className={`font-mono tabular-nums text-[11px] shrink-0 ${
              isSelected ? 'text-slate-200' : 'text-slate-400'
            }`}
          >
            {folder.documentCount}
          </span>
        </button>
        {children.map((ch) => renderClientFolder(ch, depth + 1))}
      </div>
    );
  };

  const rubrics: Array<{
    id: ClientGedRubric;
    label: string;
    icon: typeof FolderOpen;
    count?: number;
  }> = [
    { id: 'documents', label: 'Mes documents', icon: FolderOpen },
    { id: 'upload', label: 'Transmettre un document', icon: Upload },
    {
      id: 'requests',
      label: 'Mes demandes de documents',
      icon: FileWarning,
      count: openRequests.length,
    },
    {
      id: 'corrections',
      label: 'Documents à corriger',
      icon: AlertTriangle,
      count: correctionSubmissions.length,
    },
    {
      id: 'history',
      label: 'Historique de mes transmissions',
      icon: History,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: Bell,
      count: unreadNotifications,
    },
  ];

  return (
    <div className="space-y-6">
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-4 ${
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="font-medium underline shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Header + 5 Rubrics */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Espace documentaire de votre entreprise
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Consultez votre dossier numérique, transmettez vos pièces et suivez
            les demandes du cabinet
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadReferenceAndQueues();
            void loadClientDocuments();
          }}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 w-full sm:w-auto"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Actualiser</span>
        </button>
      </div>

      <div className="border-b border-slate-200 flex items-center gap-1 overflow-x-auto no-scrollbar">
        {rubrics.map((r) => {
          const Icon = r.icon;
          const isActive = rubric === r.id;
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => setRubric(r.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[42px] text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'border-navy-900 text-navy-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{r.label}</span>
              {typeof r.count === 'number' && r.count > 0 && (
                <span className="font-mono tabular-nums font-semibold text-gold-600">
                  ({r.count})
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* RUBRIC 1: MES DOCUMENTS */}
      {rubric === 'documents' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="relative lg:col-span-2">
              <Search
                className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
                placeholder="Rechercher titre, fichier ou mot-clé..."
                aria-label="Rechercher mes documents"
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
              />
            </div>

            <select
              value={docCategory}
              onChange={(e) => setDocCategory(e.target.value)}
              aria-label="Filtrer par catégorie"
              className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Toutes catégories</option>
              {topCategories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              value={docYear}
              onChange={(e) => setDocYear(e.target.value)}
              aria-label="Filtrer par année"
              className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Toutes années</option>
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <select
              value={docMonth}
              onChange={(e) => setDocMonth(e.target.value)}
              aria-label="Filtrer par mois"
              className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Tous mois</option>
              {MONTHS_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>

            <select
              value={docStatus}
              onChange={(e) => setDocStatus(e.target.value)}
              aria-label="Filtrer par statut"
              className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Tous statuts</option>
              {DOC_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <div className="lg:col-span-6 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 pt-1">
              <span className="text-xs text-slate-500">Période d'ajout :</span>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={docDateFrom}
                  onChange={(e) => setDocDateFrom(e.target.value)}
                  className="flex-1 sm:flex-none px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
                />
                <span className="text-xs text-slate-400">→</span>
                <input
                  type="date"
                  value={docDateTo}
                  onChange={(e) => setDocDateTo(e.target.value)}
                  className="flex-1 sm:flex-none px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <aside className="lg:col-span-4 xl:col-span-3 bg-white border border-slate-200 rounded-lg p-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Dossiers de mon entreprise
              </h3>
              <button
                type="button"
                onClick={() => setSelectedFolderId(null)}
                className={`w-full text-left px-2.5 py-1.5 rounded text-xs font-medium ${
                  selectedFolderId === null
                    ? 'bg-navy-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                Tous les documents
              </button>
              <div className="space-y-1 max-h-[240px] lg:max-h-80 overflow-y-auto">
                {rootFolders.length === 0 ? (
                  <p className="text-xs text-slate-500 pt-1">
                    Les dossiers s'organisent automatiquement lors des dépôts.
                  </p>
                ) : (
                  rootFolders.map((rf) => renderClientFolder(rf, 0))
                )}
              </div>
            </aside>

            <div className="lg:col-span-8 xl:col-span-9 bg-white border border-slate-200 rounded-lg overflow-hidden">
              {loadingDocs && docs.length === 0 ? (
                <div className="p-8 text-xs text-slate-500">
                  Chargement de vos documents...
                </div>
              ) : docs.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <p className="text-xs text-slate-500">
                    Aucun document ne correspond aux critères sélectionnés.
                  </p>
                  <button
                    type="button"
                    onClick={() => setRubric('upload')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium bg-navy-900 text-white"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Transmettre un document</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="md:hidden divide-y divide-slate-100 text-xs">
                    {docs.map((doc) => {
                      const canDeleteDraft =
                        doc.sourceOrigin === 'CLIENT' &&
                        doc.documentStatus !== 'Validé';
                      return (
                        <div key={doc.id} className="p-4 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => handleOpenDetail(doc)}
                                className="font-semibold text-slate-900 hover:text-navy-900 hover:underline text-left break-words"
                              >
                                {doc.title}
                              </button>
                              <p className="text-slate-500 font-mono tabular-nums mt-0.5 break-all">
                                {doc.originalFilename} ·{' '}
                                {formatFileSize(doc.fileSize)}
                              </p>
                            </div>
                            <div className="shrink-0">
                              <StatusText status={doc.documentStatus} />
                            </div>
                          </div>
                          <div className="text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>{doc.category}</span>
                            <span className="font-mono tabular-nums text-slate-500">
                              {doc.accountingPeriod ||
                                (doc.year
                                  ? `${doc.month ? `${String(doc.month).padStart(2, '0')}/` : ''}${doc.year}`
                                  : '—')}
                            </span>
                            <span className="font-mono tabular-nums text-slate-400">
                              {formatDateTimeCasablanca(doc.createdAt)}
                            </span>
                          </div>
                          {doc.clientComment && (
                            <p className="text-navy-900 break-words">
                              Note cabinet : {doc.clientComment}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>Aperçu</span>
                            </button>
                            <a
                              href={`/api/client/documents/${doc.id}/download`}
                              download={doc.originalFilename}
                              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded bg-navy-900 text-white hover:bg-navy-800"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>Télécharger</span>
                            </a>
                            {canDeleteDraft && (
                              <button
                                type="button"
                                onClick={() => setDeletingDoc(doc)}
                                title="Supprimer tant que non validé"
                                aria-label="Supprimer ce document"
                                className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-red-200 text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                          <th className="py-3 px-4">Document</th>
                          <th className="py-3 px-4">Catégorie & Période</th>
                          <th className="py-3 px-4">Statut</th>
                          <th className="py-3 px-4">Date</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {docs.map((doc) => {
                          const canDeleteDraft =
                            doc.sourceOrigin === 'CLIENT' &&
                            doc.documentStatus !== 'Validé';
                          return (
                            <tr key={doc.id} className="hover:bg-slate-50/70">
                              <td className="py-3.5 px-4 max-w-xs">
                                <button
                                  type="button"
                                  onClick={() => handleOpenDetail(doc)}
                                  className="font-semibold text-slate-900 hover:text-navy-900 hover:underline text-left truncate block max-w-full"
                                >
                                  {doc.title}
                                </button>
                                <p className="text-slate-500 font-mono tabular-nums mt-0.5 truncate">
                                  {doc.originalFilename} ·{' '}
                                  {formatFileSize(doc.fileSize)}
                                </p>
                                {doc.clientComment && (
                                  <p className="text-navy-900 mt-0.5 line-clamp-1">
                                    Note cabinet : {doc.clientComment}
                                  </p>
                                )}
                              </td>
                              <td className="py-3.5 px-4 text-slate-700">
                                <p>{doc.category}</p>
                                <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                                  {doc.accountingPeriod ||
                                    (doc.year
                                      ? `${doc.month ? `${String(doc.month).padStart(2, '0')}/` : ''}${doc.year}`
                                      : '—')}
                                </p>
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap">
                                <StatusText status={doc.documentStatus} />
                              </td>
                              <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {formatDateTimeCasablanca(doc.createdAt)}
                              </td>
                              <td className="py-3.5 px-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setPreviewDoc(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    <span>Aperçu</span>
                                  </button>
                                  <a
                                    href={`/api/client/documents/${doc.id}/download`}
                                    download={doc.originalFilename}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    <span>Télécharger</span>
                                  </a>
                                  {canDeleteDraft && (
                                    <button
                                      type="button"
                                      onClick={() => setDeletingDoc(doc)}
                                      title="Supprimer tant que non validé"
                                      className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* RUBRIC 2: TRANSMETTRE UN DOCUMENT */}
      {rubric === 'upload' && (
        <form
          onSubmit={handleUploadSubmit}
          className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5 max-w-4xl"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Transmettre un ou plusieurs documents au cabinet
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Formats autorisés : PDF, JPG, JPEG, PNG, DOCX, XLSX (jusqu'à 10
              fichiers par envoi)
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Catégorie *
              </label>
              <select
                value={uploadCategory}
                onChange={(e) => setUploadCategory(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                {topCategories.map((cat) => (
                  <option key={cat.id} value={cat.name}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Intitulé (optionnel)
              </label>
              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Ex. Factures fournisseurs Octobre"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Période comptable
              </label>
              <input
                type="text"
                value={uploadPeriod}
                onChange={(e) => setUploadPeriod(e.target.value)}
                placeholder="Ex. Octobre 2026"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Année
              </label>
              <select
                value={uploadYear}
                onChange={(e) => setUploadYear(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Mois
              </label>
              <select
                value={uploadMonth}
                onChange={(e) => setUploadMonth(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                {MONTHS_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Répondre à une demande (optionnel)
              </label>
              <select
                value={uploadRequestId}
                onChange={(e) => setUploadRequestId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Transmission libre</option>
                {openRequests.map((req) => (
                  <option key={req.id} value={req.id}>
                    {req.title}
                    {req.dueDate ? ` (échéance ${req.dueDate})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Dossier de classement (optionnel)
              </label>
              <select
                value={uploadFolderId}
                onChange={(e) => setUploadFolderId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Classement automatique</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.year ? ` (${f.year})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">
                Mots-clés (séparés par virgule)
              </label>
              <input
                type="text"
                value={uploadTags}
                onChange={(e) => setUploadTags(e.target.value)}
                placeholder="Ex. banque, fournisseur, TVA"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block font-medium text-slate-700 mb-1">
                Commentaire / Message pour le cabinet
              </label>
              <textarea
                rows={2}
                value={uploadDescription}
                onChange={(e) => setUploadDescription(e.target.value)}
                placeholder="Précisions utiles pour l'équipe comptable..."
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block font-medium text-slate-700 mb-1">
                Fichier(s) à transmettre *
              </label>
              <input
                type="file"
                multiple
                required
                accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
                onChange={(e) =>
                  setUploadFiles(Array.from(e.target.files || []))
                }
                className="w-full max-w-full overflow-hidden text-xs text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded file:border file:border-slate-300 file:bg-slate-50"
              />
              {uploadFiles.length > 0 && (
                <p className="mt-1.5 text-slate-600 font-mono tabular-nums break-words">
                  {uploadFiles.length} fichier(s) sélectionné(s) :{' '}
                  {uploadFiles.map((f) => f.name).join(', ')}
                </p>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="submit"
              disabled={submittingUpload}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-60"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>
                {submittingUpload
                  ? 'Transmission en cours...'
                  : 'Transmettre au cabinet'}
              </span>
            </button>
          </div>
        </form>
      )}

      {/* RUBRIC 3: MES DEMANDES DE DOCUMENTS */}
      {rubric === 'requests' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {requests.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucune demande de document n'est actuellement enregistrée par
              votre cabinet.
            </div>
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-100 text-xs">
                {requests.map((req) => (
                  <div key={req.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-slate-900 break-words">
                        {req.title}
                      </p>
                      <div className="shrink-0">
                        <StatusText status={req.status} />
                      </div>
                    </div>
                    <div className="text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        {req.category}
                        {req.periodLabel ? ` · ${req.periodLabel}` : ''}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        Limite : {formatDateCasablanca(req.dueDate)}
                      </span>
                    </div>
                    {req.adminComment && (
                      <p className="text-slate-600 break-words">
                        Consigne : {req.adminComment}
                      </p>
                    )}
                    {req.status !== 'Accepté' && req.status !== 'Annulé' && (
                      <button
                        type="button"
                        onClick={() => prefillUploadFromRequest(req)}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] rounded bg-navy-900 text-white hover:bg-navy-800 font-medium"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>Déposer la pièce</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-5">Pièce demandée</th>
                      <th className="py-3 px-4">Catégorie & Période</th>
                      <th className="py-3 px-4">Date limite</th>
                      <th className="py-3 px-4">Statut</th>
                      <th className="py-3 px-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {requests.map((req) => (
                      <tr key={req.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-5">
                          <p className="font-semibold text-slate-900">
                            {req.title}
                          </p>
                          {req.adminComment && (
                            <p className="text-slate-600 mt-0.5">
                              Consigne : {req.adminComment}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-700">
                          <p>{req.category}</p>
                          {req.periodLabel && (
                            <p className="text-slate-500 mt-0.5">
                              {req.periodLabel}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatDateCasablanca(req.dueDate)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <StatusText status={req.status} />
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          {req.status !== 'Accepté' && req.status !== 'Annulé' ? (
                            <button
                              type="button"
                              onClick={() => prefillUploadFromRequest(req)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800 font-medium"
                            >
                              <Upload className="h-3.5 w-3.5" />
                              <span>Déposer la pièce</span>
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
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

      {/* RUBRIC 4: DOCUMENTS À CORRIGER */}
      {rubric === 'corrections' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {correctionSubmissions.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucun document à corriger ou refusé pour le moment.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {correctionSubmissions.map((sub) => (
                <div
                  key={sub.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-semibold text-slate-900 text-sm break-words">
                        {sub.title}
                      </span>
                      <StatusText status={sub.status} />
                    </div>
                    <p className="text-slate-500 break-words">
                      {sub.category}
                      {sub.periodLabel ? ` · ${sub.periodLabel}` : ''} ·{' '}
                      {sub.originalFilename}
                    </p>
                    {sub.adminComment && (
                      <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mt-2 break-words">
                        Motif / commentaire du cabinet : {sub.adminComment}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewDoc({
                          id: sub.documentId,
                          title: sub.title,
                          originalFilename: sub.originalFilename,
                          mimeType: sub.mimeType,
                        })
                      }
                      className="flex-1 sm:flex-none px-3 py-2 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      Aperçu
                    </button>
                    <button
                      type="button"
                      onClick={() => prefillUploadFromCorrection(sub)}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[38px] sm:min-h-0 rounded bg-navy-900 text-white hover:bg-navy-800 font-medium"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Renvoyer corrigé</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* RUBRIC 5: HISTORIQUE DE MES TRANSMISSIONS */}
      {rubric === 'history' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={subSearch}
                onChange={(e) => setSubSearch(e.target.value)}
                placeholder="Rechercher dans mes envois..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
              />
            </div>
            <select
              value={subStatusFilter}
              onChange={(e) => setSubStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Tous les statuts</option>
              {DOC_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {filteredSubmissions.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                Aucune transmission enregistrée pour le moment.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100 text-xs">
                  {filteredSubmissions.map((sub) => (
                    <div key={sub.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 break-words">
                            {sub.title}
                          </p>
                          <p className="text-slate-500 font-mono tabular-nums mt-0.5 break-all">
                            {sub.originalFilename}
                          </p>
                        </div>
                        <div className="shrink-0">
                          <StatusText status={sub.status} />
                        </div>
                      </div>
                      <div className="text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>
                          {sub.category}
                          {sub.periodLabel ? ` · ${sub.periodLabel}` : ''}
                        </span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {formatDateTimeCasablanca(sub.createdAt)}
                        </span>
                      </div>
                      {sub.adminComment && (
                        <p className="text-slate-600 break-words">
                          Retour cabinet : {sub.adminComment}
                        </p>
                      )}
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewDoc({
                              id: sub.documentId,
                              title: sub.title,
                              originalFilename: sub.originalFilename,
                              mimeType: sub.mimeType,
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Aperçu</span>
                        </button>
                        <a
                          href={`/api/client/documents/${sub.documentId}/download`}
                          download={sub.originalFilename}
                          className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Télécharger</span>
                        </a>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                        <th className="py-3 px-5">Document transmis</th>
                        <th className="py-3 px-4">Catégorie & Période</th>
                        <th className="py-3 px-4">Statut actuel</th>
                        <th className="py-3 px-4">Retour du cabinet</th>
                        <th className="py-3 px-4">Date d'envoi</th>
                        <th className="py-3 px-5 text-right">Fichier</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredSubmissions.map((sub) => (
                        <tr key={sub.id} className="hover:bg-slate-50/70">
                          <td className="py-3.5 px-5">
                            <p className="font-semibold text-slate-900">
                              {sub.title}
                            </p>
                            <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                              {sub.originalFilename}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 text-slate-700">
                            <p>{sub.category}</p>
                            {sub.periodLabel && (
                              <p className="text-slate-500 mt-0.5">
                                {sub.periodLabel}
                              </p>
                            )}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <StatusText status={sub.status} />
                          </td>
                          <td className="py-3.5 px-4 text-slate-600 max-w-xs">
                            {sub.adminComment || '—'}
                          </td>
                          <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatDateTimeCasablanca(sub.createdAt)}
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewDoc({
                                    id: sub.documentId,
                                    title: sub.title,
                                    originalFilename: sub.originalFilename,
                                    mimeType: sub.mimeType,
                                  })
                                }
                                className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                                title="Aperçu"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                              <a
                                href={`/api/client/documents/${sub.documentId}/download`}
                                download={sub.originalFilename}
                                className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                                title="Télécharger"
                              >
                                <Download className="h-3.5 w-3.5" />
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
        </div>
      )}

      {/* RUBRIC 6: NOTIFICATIONS CLIENT */}
      {rubric === 'notifications' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Notifications de votre dossier
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Demandes de pièces, validations et commentaires du cabinet
              </p>
            </div>
            {unreadNotifications > 0 && (
              <button
                type="button"
                onClick={handleMarkAllNotifsRead}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span>Tout marquer comme lu</span>
              </button>
            )}
          </div>
          {notifications.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Aucune notification pour votre entreprise.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                    !n.isRead ? 'bg-slate-50/80' : ''
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`font-semibold ${
                          n.severity === 'URGENT'
                            ? 'text-red-700'
                            : n.severity === 'WARNING'
                            ? 'text-amber-700'
                            : 'text-slate-900'
                        }`}
                      >
                        {n.title}
                      </span>
                      {!n.isRead && (
                        <span className="text-[11px] font-medium text-gold-600">
                          · Non lue
                        </span>
                      )}
                    </div>
                    <p className="text-slate-600 break-words">{n.message}</p>
                    <p className="text-slate-400 font-mono tabular-nums">
                      {formatDateTimeCasablanca(n.createdAt)}
                    </p>
                  </div>
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => handleMarkNotifRead(n.id)}
                      className="self-start px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-slate-700 hover:bg-white shrink-0"
                    >
                      Marquer lu
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Document public detail & history modal */}
      {detailDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto text-xs">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 break-words">
                  {detailDoc.title}
                </h3>
                <p className="text-slate-500 mt-0.5">
                  {detailDoc.category} ·{' '}
                  <StatusText status={detailDoc.documentStatus} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailDoc(null)}
                className="p-1.5 text-slate-500 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {detailDoc.clientComment && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded break-words">
                <span className="font-semibold text-slate-900">
                  Commentaire du cabinet :{' '}
                </span>
                <span className="text-slate-700">{detailDoc.clientComment}</span>
              </div>
            )}
            <div className="space-y-2">
              <h4 className="font-semibold text-slate-900">
                Historique du document
              </h4>
              {detailHistory.length === 0 ? (
                <p className="text-slate-500">Aucun événement.</p>
              ) : (
                <div className="space-y-1.5">
                  {detailHistory.map((h) => (
                    <div
                      key={h.id}
                      className="flex flex-wrap items-start justify-between gap-2 p-2.5 bg-slate-50 rounded border border-slate-100"
                    >
                      <span className="text-slate-700 break-words">{h.summary}</span>
                      <span className="font-mono tabular-nums text-slate-400 shrink-0">
                        {formatDateTimeCasablanca(h.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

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

      <ConfirmDialog
        open={Boolean(deletingDoc)}
        title="Supprimer ce document transmis ?"
        description={`Le document « ${deletingDoc?.title} » (non encore validé) sera supprimé définitivement de votre dossier.`}
        confirmLabel="Supprimer"
        tone="danger"
        loading={deleting}
        onConfirm={handleDeleteDraft}
        onCancel={() => setDeletingDoc(null)}
      />
    </div>
  );
}
