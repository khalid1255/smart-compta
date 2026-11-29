import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Upload,
  Search,
  Download,
  Eye,
  Pencil,
  Trash2,
  Plus,
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DocumentPreviewModal } from '../components/DocumentPreviewModal';
import { formatDateTimeCasablanca, formatFileSize } from '../utils/format';

interface CompanyOption {
  id: number;
  companyName: string;
  ifNumber: string;
}

interface DocumentItem {
  id: number;
  companyId: number;
  companyName: string;
  companyIf: string;
  title: string;
  category: string;
  description: string | null;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
  updatedAt: string;
}

interface DocumentCategory {
  id: number;
  name: string;
  isDefault: boolean;
}

interface ListDocumentsResponse {
  items: DocumentItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function DocumentsPage() {
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [categories, setCategories] = useState<DocumentCategory[]>([]);
  const [docsData, setDocsData] = useState<ListDocumentsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  // Upload form
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [uploadCompanyId, setUploadCompanyId] = useState('');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] = useState('Déclarations TVA');
  const [customCategoryName, setCustomCategoryName] = useState('');
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Edit metadata modal
  const [editingDoc, setEditingDoc] = useState<DocumentItem | null>(null);
  const [editCompanyId, setEditCompanyId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Preview & delete
  const [previewDoc, setPreviewDoc] = useState<DocumentItem | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<DocumentItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadReferenceData = useCallback(async () => {
    try {
      const [compRes, catRes] = await Promise.all([
        apiRequest<{ items: CompanyOption[] }>(
          '/api/admin/clients?page=1&pageSize=50&status=ALL'
        ),
        apiRequest<{ categories: DocumentCategory[] }>(
          '/api/admin/documents/categories'
        ),
      ]);
      setCompanies(compRes.items);
      setCategories(catRes.categories);
      if (compRes.items.length > 0 && !uploadCompanyId) {
        setUploadCompanyId(String(compRes.items[0].id));
      }
    } catch {
      // Handled gracefully
    }
  }, [uploadCompanyId]);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '15',
      });
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const res = await apiRequest<ListDocumentsResponse>(
        `/api/admin/documents?${qs.toString()}`
      );
      setDocsData(res);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger la liste des documents.',
      });
    } finally {
      setLoading(false);
    }
  }, [page, companyFilter, categoryFilter, dateFrom, dateTo, searchQuery]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const handleAddCategory = async () => {
    const name = customCategoryName.trim();
    if (name.length < 2) return;
    try {
      const res = await apiRequest<{ category: DocumentCategory }>(
        '/api/admin/documents/categories',
        {
          method: 'POST',
          body: JSON.stringify({ name }),
        }
      );
      setCategories((prev) => [...prev, res.category]);
      setUploadCategory(res.category.name);
      setCustomCategoryName('');
      setNotice({
        type: 'success',
        message: `Catégorie « ${res.category.name} » ajoutée.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible d'ajouter la catégorie.",
      });
    }
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!uploadCompanyId) {
      setNotice({ type: 'error', message: 'Veuillez sélectionner une entreprise.' });
      return;
    }
    if (!uploadFile) {
      setNotice({ type: 'error', message: 'Veuillez sélectionner un fichier PDF, JPG ou PNG.' });
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('companyId', uploadCompanyId);
      formData.append('title', uploadTitle.trim());
      formData.append('category', uploadCategory);
      if (uploadDescription.trim()) {
        formData.append('description', uploadDescription.trim());
      }
      formData.append('file', uploadFile);

      const res = await fetch('/api/admin/documents', {
        method: 'POST',
        headers: { 'X-Requested-With': 'SmartCompta' },
        credentials: 'include',
        body: formData,
      });

      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new ApiError(
          body?.error || 'Échec du téléversement du document.',
          res.status
        );
      }

      setUploadTitle('');
      setUploadDescription('');
      setUploadFile(null);
      setShowUploadForm(false);
      setNotice({
        type: 'success',
        message: `Document « ${body.document.title} » téléversé avec succès.`,
      });
      void loadDocuments();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors du téléversement.',
      });
    } finally {
      setUploading(false);
    }
  };

  const openEditModal = (doc: DocumentItem) => {
    setEditingDoc(doc);
    setEditCompanyId(String(doc.companyId));
    setEditTitle(doc.title);
    setEditCategory(doc.category);
    setEditDescription(doc.description || '');
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;
    setSavingEdit(true);
    try {
      await apiRequest(`/api/admin/documents/${editingDoc.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          companyId: Number(editCompanyId),
          title: editTitle.trim(),
          category: editCategory,
          description: editDescription.trim() || null,
        }),
      });
      setEditingDoc(null);
      setNotice({
        type: 'success',
        message: 'Métadonnées du document mises à jour.',
      });
      void loadDocuments();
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

  const handleConfirmDelete = async () => {
    if (!deletingDoc) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/admin/documents/${deletingDoc.id}`, {
        method: 'DELETE',
      });
      setDeletingDoc(null);
      setNotice({
        type: 'success',
        message: 'Document supprimé définitivement.',
      });
      void loadDocuments();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de supprimer le document.',
      });
      setDeletingDoc(null);
    } finally {
      setDeleting(false);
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
            className="font-medium underline shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Gestion des documents
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Stockage privé sécurisé hors répertoire public · Formats PDF, JPG,
            JPEG et PNG
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowUploadForm((prev) => !prev)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          <span>
            {showUploadForm ? 'Masquer le formulaire' : 'Téléverser un document'}
          </span>
        </button>
      </div>

      {/* Upload Form */}
      {showUploadForm && (
        <form
          onSubmit={handleUploadSubmit}
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Nouveau dépôt documentaire
            </h3>
            <span className="text-xs text-slate-500">
              Formats autorisés : PDF, JPG, JPEG, PNG
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="up-company"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Entreprise destinataire *
              </label>
              <select
                id="up-company"
                required
                value={uploadCompanyId}
                onChange={(e) => setUploadCompanyId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-navy-900/20"
              >
                <option value="">Sélectionner une entreprise...</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.companyName} (IF {c.ifNumber})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="up-title"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Titre du document *
              </label>
              <input
                id="up-title"
                type="text"
                required
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Ex. Déclaration TVA Octobre 2026"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
              />
            </div>

            <div>
              <label
                htmlFor="up-category"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Catégorie *
              </label>
              <select
                id="up-category"
                value={uploadCategory}
                onChange={(e) => setUploadCategory(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-navy-900/20"
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.name}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="up-description"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Description / Observations
              </label>
              <input
                id="up-description"
                type="text"
                value={uploadDescription}
                onChange={(e) => setUploadDescription(e.target.value)}
                placeholder="Précisions sur la période ou la nature de la pièce..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
              />
            </div>

            <div>
              <label
                htmlFor="up-file"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Fichier (PDF, JPG, PNG) *
              </label>
              <input
                id="up-file"
                type="file"
                required
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                className="w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 hover:file:bg-slate-100"
              />
            </div>
          </div>

          {/* Add Custom Category */}
          <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={customCategoryName}
                onChange={(e) => setCustomCategoryName(e.target.value)}
                placeholder="Nouvelle catégorie personnalisée..."
                aria-label="Nouvelle catégorie personnalisée"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
              />
              <button
                type="button"
                onClick={handleAddCategory}
                disabled={customCategoryName.trim().length < 2}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Ajouter catégorie</span>
              </button>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setShowUploadForm(false)}
                className="px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={uploading}
                className="px-5 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-60"
              >
                {uploading ? 'Téléversement...' : 'Enregistrer le document'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="relative lg:col-span-2">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Rechercher titre, fichier ou entreprise..."
            aria-label="Rechercher des documents"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
          />
        </div>

        <select
          value={companyFilter}
          onChange={(e) => {
            setCompanyFilter(e.target.value);
            setPage(1);
          }}
          aria-label="Filtrer par entreprise"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes les entreprises</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.companyName}
            </option>
          ))}
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
          aria-label="Filtrer par catégorie"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes les catégories</option>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.name}>
              {cat.name}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-2">
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            aria-label="Date de début"
            className="w-full px-2 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            aria-label="Date de fin"
            className="w-full px-2 py-2 text-xs border border-slate-200 rounded-md text-slate-700"
          />
        </div>
      </div>

      {/* Documents Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && !docsData ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des documents...
          </div>
        ) : !docsData || docsData.items.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">
              Aucun document trouvé
            </p>
            <p className="text-xs text-slate-500">
              Téléversez un premier document comptable ou modifiez vos filtres
              de recherche.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Document</th>
                    <th className="py-3 px-4">Entreprise</th>
                    <th className="py-3 px-4">Catégorie</th>
                    <th className="py-3 px-4">Date d'ajout</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {docsData.items.map((doc) => (
                    <tr key={doc.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {doc.title}
                        </p>
                        <p className="text-slate-500 mt-0.5 font-mono tabular-nums">
                          {doc.originalFilename} · {formatFileSize(doc.fileSize)}
                        </p>
                        {doc.description && (
                          <p className="text-slate-500 mt-0.5 line-clamp-1">
                            {doc.description}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-800">
                          {doc.companyName}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums">
                          IF {doc.companyIf}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                        {doc.category}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTimeCasablanca(doc.createdAt)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            title="Aperçu"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Aperçu</span>
                          </button>
                          <a
                            href={`/api/admin/documents/${doc.id}/download`}
                            download={doc.originalFilename}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Télécharger</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => openEditModal(doc)}
                            aria-label="Modifier les métadonnées"
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingDoc(doc)}
                            aria-label="Supprimer le document"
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

            <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-between gap-4 text-xs text-slate-600">
              <span className="tabular-nums">
                Page {docsData.page} sur {docsData.totalPages} ·{' '}
                {docsData.total} document{docsData.total > 1 ? 's' : ''}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={docsData.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Précédent</span>
                </button>
                <button
                  type="button"
                  disabled={docsData.page >= docsData.totalPages}
                  onClick={() =>
                    setPage((p) => Math.min(docsData.totalPages, p + 1))
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                >
                  <span>Suivant</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Edit Metadata Modal */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-doc-title"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg bg-white border border-slate-200 rounded-lg p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="edit-doc-title" className="text-sm font-semibold text-slate-900">
                Modifier les métadonnées du document
              </h3>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                aria-label="Fermer"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="ed-company"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Entreprise associée
                </label>
                <select
                  id="ed-company"
                  value={editCompanyId}
                  onChange={(e) => setEditCompanyId(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.companyName} (IF {c.ifNumber})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="ed-title"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Titre du document
                </label>
                <input
                  id="ed-title"
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="ed-cat"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Catégorie
                </label>
                <select
                  id="ed-cat"
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.name}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="ed-desc"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Description
                </label>
                <textarea
                  id="ed-desc"
                  rows={3}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                {savingEdit ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Preview Modal */}
      <DocumentPreviewModal
        open={Boolean(previewDoc)}
        title={previewDoc?.title || ''}
        filename={previewDoc?.originalFilename || ''}
        mimeType={previewDoc?.mimeType || ''}
        downloadUrl={
          previewDoc ? `/api/admin/documents/${previewDoc.id}/download` : ''
        }
        onClose={() => setPreviewDoc(null)}
      />

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={Boolean(deletingDoc)}
        title="Supprimer ce document ?"
        description={`Le document « ${deletingDoc?.title} » sera définitivement retiré du stockage sécurisé et ne sera plus accessible au client.`}
        confirmLabel="Supprimer définitivement"
        tone="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeletingDoc(null)}
      />
    </div>
  );
}
