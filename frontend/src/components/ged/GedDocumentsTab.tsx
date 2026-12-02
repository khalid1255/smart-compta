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
  Folder,
  FolderPlus,
  Archive,
  ArchiveRestore,
  FolderInput,
  Tag,
  History,
  Settings2,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { ConfirmDialog } from '../ConfirmDialog';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import { StatusText } from '../StatusBadge';
import type {
  CompanyOption,
  DocumentActivityLogDto,
  DocumentFolderDto,
  DocumentItemDto,
  DocumentLifecycleStatus,
  GedCategoryDto,
} from '../../types/ged';
import { formatDateTimeCasablanca, formatFileSize } from '../../utils/format';

interface ListDocumentsResponse {
  items: DocumentItemDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface DeadlineOption {
  id: number;
  title: string;
  dueDate: string;
}

interface InvoiceOption {
  id: number;
  reference: string;
  totalTtc: number;
}

interface GedDocumentsTabProps {
  companies: CompanyOption[];
  categories: GedCategoryDto[];
  initialCompanyFilter?: string;
  onCategoriesReload: () => void;
  onChanged?: () => void;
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

export function GedDocumentsTab({
  companies,
  categories,
  initialCompanyFilter = 'ALL',
  onCategoriesReload,
  onChanged,
}: GedDocumentsTabProps) {
  const [docsData, setDocsData] = useState<ListDocumentsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState(initialCompanyFilter);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [yearFilter, setYearFilter] = useState('ALL');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [originFilter, setOriginFilter] = useState('ALL');
  const [archivedFilter, setArchivedFilter] = useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [tagFilter, setTagFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null);
  const [page, setPage] = useState(1);

  // Folder explorer state for selected company
  const [folders, setFolders] = useState<DocumentFolderDto[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderParentId, setNewFolderParentId] = useState<string>('');
  const [renamingFolder, setRenamingFolder] =
    useState<DocumentFolderDto | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState('');
  const [deletingFolder, setDeletingFolder] =
    useState<DocumentFolderDto | null>(null);

  // Upload form
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [uploadCompanyId, setUploadCompanyId] = useState('');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] = useState('Déclarations TVA');
  const [uploadYear, setUploadYear] = useState(
    String(new Date().getFullYear())
  );
  const [uploadMonth, setUploadMonth] = useState(
    String(new Date().getMonth() + 1)
  );
  const [uploadPeriod, setUploadPeriod] = useState('');
  const [uploadFolderId, setUploadFolderId] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [uploadDeadlineId, setUploadDeadlineId] = useState('');
  const [uploadInvoiceId, setUploadInvoiceId] = useState('');
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadClientComment, setUploadClientComment] = useState('');
  const [uploadInternalNotes, setUploadInternalNotes] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadCompanyFolders, setUploadCompanyFolders] = useState<
    DocumentFolderDto[]
  >([]);
  const [uploadDeadlines, setUploadDeadlines] = useState<DeadlineOption[]>([]);
  const [uploadInvoices, setUploadInvoices] = useState<InvoiceOption[]>([]);

  // Categories manager modal
  const [showCategoriesModal, setShowCategoriesModal] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatParentId, setNewCatParentId] = useState('');
  const [editingCat, setEditingCat] = useState<GedCategoryDto | null>(null);
  const [editCatName, setEditCatName] = useState('');

  // Document modals: Edit metadata, Rename, Move, Detail/History+Comments, Preview, Delete
  const [editingDoc, setEditingDoc] = useState<DocumentItemDto | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editYear, setEditYear] = useState('');
  const [editMonth, setEditMonth] = useState('');
  const [editPeriod, setEditPeriod] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editClientComment, setEditClientComment] = useState('');
  const [editInternalNotes, setEditInternalNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [renamingDoc, setRenamingDoc] = useState<DocumentItemDto | null>(null);
  const [renameDocTitle, setRenameDocTitle] = useState('');

  const [movingDoc, setMovingDoc] = useState<DocumentItemDto | null>(null);
  const [moveFolders, setMoveFolders] = useState<DocumentFolderDto[]>([]);
  const [moveTargetFolderId, setMoveTargetFolderId] = useState('');
  const [moveTargetCategory, setMoveTargetCategory] = useState('');

  const [detailDoc, setDetailDoc] = useState<DocumentItemDto | null>(null);
  const [detailHistory, setDetailHistory] = useState<DocumentActivityLogDto[]>(
    []
  );
  const [noteClientComment, setNoteClientComment] = useState('');
  const [noteInternalNotes, setNoteInternalNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);

  const [previewDoc, setPreviewDoc] = useState<DocumentItemDto | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<DocumentItemDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setCompanyFilter(initialCompanyFilter);
    setSelectedFolderId(null);
    setPage(1);
  }, [initialCompanyFilter]);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (companies.length > 0 && !uploadCompanyId) {
      setUploadCompanyId(String(companies[0].id));
    }
  }, [companies, uploadCompanyId]);

  const loadCompanyFolders = useCallback(async () => {
    if (companyFilter === 'ALL') {
      setFolders([]);
      setSelectedFolderId(null);
      return;
    }
    setLoadingFolders(true);
    try {
      const res = await apiRequest<{ folders: DocumentFolderDto[] }>(
        `/api/admin/ged/folders?companyId=${companyFilter}&includeArchivedDocs=${
          archivedFilter !== 'ACTIVE'
        }`
      );
      setFolders(res.folders);
    } catch {
      setFolders([]);
    } finally {
      setLoadingFolders(false);
    }
  }, [companyFilter, archivedFilter]);

  useEffect(() => {
    void loadCompanyFolders();
  }, [loadCompanyFolders]);

  // Load links when upload company changes
  useEffect(() => {
    if (!showUploadForm || !uploadCompanyId) return;
    let active = true;
    Promise.all([
      apiRequest<{ folders: DocumentFolderDto[] }>(
        `/api/admin/ged/folders?companyId=${uploadCompanyId}`
      ).catch(() => ({ folders: [] })),
      apiRequest<{ items: DeadlineOption[] }>(
        `/api/admin/deadlines?companyId=${uploadCompanyId}`
      ).catch(() => ({ items: [] })),
      apiRequest<{ items: InvoiceOption[] }>(
        `/api/admin/finance/invoices?companyId=${uploadCompanyId}`
      ).catch(() => ({ items: [] })),
    ]).then(([fRes, dRes, iRes]) => {
      if (!active) return;
      setUploadCompanyFolders(fRes.folders || []);
      setUploadDeadlines(dRes.items || []);
      setUploadInvoices(iRes.items || []);
    });
    return () => {
      active = false;
    };
  }, [showUploadForm, uploadCompanyId]);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '15',
        archived: archivedFilter,
      });
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (yearFilter !== 'ALL') qs.set('year', yearFilter);
      if (monthFilter !== 'ALL') qs.set('month', monthFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (originFilter !== 'ALL') qs.set('sourceOrigin', originFilter);
      if (selectedFolderId) qs.set('folderId', String(selectedFolderId));
      if (tagFilter.trim()) qs.set('tag', tagFilter.trim());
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
            : 'Impossible de charger les documents.',
      });
    } finally {
      setLoading(false);
    }
  }, [
    page,
    archivedFilter,
    companyFilter,
    categoryFilter,
    yearFilter,
    monthFilter,
    statusFilter,
    originFilter,
    selectedFolderId,
    tagFilter,
    dateFrom,
    dateTo,
    searchQuery,
  ]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const handleInitCompanyTree = async () => {
    if (companyFilter === 'ALL') return;
    try {
      const targetYear =
        yearFilter !== 'ALL' ? Number(yearFilter) : new Date().getFullYear();
      await apiRequest('/api/admin/ged/folders/init-company', {
        method: 'POST',
        body: JSON.stringify({
          companyId: Number(companyFilter),
          year: targetYear,
          includeMonths: true,
          includeCategories: true,
        }),
      });
      setNotice({
        type: 'success',
        message: `Dossier numérique ${targetYear} initialisé (Année, Mois et Catégories).`,
      });
      void loadCompanyFolders();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible d'initialiser l'arborescence.",
      });
    }
  };

  const handleCreateFolder = async (e: FormEvent) => {
    e.preventDefault();
    if (companyFilter === 'ALL' || !newFolderName.trim()) return;
    try {
      await apiRequest('/api/admin/ged/folders', {
        method: 'POST',
        body: JSON.stringify({
          companyId: Number(companyFilter),
          parentId: newFolderParentId ? Number(newFolderParentId) : null,
          name: newFolderName.trim(),
        }),
      });
      setNewFolderName('');
      setNotice({ type: 'success', message: 'Dossier personnalisé créé.' });
      void loadCompanyFolders();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de créer le dossier.',
      });
    }
  };

  const handleRenameFolderSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!renamingFolder || !renameFolderValue.trim()) return;
    try {
      await apiRequest(`/api/admin/ged/folders/${renamingFolder.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: renameFolderValue.trim() }),
      });
      setRenamingFolder(null);
      setNotice({ type: 'success', message: 'Dossier renommé.' });
      void loadCompanyFolders();
      void loadDocuments();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de renommer le dossier.',
      });
    }
  };

  const handleDeleteFolderConfirm = async () => {
    if (!deletingFolder) return;
    try {
      await apiRequest(`/api/admin/ged/folders/${deletingFolder.id}`, {
        method: 'DELETE',
      });
      if (selectedFolderId === deletingFolder.id) setSelectedFolderId(null);
      setDeletingFolder(null);
      setNotice({ type: 'success', message: 'Dossier supprimé.' });
      void loadCompanyFolders();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de supprimer le dossier.',
      });
      setDeletingFolder(null);
    }
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!uploadCompanyId || !uploadFile) {
      setNotice({
        type: 'error',
        message: 'Sélectionnez une entreprise et un fichier valide.',
      });
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('companyId', uploadCompanyId);
      formData.append('title', uploadTitle.trim());
      formData.append('category', uploadCategory);
      if (uploadYear) formData.append('year', uploadYear);
      if (uploadMonth) formData.append('month', uploadMonth);
      if (uploadPeriod.trim())
        formData.append('accountingPeriod', uploadPeriod.trim());
      if (uploadFolderId) formData.append('folderId', uploadFolderId);
      if (uploadTags.trim()) formData.append('tags', uploadTags.trim());
      if (uploadDeadlineId) formData.append('taxDeadlineId', uploadDeadlineId);
      if (uploadInvoiceId) formData.append('invoiceId', uploadInvoiceId);
      if (uploadDescription.trim())
        formData.append('description', uploadDescription.trim());
      if (uploadClientComment.trim())
        formData.append('clientComment', uploadClientComment.trim());
      if (uploadInternalNotes.trim())
        formData.append('internalNotes', uploadInternalNotes.trim());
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
          body?.error || 'Échec du téléversement.',
          res.status
        );
      }

      setUploadTitle('');
      setUploadPeriod('');
      setUploadTags('');
      setUploadDescription('');
      setUploadClientComment('');
      setUploadInternalNotes('');
      setUploadDeadlineId('');
      setUploadInvoiceId('');
      setUploadFolderId('');
      setUploadFile(null);
      setShowUploadForm(false);
      setNotice({
        type: 'success',
        message: `Document « ${body.document.title} » classé dans ${
          body.document.folderPath || body.document.category
        }.`,
      });
      void loadDocuments();
      void loadCompanyFolders();
      onChanged?.();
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

  const openEditModal = (doc: DocumentItemDto) => {
    setEditingDoc(doc);
    setEditTitle(doc.title);
    setEditCategory(doc.category);
    setEditYear(doc.year ? String(doc.year) : '');
    setEditMonth(doc.month ? String(doc.month) : '');
    setEditPeriod(doc.accountingPeriod || '');
    setEditTags(doc.tags.join(', '));
    setEditDescription(doc.description || '');
    setEditClientComment(doc.clientComment || '');
    setEditInternalNotes(doc.internalNotes || '');
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;
    setSavingEdit(true);
    try {
      await apiRequest(`/api/admin/documents/${editingDoc.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          companyId: editingDoc.companyId,
          title: editTitle.trim(),
          category: editCategory,
          year: editYear ? Number(editYear) : null,
          month: editMonth ? Number(editMonth) : null,
          accountingPeriod: editPeriod.trim() || null,
          tags: editTags,
          description: editDescription.trim() || null,
          clientComment: editClientComment.trim() || null,
          internalNotes: editInternalNotes.trim() || null,
        }),
      });
      setEditingDoc(null);
      setNotice({
        type: 'success',
        message: 'Métadonnées du document enregistrées.',
      });
      void loadDocuments();
      onChanged?.();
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

  const handleRenameDocSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!renamingDoc) return;
    try {
      await apiRequest(`/api/admin/documents/${renamingDoc.id}/rename`, {
        method: 'PATCH',
        body: JSON.stringify({ title: renameDocTitle.trim() }),
      });
      setRenamingDoc(null);
      setNotice({ type: 'success', message: 'Document renommé.' });
      void loadDocuments();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError ? err.message : 'Erreur lors du renommage.',
      });
    }
  };

  const openMoveModal = async (doc: DocumentItemDto) => {
    setMovingDoc(doc);
    setMoveTargetFolderId(doc.folderId ? String(doc.folderId) : '');
    setMoveTargetCategory(doc.category);
    try {
      const res = await apiRequest<{ folders: DocumentFolderDto[] }>(
        `/api/admin/ged/folders?companyId=${doc.companyId}`
      );
      setMoveFolders(res.folders);
    } catch {
      setMoveFolders([]);
    }
  };

  const handleMoveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!movingDoc) return;
    try {
      await apiRequest(`/api/admin/documents/${movingDoc.id}/move`, {
        method: 'PATCH',
        body: JSON.stringify({
          folderId: moveTargetFolderId ? Number(moveTargetFolderId) : null,
          category: moveTargetCategory,
        }),
      });
      setMovingDoc(null);
      setNotice({
        type: 'success',
        message: 'Document déplacé / reclassé avec succès.',
      });
      void loadDocuments();
      void loadCompanyFolders();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError ? err.message : 'Erreur lors du déplacement.',
      });
    }
  };

  const handleToggleArchive = async (doc: DocumentItemDto) => {
    try {
      await apiRequest(`/api/admin/documents/${doc.id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: !doc.isArchived }),
      });
      setNotice({
        type: 'success',
        message: doc.isArchived
          ? `Document « ${doc.title} » restauré.`
          : `Document « ${doc.title} » archivé.`,
      });
      void loadDocuments();
      void loadCompanyFolders();
      onChanged?.();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError ? err.message : "Erreur d'archivage.",
      });
    }
  };

  const openDetailModal = async (doc: DocumentItemDto) => {
    setDetailDoc(doc);
    setNoteClientComment(doc.clientComment || '');
    setNoteInternalNotes(doc.internalNotes || '');
    try {
      const res = await apiRequest<{
        document: DocumentItemDto;
        history: DocumentActivityLogDto[];
      }>(`/api/admin/documents/${doc.id}`);
      setDetailDoc(res.document);
      setDetailHistory(res.history);
    } catch {
      setDetailHistory([]);
    }
  };

  const handleSaveNotes = async (e: FormEvent) => {
    e.preventDefault();
    if (!detailDoc) return;
    setSavingNotes(true);
    try {
      const res = await apiRequest<{ document: DocumentItemDto }>(
        `/api/admin/documents/${detailDoc.id}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({
            clientComment: noteClientComment.trim() || null,
            internalNotes: noteInternalNotes.trim() || null,
          }),
        }
      );
      setDetailDoc(res.document);
      const histRes = await apiRequest<{ history: DocumentActivityLogDto[] }>(
        `/api/admin/documents/${detailDoc.id}/history`
      );
      setDetailHistory(histRes.history);
      setNotice({
        type: 'success',
        message: 'Commentaire client et note interne enregistrés.',
      });
      void loadDocuments();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible d'enregistrer les notes.",
      });
    } finally {
      setSavingNotes(false);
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
      void loadCompanyFolders();
      onChanged?.();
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

  // GED Category management actions
  const handleCreateGedCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (newCatName.trim().length < 2) return;
    try {
      await apiRequest('/api/admin/ged/categories', {
        method: 'POST',
        body: JSON.stringify({
          name: newCatName.trim(),
          parentId: newCatParentId ? Number(newCatParentId) : null,
        }),
      });
      setNewCatName('');
      setNewCatParentId('');
      onCategoriesReload();
      setNotice({ type: 'success', message: 'Catégorie ajoutée.' });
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

  const handleSaveCategoryRename = async (cat: GedCategoryDto) => {
    if (editCatName.trim().length < 2) return;
    try {
      await apiRequest(`/api/admin/ged/categories/${cat.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: editCatName.trim() }),
      });
      setEditingCat(null);
      onCategoriesReload();
      void loadDocuments();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError ? err.message : 'Erreur de renommage.',
      });
    }
  };

  const handleDeleteGedCategory = async (cat: GedCategoryDto) => {
    try {
      await apiRequest(`/api/admin/ged/categories/${cat.id}`, {
        method: 'DELETE',
      });
      onCategoriesReload();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Suppression impossible (catégorie utilisée ou système).',
      });
    }
  };

  const topCategories = categories.filter(
    (c) => c.parentId === null && c.isActive
  );
  const yearOptions = Array.from(
    { length: 8 },
    (_, i) => new Date().getFullYear() + 1 - i
  );

  // Organize company folder tree nicely
  const rootFolders = folders.filter((f) => f.parentId === null);
  const childrenByParent = new Map<number, DocumentFolderDto[]>();
  for (const f of folders) {
    if (f.parentId !== null) {
      const list = childrenByParent.get(f.parentId) || [];
      list.push(f);
      childrenByParent.set(f.parentId, list);
    }
  }

  const renderFolderBranch = (folder: DocumentFolderDto, depth = 0) => {
    const children = childrenByParent.get(folder.id) || [];
    const isSelected = selectedFolderId === folder.id;
    return (
      <div key={folder.id}>
        <div
          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded text-xs transition-colors ${
            isSelected
              ? 'bg-navy-900 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
          style={{ paddingLeft: `${depth * 14 + 10}px` }}
        >
          <button
            type="button"
            onClick={() => {
              setSelectedFolderId(isSelected ? null : folder.id);
              setPage(1);
            }}
            className="flex items-center gap-2 min-w-0 flex-1 text-left"
          >
            <Folder
              className={`h-3.5 w-3.5 shrink-0 ${
                isSelected ? 'text-gold-400' : 'text-slate-400'
              }`}
            />
            <span className="truncate font-medium">{folder.name}</span>
          </button>
          <div className="flex items-center gap-1 shrink-0">
            <span
              className={`font-mono tabular-nums text-[11px] ${
                isSelected ? 'text-slate-200' : 'text-slate-400'
              }`}
            >
              {folder.documentCount}
            </span>
            {folder.folderType !== 'COMPANY_ROOT' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setRenamingFolder(folder);
                    setRenameFolderValue(folder.name);
                  }}
                  title="Renommer le dossier"
                  className={`p-0.5 rounded ${
                    isSelected ? 'hover:bg-navy-800' : 'hover:bg-slate-200'
                  }`}
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingFolder(folder)}
                  title="Supprimer le dossier"
                  className={`p-0.5 rounded ${
                    isSelected
                      ? 'hover:bg-navy-800 text-red-200'
                      : 'hover:bg-red-50 text-red-600'
                  }`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
        </div>
        {children.map((ch) => renderFolderBranch(ch, depth + 1))}
      </div>
    );
  };

  return (
    <div className="space-y-5">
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

      {/* Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Dossiers numériques & coffre-fort documentaire
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Formats acceptés : PDF, JPG, JPEG, PNG, DOCX, XLSX · Classement
            structuré par entreprise, exercice, mois et catégorie
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setShowCategoriesModal(true)}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Catégories ({topCategories.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setShowUploadForm((prev) => !prev)}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {showUploadForm ? 'Fermer le dépôt' : 'Téléverser un document'}
            </span>
          </button>
        </div>
      </div>

      {/* Upload Form */}
      {showUploadForm && (
        <form
          onSubmit={handleUploadSubmit}
          className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900">
              Déposer et classer un nouveau document
            </h4>
            <span className="text-xs text-slate-500">
              PDF, JPG, JPEG, PNG, DOCX, XLSX
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Entreprise *
              </label>
              <select
                required
                value={uploadCompanyId}
                onChange={(e) => {
                  setUploadCompanyId(e.target.value);
                  setUploadFolderId('');
                  setUploadDeadlineId('');
                  setUploadInvoiceId('');
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Sélectionner...</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.companyName} (IF {c.ifNumber})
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
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Ex. Déclaration TVA Octobre 2026"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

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
                Exercice / Année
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
                Période comptable (libellé)
              </label>
              <input
                type="text"
                value={uploadPeriod}
                onChange={(e) => setUploadPeriod(e.target.value)}
                placeholder="Ex. T4 2026 / Exercice 2026"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Dossier de destination
              </label>
              <select
                value={uploadFolderId}
                onChange={(e) => setUploadFolderId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Classement automatique (Année / Catégorie)</option>
                {uploadCompanyFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.year ? ` (${f.year})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Mots-clés / Tags (séparés par virgule)
              </label>
              <input
                type="text"
                value={uploadTags}
                onChange={(e) => setUploadTags(e.target.value)}
                placeholder="Ex. TVA, urgent, banque"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Fichier *
              </label>
              <input
                type="file"
                required
                accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                className="w-full max-w-full overflow-hidden text-xs text-slate-600 file:mr-3 file:py-2 sm:file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:bg-slate-50"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Lier à une échéance fiscale (optionnel)
              </label>
              <select
                value={uploadDeadlineId}
                onChange={(e) => setUploadDeadlineId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Aucune</option>
                {uploadDeadlines.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} ({d.dueDate})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Lier à une facture cabinet (optionnel)
              </label>
              <select
                value={uploadInvoiceId}
                onChange={(e) => setUploadInvoiceId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Aucune</option>
                {uploadInvoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.reference}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Description
              </label>
              <input
                type="text"
                value={uploadDescription}
                onChange={(e) => setUploadDescription(e.target.value)}
                placeholder="Observations sur la pièce..."
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">
                Commentaire visible par le client
              </label>
              <input
                type="text"
                value={uploadClientComment}
                onChange={(e) => setUploadClientComment(e.target.value)}
                placeholder="Note visible dans l'espace client..."
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block font-medium text-amber-800 mb-1">
                Note interne confidentielle
              </label>
              <input
                type="text"
                value={uploadInternalNotes}
                onChange={(e) => setUploadInternalNotes(e.target.value)}
                placeholder="Visible Admin uniquement..."
                className="w-full px-3 py-2 border border-amber-200 bg-amber-50/40 rounded-md"
              />
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 sm:gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowUploadForm(false)}
              className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="px-5 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-60"
            >
              {uploading ? 'Enregistrement...' : 'Enregistrer et classer'}
            </button>
          </div>
        </form>
      )}

      {/* Multicriteria Search */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative lg:col-span-2">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Rechercher titre, nom de fichier, société, IF, période ou mot-clé..."
              aria-label="Recherche multicritère"
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>

          <select
            value={companyFilter}
            onChange={(e) => {
              setCompanyFilter(e.target.value);
              setSelectedFolderId(null);
              setPage(1);
            }}
            aria-label="Entreprise"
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
            aria-label="Catégorie"
            className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Toutes catégories</option>
            {topCategories.map((cat) => (
              <option key={cat.id} value={cat.name}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
          <select
            value={yearFilter}
            onChange={(e) => {
              setYearFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Année"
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
            value={monthFilter}
            onChange={(e) => {
              setMonthFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Mois"
            className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous les mois</option>
            {MONTHS_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Statut document"
            className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts</option>
            {DOC_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <select
            value={originFilter}
            onChange={(e) => {
              setOriginFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Origine"
            className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Origine : Toutes</option>
            <option value="ADMIN">Cabinet (Admin)</option>
            <option value="CLIENT">Transmis par Client</option>
          </select>

          <select
            value={archivedFilter}
            onChange={(e) => {
              setArchivedFilter(
                e.target.value as 'ACTIVE' | 'ARCHIVED' | 'ALL'
              );
              setPage(1);
            }}
            aria-label="Archivage"
            className="px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ACTIVE">Actifs uniquement</option>
            <option value="ARCHIVED">Archivés uniquement</option>
            <option value="ALL">Actifs + Archivés</option>
          </select>

          <input
            type="text"
            value={tagFilter}
            onChange={(e) => {
              setTagFilter(e.target.value);
              setPage(1);
            }}
            placeholder="Tag / mot-clé..."
            aria-label="Filtrer par mot-clé"
            className="px-2.5 py-2 text-xs border border-slate-200 rounded-md"
          />

          <div className="sm:col-span-2 lg:col-span-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              aria-label="Du"
              className="w-full px-2 py-2 text-xs border border-slate-200 rounded-md"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              aria-label="Au"
              className="w-full px-2 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>
        </div>
      </div>

      {/* Main Split: Folder Explorer (when a company is selected) + Documents Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <aside className="lg:col-span-4 xl:col-span-3 bg-white border border-slate-200 rounded-lg p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-900">
              Arborescence entreprise
            </h4>
            {companyFilter !== 'ALL' && (
              <button
                type="button"
                onClick={handleInitCompanyTree}
                className="text-[11px] font-medium text-navy-900 hover:underline"
              >
                Initialiser année
              </button>
            )}
          </div>

          {companyFilter === 'ALL' ? (
            <p className="text-xs text-slate-500 leading-relaxed">
              Sélectionnez une entreprise ci-dessus pour explorer son dossier
              numérique par année, mois, catégorie et sous-dossiers.
            </p>
          ) : loadingFolders ? (
            <p className="text-xs text-slate-500">Chargement des dossiers...</p>
          ) : (
            <>
              <div className="space-y-1 max-h-[260px] lg:max-h-96 overflow-y-auto pr-1">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFolderId(null);
                    setPage(1);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs font-medium ${
                    selectedFolderId === null
                      ? 'bg-navy-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span>Tous les dossiers</span>
                </button>
                {rootFolders.length === 0 ? (
                  <p className="text-xs text-slate-500 pt-2">
                    Aucun dossier créé. Cliquez sur « Initialiser année » ou
                    ajoutez un dossier ci-dessous.
                  </p>
                ) : (
                  rootFolders.map((rf) => renderFolderBranch(rf, 0))
                )}
              </div>

              <form
                onSubmit={handleCreateFolder}
                className="pt-3 border-t border-slate-200 space-y-2 text-xs"
              >
                <p className="font-medium text-slate-700 flex items-center gap-1.5">
                  <FolderPlus className="h-3.5 w-3.5 text-slate-500" />
                  <span>Nouveau sous-dossier</span>
                </p>
                <select
                  value={newFolderParentId}
                  onChange={(e) => setNewFolderParentId(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded bg-white"
                >
                  <option value="">À la racine de l'entreprise</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      Sous : {f.name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="Nom du dossier..."
                    className="flex-1 min-w-0 px-2.5 py-1.5 border border-slate-200 rounded"
                  />
                  <button
                    type="submit"
                    disabled={!newFolderName.trim()}
                    className="px-3 py-1.5 rounded bg-navy-900 text-white font-medium disabled:opacity-40"
                  >
                    Créer
                  </button>
                </div>
              </form>
            </>
          )}
        </aside>

        <div className="lg:col-span-8 xl:col-span-9 bg-white border border-slate-200 rounded-lg overflow-hidden">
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
                Déposez un document ou ajustez les filtres de recherche.
              </p>
            </div>
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-100 text-xs">
                {docsData.items.map((doc) => (
                  <div key={doc.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDetailModal(doc)}
                            className="font-semibold text-slate-900 hover:text-navy-900 hover:underline text-left break-words"
                          >
                            {doc.title}
                          </button>
                          {doc.isArchived && (
                            <span className="text-[11px] font-medium text-slate-500">
                              (Archivé)
                            </span>
                          )}
                        </div>
                        <p className="text-slate-500 mt-0.5 font-mono tabular-nums break-all">
                          {doc.originalFilename} · {formatFileSize(doc.fileSize)}
                        </p>
                      </div>
                      <div className="shrink-0">
                        <StatusText status={doc.documentStatus} />
                      </div>
                    </div>

                    <div className="text-slate-600 space-y-0.5">
                      <p>
                        <span className="font-medium text-slate-800">
                          {doc.companyName}
                        </span>{' '}
                        ·{' '}
                        <span className="text-slate-500">
                          {doc.sourceOrigin === 'CLIENT'
                            ? 'Transmis par client'
                            : 'Cabinet'}
                        </span>
                      </p>
                      <p>
                        {doc.category} ·{' '}
                        <span className="font-mono tabular-nums">
                          {doc.accountingPeriod ||
                            (doc.year
                              ? `${doc.month ? `${String(doc.month).padStart(2, '0')}/` : ''}${doc.year}`
                              : '—')}
                        </span>
                      </p>
                      {doc.folderPath && (
                        <p className="text-slate-400 break-words">
                          {doc.folderPath}
                        </p>
                      )}
                      {doc.tags.length > 0 && (
                        <p className="text-gold-600 flex items-center gap-1 flex-wrap">
                          <Tag className="h-3 w-3 shrink-0" />
                          <span>{doc.tags.join(', ')}</span>
                        </p>
                      )}
                      <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                        {formatDateTimeCasablanca(doc.createdAt)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        title="Aperçu"
                        aria-label={`Aperçu ${doc.title}`}
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </button>
                      <a
                        href={`/api/admin/documents/${doc.id}/download`}
                        download={doc.originalFilename}
                        title="Télécharger"
                        aria-label={`Télécharger ${doc.title}`}
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => openDetailModal(doc)}
                        title="Historique, commentaires & notes internes"
                        aria-label="Historique et notes"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <History className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openMoveModal(doc)}
                        title="Déplacer / Classer"
                        aria-label="Déplacer"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <FolderInput className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingDoc(doc);
                          setRenameDocTitle(doc.title);
                        }}
                        title="Renommer"
                        aria-label="Renommer"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                      >
                        <span className="text-[10px] font-semibold px-0.5">
                          Aa
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(doc)}
                        title="Modifier métadonnées"
                        aria-label="Modifier métadonnées"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleArchive(doc)}
                        title={doc.isArchived ? 'Restaurer' : 'Archiver'}
                        aria-label={doc.isArchived ? 'Restaurer' : 'Archiver'}
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                      >
                        {doc.isArchived ? (
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingDoc(doc)}
                        title="Supprimer définitivement"
                        aria-label="Supprimer définitivement"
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
                      <th className="py-3 px-4">Document & Dossier</th>
                      <th className="py-3 px-4">Entreprise</th>
                      <th className="py-3 px-4">Catégorie / Période</th>
                      <th className="py-3 px-4">Statut</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {docsData.items.map((doc) => (
                      <tr key={doc.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4 max-w-xs">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openDetailModal(doc)}
                              className="font-semibold text-slate-900 hover:text-navy-900 hover:underline text-left truncate"
                            >
                              {doc.title}
                            </button>
                            {doc.isArchived && (
                              <span className="text-[11px] font-medium text-slate-500">
                                (Archivé)
                              </span>
                            )}
                          </div>
                          <p className="text-slate-500 mt-0.5 font-mono tabular-nums truncate">
                            {doc.originalFilename} ·{' '}
                            {formatFileSize(doc.fileSize)}
                          </p>
                          {doc.folderPath && (
                            <p className="text-slate-400 mt-0.5 truncate">
                              {doc.folderPath}
                            </p>
                          )}
                          {doc.tags.length > 0 && (
                            <p className="text-gold-600 mt-0.5 flex items-center gap-1 truncate">
                              <Tag className="h-3 w-3 shrink-0" />
                              <span>{doc.tags.join(', ')}</span>
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <p className="font-medium text-slate-800">
                            {doc.companyName}
                          </p>
                          <p className="text-slate-500 font-mono tabular-nums">
                            {doc.sourceOrigin === 'CLIENT'
                              ? 'Transmis par client'
                              : 'Cabinet'}
                          </p>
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
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              title="Aperçu"
                              className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                            <a
                              href={`/api/admin/documents/${doc.id}/download`}
                              download={doc.originalFilename}
                              title="Télécharger"
                              className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => openDetailModal(doc)}
                              title="Historique, commentaires & notes internes"
                              className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <History className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openMoveModal(doc)}
                              title="Déplacer / Classer"
                              className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingDoc(doc);
                                setRenameDocTitle(doc.title);
                              }}
                              title="Renommer"
                              className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                            >
                              <span className="text-[10px] font-semibold px-0.5">
                                Aa
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(doc)}
                              title="Modifier métadonnées"
                              className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleArchive(doc)}
                              title={doc.isArchived ? 'Restaurer' : 'Archiver'}
                              className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                            >
                              {doc.isArchived ? (
                                <ArchiveRestore className="h-3.5 w-3.5" />
                              ) : (
                                <Archive className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeletingDoc(doc)}
                              title="Supprimer définitivement"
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

              <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {docsData.page} sur {docsData.totalPages} ·{' '}
                  {docsData.total} document{docsData.total > 1 ? 's' : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={docsData.page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Précédent</span>
                  </button>
                  <button
                    type="button"
                    disabled={docsData.page >= docsData.totalPages}
                    onClick={() =>
                      setPage((p) => Math.min(docsData.totalPages, p + 1))
                    }
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  >
                    <span>Suivant</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Edit Metadata Modal */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Modifier les métadonnées
              </h3>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Titre *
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
                  Catégorie
                </label>
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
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
                  Période comptable
                </label>
                <input
                  type="text"
                  value={editPeriod}
                  onChange={(e) => setEditPeriod(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Année
                </label>
                <input
                  type="number"
                  value={editYear}
                  onChange={(e) => setEditYear(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Mois (1–12)
                </label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={editMonth}
                  onChange={(e) => setEditMonth(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Mots-clés / Tags (séparés par virgule)
                </label>
                <input
                  type="text"
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Commentaire visible client
                </label>
                <input
                  type="text"
                  value={editClientComment}
                  onChange={(e) => setEditClientComment(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-amber-800 mb-1">
                  Note interne cabinet (confidentielle)
                </label>
                <input
                  type="text"
                  value={editInternalNotes}
                  onChange={(e) => setEditInternalNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-amber-200 bg-amber-50/40 rounded-md"
                />
              </div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md"
              >
                {savingEdit ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Document Modal */}
      {renamingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleRenameDocSubmit}
            className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 text-xs max-h-[92dvh] overflow-y-auto"
          >
            <h3 className="text-sm font-semibold text-slate-900">
              Renommer le document
            </h3>
            <input
              type="text"
              required
              value={renameDocTitle}
              onChange={(e) => setRenameDocTitle(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenamingDoc(null)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 border border-slate-200 rounded-md text-slate-700"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 bg-navy-900 text-white rounded-md font-medium"
              >
                Renommer
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move / Reclassify Modal */}
      {movingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleMoveSubmit}
            className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 text-xs max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Déplacer / Reclasser « {movingDoc.title} »
              </h3>
              <button
                type="button"
                onClick={() => setMovingDoc(null)}
                className="p-1 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Dossier numérique cible ({movingDoc.companyName})
              </label>
              <select
                value={moveTargetFolderId}
                onChange={(e) => setMoveTargetFolderId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Hors dossier spécifique</option>
                {moveFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.year ? ` (${f.year})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Catégorie
              </label>
              <select
                value={moveTargetCategory}
                onChange={(e) => setMoveTargetCategory(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                {topCategories.map((cat) => (
                  <option key={cat.id} value={cat.name}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setMovingDoc(null)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 border border-slate-200 rounded-md text-slate-700"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 bg-navy-900 text-white rounded-md font-medium"
              >
                Déplacer
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Detail, Comments & Activity History Modal */}
      {detailDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5 max-h-[92dvh] overflow-y-auto text-xs">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {detailDoc.title}
                </h3>
                <p className="text-slate-500 mt-0.5">
                  {detailDoc.companyName} · {detailDoc.category} ·{' '}
                  <StatusText status={detailDoc.documentStatus} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailDoc(null)}
                className="p-1 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md">
              <div>
                <span className="text-slate-500">Chemin dossier</span>
                <p className="font-medium text-slate-800 mt-0.5">
                  {detailDoc.folderPath || 'Non classé'}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Échéance / Facture liée</span>
                <p className="font-medium text-slate-800 mt-0.5">
                  {detailDoc.taxDeadlineTitle ||
                    detailDoc.invoiceReference ||
                    'Aucun lien'}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Tags</span>
                <p className="font-medium text-slate-800 mt-0.5">
                  {detailDoc.tags.length > 0 ? detailDoc.tags.join(', ') : '—'}
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveNotes} className="space-y-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Commentaire visible par le client
                </label>
                <textarea
                  rows={2}
                  value={noteClientComment}
                  onChange={(e) => setNoteClientComment(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block font-medium text-amber-800 mb-1">
                  Note interne cabinet (strictement confidentielle)
                </label>
                <textarea
                  rows={2}
                  value={noteInternalNotes}
                  onChange={(e) => setNoteInternalNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-amber-200 bg-amber-50/40 rounded-md"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingNotes}
                  className="w-full sm:w-auto px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white font-medium disabled:opacity-60"
                >
                  {savingNotes
                    ? 'Enregistrement...'
                    : 'Mettre à jour commentaires & notes'}
                </button>
              </div>
            </form>

            <div className="border-t border-slate-200 pt-4 space-y-2">
              <h4 className="font-semibold text-slate-900">
                Historique documentaire ({detailHistory.length})
              </h4>
              {detailHistory.length === 0 ? (
                <p className="text-slate-500">Aucun événement enregistré.</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {detailHistory.map((h) => (
                    <div
                      key={h.id}
                      className="flex flex-wrap items-start justify-between gap-2 p-2.5 bg-slate-50 rounded border border-slate-100"
                    >
                      <div className="min-w-0">
                        <p className="text-slate-800 font-medium break-words">{h.summary}</p>
                        <p className="text-slate-500 mt-0.5">
                          {h.actorRole} · {h.actorLabel}
                        </p>
                      </div>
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

      {/* Categories & Subcategories Manager Modal */}
      {showCategoriesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Catégories & sous-catégories documentaires
              </h3>
              <button
                type="button"
                onClick={() => setShowCategoriesModal(false)}
                className="p-1 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateGedCategory} className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="Nom de catégorie ou sous-catégorie..."
                  className="px-3 py-2 border border-slate-300 rounded-md"
                />
                <select
                  value={newCatParentId}
                  onChange={(e) => setNewCatParentId(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Catégorie principale</option>
                  {topCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      Sous-catégorie de : {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-navy-900 text-white font-medium"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Ajouter</span>
              </button>
            </form>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
              {categories.map((cat) => (
                <div
                  key={cat.id}
                  className="px-3 py-2 flex items-center justify-between gap-2"
                >
                  {editingCat?.id === cat.id ? (
                    <div className="flex items-center gap-2 flex-1">
                      <input
                        type="text"
                        value={editCatName}
                        onChange={(e) => setEditCatName(e.target.value)}
                        className="flex-1 px-2 py-1 border border-slate-300 rounded"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveCategoryRename(cat)}
                        className="text-navy-900 font-medium"
                      >
                        OK
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCat(null)}
                        className="text-slate-500"
                      >
                        Annuler
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0">
                        <span
                          className={`font-medium ${
                            cat.parentId ? 'pl-4 text-slate-600' : 'text-slate-900'
                          }`}
                        >
                          {cat.parentId ? `↳ ${cat.name}` : cat.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCat(cat);
                            setEditCatName(cat.name);
                          }}
                          className="p-1 text-slate-500 hover:text-slate-900"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        {!cat.isDefault && (
                          <button
                            type="button"
                            onClick={() => handleDeleteGedCategory(cat)}
                            className="p-1 text-red-600 hover:text-red-800"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Rename Folder Modal */}
      {renamingFolder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleRenameFolderSubmit}
            className="w-full max-w-sm bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-3 text-xs max-h-[92dvh] overflow-y-auto"
          >
            <h3 className="text-sm font-semibold text-slate-900">
              Renommer le dossier
            </h3>
            <input
              type="text"
              required
              value={renameFolderValue}
              onChange={(e) => setRenameFolderValue(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenamingFolder(null)}
                className="px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 border border-slate-200 rounded-md"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 bg-navy-900 text-white rounded-md font-medium"
              >
                Enregistrer
              </button>
            </div>
          </form>
        </div>
      )}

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

      <ConfirmDialog
        open={Boolean(deletingDoc)}
        title="Supprimer ce document ?"
        description={`Le document « ${deletingDoc?.title} » sera définitivement retiré du stockage sécurisé.`}
        confirmLabel="Supprimer définitivement"
        tone="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeletingDoc(null)}
      />

      <ConfirmDialog
        open={Boolean(deletingFolder)}
        title="Supprimer ce dossier vide ?"
        description={`Le dossier « ${deletingFolder?.name} » sera supprimé de l'arborescence de l'entreprise.`}
        confirmLabel="Supprimer le dossier"
        tone="danger"
        onConfirm={handleDeleteFolderConfirm}
        onCancel={() => setDeletingFolder(null)}
      />
    </div>
  );
}
