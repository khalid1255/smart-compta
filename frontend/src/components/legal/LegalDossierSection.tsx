import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Scale,
  Upload,
  Eye,
  Download,
  Pencil,
  Search,
  Plus,
  Trash2,
  FolderClosed,
  AlertCircle,
  X,
  Tag,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import {
  LEGAL_DOCUMENT_CATEGORIES,
  type CompanyLegalDossierResponse,
  type LegalDocumentCategory,
  type LegalDocumentDto,
} from '../../types/legalDossier';
import { formatDateCasablanca, formatFileSize } from '../../utils/format';

interface LegalDossierSectionProps {
  companyId: number;
  companyName: string;
  driveConnected: boolean;
  onDocumentsChanged?: () => void;
}

export function LegalDossierSection({
  companyId,
  companyName,
  driveConnected,
  onDocumentsChanged,
}: LegalDossierSectionProps) {
  const [dossier, setDossier] = useState<CompanyLegalDossierResponse | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Preview modal
  const [previewDoc, setPreviewDoc] = useState<LegalDocumentDto | null>(null);

  // Upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] = useState<LegalDocumentCategory>(
    LEGAL_DOCUMENT_CATEGORIES[0]
  );
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadUseSubfolder, setUploadUseSubfolder] = useState(true);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Reclassify / Edit modal
  const [editingDoc, setEditingDoc] = useState<LegalDocumentDto | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState<LegalDocumentCategory>(
    LEGAL_DOCUMENT_CATEGORIES[0]
  );
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Aliases drawer
  const [showAliases, setShowAliases] = useState(false);
  const [newAlias, setNewAlias] = useState('');
  const [savingAlias, setSavingAlias] = useState(false);

  const loadDossier = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      const res = await apiRequest<CompanyLegalDossierResponse>(
        `/api/admin/companies/${companyId}/legal-dossier?${qs.toString()}`
      );
      setDossier(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger le dossier juridique.'
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, categoryFilter, searchQuery]);

  useEffect(() => {
    void loadDossier();
  }, [loadDossier]);

  const handleUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setNotice({
        type: 'error',
        message: 'Veuillez sélectionner un fichier à téléverser.',
      });
      return;
    }
    setUploading(true);
    setNotice(null);
    try {
      const form = new FormData();
      form.append('title', uploadTitle.trim());
      form.append('legalCategory', uploadCategory);
      if (uploadNotes.trim()) form.append('adminNotes', uploadNotes.trim());
      form.append('useCompanySubfolder', String(uploadUseSubfolder));
      form.append('file', uploadFile);

      await apiRequest(`/api/admin/companies/${companyId}/legal-dossier/upload`, {
        method: 'POST',
        body: form,
      });

      setUploadOpen(false);
      setUploadTitle('');
      setUploadNotes('');
      setUploadFile(null);
      setNotice({
        type: 'success',
        message: 'Document juridique téléversé dans Google Drive et classé.',
      });
      await loadDossier();
      onDocumentsChanged?.();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors du téléversement vers Google Drive.',
      });
    } finally {
      setUploading(false);
    }
  };

  const openEditModal = (doc: LegalDocumentDto) => {
    setEditingDoc(doc);
    setEditTitle(doc.title);
    setEditCategory(doc.legalCategory);
    setEditNotes(doc.adminNotes || '');
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;
    setSavingEdit(true);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/legal-dossier/documents/${editingDoc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          legalCategory: editCategory,
          adminNotes: editNotes.trim() || null,
        }),
      });
      setEditingDoc(null);
      setNotice({
        type: 'success',
        message: 'Classement juridique mis à jour.',
      });
      await loadDossier();
      onDocumentsChanged?.();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la mise à jour.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddAlias = async (e: FormEvent) => {
    e.preventDefault();
    if (!newAlias.trim()) return;
    setSavingAlias(true);
    try {
      await apiRequest(
        `/api/admin/companies/${companyId}/legal-dossier/aliases`,
        {
          method: 'POST',
          body: JSON.stringify({ aliasText: newAlias.trim() }),
        }
      );
      setNewAlias('');
      await loadDossier();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible d'ajouter cet alias.",
      });
    } finally {
      setSavingAlias(false);
    }
  };

  const handleDeleteAlias = async (aliasId: number) => {
    try {
      await apiRequest(
        `/api/admin/companies/${companyId}/legal-dossier/aliases/${aliasId}`,
        { method: 'DELETE' }
      );
      await loadDossier();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible de supprimer l'alias.",
      });
    }
  };

  const categoriesToDisplay =
    categoryFilter === 'ALL'
      ? LEGAL_DOCUMENT_CATEGORIES
      : LEGAL_DOCUMENT_CATEGORIES.filter((c) => c === categoryFilter);

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-navy-900 text-gold-400 flex items-center justify-center shrink-0">
            <Scale className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Dossier juridique (Google Drive)
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                · {dossier?.stats.total ?? 0} document(s) · Accès cabinet uniquement
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Documents juridiques synchronisés depuis le dossier partagé Google Drive pour {companyName}. Non exposés au portail client.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAliases((v) => !v)}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
          >
            <Tag className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Mots-clés Drive ({dossier?.aliases.length ?? 0})</span>
          </button>

          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            disabled={!driveConnected}
            title={
              driveConnected
                ? 'Téléverser un document juridique vers Google Drive'
                : 'Connectez Google Drive dans Gestion des documents pour téléverser'
            }
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Téléverser vers Drive</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`mx-4 sm:mx-6 mt-4 px-4 py-2.5 rounded-md border text-xs flex items-center justify-between gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {!driveConnected && (
        <div className="mx-4 sm:mx-6 mt-4 px-4 py-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
          <div>
            <p className="font-medium">
              Google Drive n’est pas encore connecté ou configuré.
            </p>
            <p className="mt-0.5 text-amber-800">
              Rendez-vous dans <span className="font-medium">Gestion des documents → Dossier juridique (Drive)</span> pour connecter le compte Google du cabinet et lancer la synchronisation du dossier partagé.
            </p>
          </div>
        </div>
      )}

      {showAliases && (
        <div className="mx-4 sm:mx-6 mt-4 p-4 rounded-md bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-900">
                Alias de correspondance Google Drive pour « {companyName} »
              </p>
              <p className="text-xs text-slate-500">
                Utile si certains fichiers ou sous-dossiers Drive utilisent un nom abrégé ou une ancienne dénomination.
              </p>
            </div>
          </div>
          <form onSubmit={handleAddAlias} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="text"
              value={newAlias}
              onChange={(e) => setNewAlias(e.target.value)}
              placeholder="Ex. STE ATLAS, ATLAS IMP..."
              className="flex-1 sm:max-w-sm px-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
            />
            <button
              type="submit"
              disabled={savingAlias || newAlias.trim().length < 3}
              className="inline-flex items-center justify-center gap-1 px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Ajouter</span>
            </button>
          </form>
          {dossier && dossier.aliases.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {dossier.aliases.map((alias) => (
                <div
                  key={alias.id}
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-white border border-slate-200 text-xs text-slate-800"
                >
                  <span>{alias.aliasText}</span>
                  <button
                    type="button"
                    onClick={() => handleDeleteAlias(alias.id)}
                    aria-label={`Supprimer l'alias ${alias.aliasText}`}
                    className="text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Search & Category Filter Bar */}
      <div className="px-4 sm:px-6 py-3.5 bg-slate-50/70 border-b border-slate-200 mt-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearchQuery(searchInput);
          }}
          className="flex-1 flex items-center gap-2"
        >
          <div className="relative flex-1 sm:max-w-sm">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Rechercher un acte, PV, contrat..."
              className="w-full pl-8 pr-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shrink-0"
          >
            Filtrer
          </button>
        </form>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filtrer par catégorie juridique"
          className="w-full sm:w-auto px-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
        >
          <option value="ALL">Toutes les catégories juridiques (7)</option>
          {LEGAL_DOCUMENT_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat} ({dossier?.stats.byCategory[cat] ?? 0})
            </option>
          ))}
        </select>
      </div>

      {/* 7 Categories List */}
      <div className="divide-y divide-slate-200">
        {loading ? (
          <div className="p-6 text-xs text-slate-500">
            Chargement du dossier juridique...
          </div>
        ) : error ? (
          <div className="p-6 text-xs text-red-700">{error}</div>
        ) : (
          categoriesToDisplay.map((category, index) => {
            const docs = dossier?.groupedByCategory[category] || [];
            return (
              <div key={category} className="p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono tabular-nums text-xs font-semibold text-gold-600 shrink-0">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <FolderClosed
                      className="h-4 w-4 text-navy-900 shrink-0"
                      aria-hidden="true"
                    />
                    <h4 className="text-xs font-semibold text-slate-900 truncate">
                      {category}
                    </h4>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                    {docs.length} pièce(s)
                  </span>
                </div>

                {docs.length === 0 ? (
                  <p className="text-xs text-slate-400 pl-0 sm:pl-7">
                    Aucun document classé dans cette catégorie.
                  </p>
                ) : (
                  <>
                    {/* Mobile cards (< md) */}
                    <div className="md:hidden divide-y divide-slate-100 border border-slate-200 rounded-md bg-slate-50/40">
                      {docs.map((doc) => (
                        <div key={doc.id} className="p-3.5 space-y-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 break-words">
                              {doc.title}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 break-all">
                              {doc.driveName}
                            </p>
                            {doc.adminNotes && (
                              <p className="text-[11px] text-slate-600 mt-0.5">
                                Note : {doc.adminNotes}
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                            <span>{doc.driveSubfolderName || 'Racine partagée'}</span>
                            <span className="font-mono tabular-nums">
                              {doc.fileSize !== null
                                ? formatFileSize(doc.fileSize)
                                : 'Google Doc'}
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatDateCasablanca(
                                doc.driveModifiedTime || doc.lastSyncedAt
                              )}
                            </span>
                          </div>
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
                              onClick={() => openEditModal(doc)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded text-xs font-medium text-navy-900 bg-slate-100 hover:bg-slate-200"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Classer</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop table (>= md) */}
                    <div className="hidden md:block overflow-x-auto pl-0 sm:pl-7">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                            <th className="py-2 pr-4">Document</th>
                            <th className="py-2 px-3">Origine Drive</th>
                            <th className="py-2 px-3">Taille</th>
                            <th className="py-2 px-3">Modifié le</th>
                            <th className="py-2 pl-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {docs.map((doc) => (
                            <tr key={doc.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 pr-4">
                                <p className="font-medium text-slate-900">
                                  {doc.title}
                                </p>
                                <p className="text-[11px] font-mono text-slate-500 truncate max-w-xs">
                                  {doc.driveName}
                                </p>
                                {doc.adminNotes && (
                                  <p className="text-[11px] text-slate-600 mt-0.5">
                                    Note : {doc.adminNotes}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600">
                                <span className="block truncate max-w-[180px]">
                                  {doc.driveSubfolderName || 'Racine partagée'}
                                </span>
                                <span className="text-[11px] text-slate-400">
                                  {doc.matchConfidence === 'EXACT_FOLDER'
                                    ? 'Sous-dossier'
                                    : doc.matchConfidence === 'MANUAL'
                                      ? 'Affectation manuelle'
                                      : doc.matchConfidence === 'ALIAS'
                                        ? 'Alias entreprise'
                                        : 'Nom fichier'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {doc.fileSize !== null
                                  ? formatFileSize(doc.fileSize)
                                  : 'Google Doc'}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {formatDateCasablanca(
                                  doc.driveModifiedTime || doc.lastSyncedAt
                                )}
                              </td>
                              <td className="py-2.5 pl-3 text-right whitespace-nowrap">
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
                                    <span>Télécharger</span>
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-navy-900 bg-slate-100 hover:bg-slate-200"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                    <span>Classer</span>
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
            );
          })
        )}
      </div>

      {/* Preview Modal (streams securely through Express backend proxy) */}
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

      {/* Upload Modal */}
      {uploadOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[92dvh] flex flex-col bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <h3 className="text-sm font-semibold text-slate-900 truncate">
                Téléverser un document juridique — {companyName}
              </h3>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleUpload} className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Titre du document *
                </label>
                <input
                  type="text"
                  required
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  placeholder="Ex. Statuts mis à jour 2026"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Catégorie juridique *
                </label>
                <select
                  value={uploadCategory}
                  onChange={(e) =>
                    setUploadCategory(e.target.value as LegalDocumentCategory)
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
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
                  Fichier (PDF, JPG, PNG, DOCX, XLSX) *
                </label>
                <input
                  type="file"
                  required
                  accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
                  onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  className="w-full max-w-full overflow-hidden text-xs text-slate-700"
                />
              </div>

              <label className="flex items-start gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={uploadUseSubfolder}
                  onChange={(e) => setUploadUseSubfolder(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Classer dans un sous-dossier « {companyName} » dans le dossier partagé Google Drive
                </span>
              </label>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Notes internes cabinet (optionnel)
                </label>
                <textarea
                  rows={2}
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setUploadOpen(false)}
                  className="px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={uploading}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50"
                >
                  {uploading ? 'Téléversement...' : 'Envoyer sur Google Drive'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit / Reclassify Modal */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[92dvh] flex flex-col bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">
                Classer le document juridique
              </h3>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="p-1 text-slate-400 hover:text-slate-700 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Titre affiché *
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Catégorie juridique *
                </label>
                <select
                  value={editCategory}
                  onChange={(e) =>
                    setEditCategory(e.target.value as LegalDocumentCategory)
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
                  Notes internes cabinet
                </label>
                <textarea
                  rows={3}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingDoc(null)}
                  className="px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50"
                >
                  {savingEdit ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
