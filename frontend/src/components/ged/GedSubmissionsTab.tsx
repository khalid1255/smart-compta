import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Search,
  Eye,
  Download,
  CheckCircle2,
  X,
  Copy,
  Check,
  Clock,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { StatusText } from '../StatusBadge';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import type {
  CompanyOption,
  DocumentFolderDto,
  DocumentLifecycleStatus,
  DocumentSubmissionDto,
  GedCategoryDto,
  ManualReminderPayloadDto,
} from '../../types/ged';
import { formatDateTimeCasablanca, formatFileSize } from '../../utils/format';

interface GedSubmissionsTabProps {
  companies: CompanyOption[];
  categories: GedCategoryDto[];
  initialStatusFilter?: string;
  onChanged?: () => void;
}

const SUBMISSION_STATUSES: readonly DocumentLifecycleStatus[] = [
  'Envoyé',
  'Reçu',
  'En cours de traitement',
  'Validé',
  'Refusé',
  'Document à corriger',
];

const REVIEW_DECISIONS: readonly Exclude<DocumentLifecycleStatus, 'Envoyé'>[] = [
  'Reçu',
  'En cours de traitement',
  'Validé',
  'Document à corriger',
  'Refusé',
];

export function GedSubmissionsTab({
  companies,
  categories,
  initialStatusFilter = 'ALL',
  onChanged,
}: GedSubmissionsTabProps) {
  const [items, setItems] = useState<DocumentSubmissionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [companyFilter, setCompanyFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [previewSub, setPreviewSub] = useState<DocumentSubmissionDto | null>(
    null
  );

  // Review modal state
  const [reviewingSub, setReviewingSub] =
    useState<DocumentSubmissionDto | null>(null);
  const [reviewStatus, setReviewStatus] =
    useState<Exclude<DocumentLifecycleStatus, 'Envoyé'>>('Validé');
  const [reviewCategory, setReviewCategory] = useState('');
  const [reviewFolderId, setReviewFolderId] = useState<string>('');
  const [reviewAdminComment, setReviewAdminComment] = useState('');
  const [reviewInternalNotes, setReviewInternalNotes] = useState('');
  const [companyFolders, setCompanyFolders] = useState<DocumentFolderDto[]>([]);
  const [savingReview, setSavingReview] = useState(false);

  // Prepared Email/WhatsApp draft modal
  const [draftModal, setDraftModal] = useState<{
    companyName: string;
    payload: ManualReminderPayloadDto;
  } | null>(null);
  const [copiedKind, setCopiedKind] = useState<'email' | 'whatsapp' | null>(
    null
  );

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchInput), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadSubmissions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const res = await apiRequest<{ items: DocumentSubmissionDto[] }>(
        `/api/admin/document-submissions?${qs.toString()}`
      );
      setItems(res.items);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger les transmissions clients.',
      });
    } finally {
      setLoading(false);
    }
  }, [companyFilter, statusFilter, categoryFilter, searchQuery]);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions]);

  const openReviewModal = async (sub: DocumentSubmissionDto) => {
    setReviewingSub(sub);
    setReviewStatus(
      sub.status === 'Envoyé' ? 'Validé' : (sub.status as any)
    );
    setReviewCategory(sub.category);
    setReviewFolderId('');
    setReviewAdminComment(sub.adminComment || '');
    setReviewInternalNotes(sub.internalNotes || '');

    try {
      const res = await apiRequest<{ folders: DocumentFolderDto[] }>(
        `/api/admin/ged/folders?companyId=${sub.companyId}`
      );
      setCompanyFolders(res.folders);
    } catch {
      setCompanyFolders([]);
    }
  };

  const handleSaveReview = async (e: FormEvent) => {
    e.preventDefault();
    if (!reviewingSub) return;
    setSavingReview(true);
    try {
      const res = await apiRequest<{
        submission: DocumentSubmissionDto;
        manualReminderDraft: ManualReminderPayloadDto;
      }>(`/api/admin/document-submissions/${reviewingSub.id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: reviewStatus,
          category: reviewCategory,
          folderId: reviewFolderId ? Number(reviewFolderId) : undefined,
          adminComment: reviewAdminComment.trim() || null,
          internalNotes: reviewInternalNotes.trim() || null,
        }),
      });
      setReviewingSub(null);
      setNotice({
        type: 'success',
        message: `Document « ${res.submission.title} » mis à jour : ${res.submission.status}. Le client a été notifié.`,
      });
      setDraftModal({
        companyName: res.submission.companyName,
        payload: res.manualReminderDraft,
      });
      await loadSubmissions();
      onChanged?.();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la validation du document.',
      });
    } finally {
      setSavingReview(false);
    }
  };

  const copyText = (text: string, kind: 'email' | 'whatsapp') => {
    void navigator.clipboard?.writeText(text);
    setCopiedKind(kind);
    setTimeout(() => setCopiedKind(null), 1800);
  };

  const topCategories = categories.filter((c) => c.parentId === null && c.isActive);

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

      <div>
        <h3 className="text-sm font-semibold text-slate-900">
          Réceptions et validation des transmissions clients
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Contrôlez les pièces déposées par les clients, reclassez-les si
          besoin et publiez votre décision (Validé, À corriger, Refusé)
        </p>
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
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Rechercher pièce, période ou client..."
            aria-label="Rechercher des transmissions"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
          />
        </div>

        <select
          value={companyFilter}
          onChange={(e) => setCompanyFilter(e.target.value)}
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
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filtrer par statut"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Tous les statuts</option>
          {SUBMISSION_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filtrer par catégorie"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes les catégories</option>
          {topCategories.map((cat) => (
            <option key={cat.id} value={cat.name}>
              {cat.name}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des transmissions clients...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucune transmission client trouvée pour ces critères.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {items.map((sub) => (
                <div key={sub.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-words">
                        {sub.title}
                      </p>
                      <p className="text-slate-500 font-mono tabular-nums mt-0.5 break-all">
                        {sub.originalFilename} · {formatFileSize(sub.fileSize)}
                      </p>
                    </div>
                    <div className="shrink-0">
                      <StatusText status={sub.status} />
                    </div>
                  </div>
                  <div className="text-slate-700 space-y-0.5">
                    <p>
                      <span className="font-medium text-slate-900">
                        {sub.companyName}
                      </span>{' '}
                      <span className="font-mono tabular-nums text-slate-500">
                        · IF {sub.companyIf}
                      </span>
                    </p>
                    <p className="text-slate-500">
                      {sub.category}
                      {sub.periodLabel ? ` · ${sub.periodLabel}` : ''} ·{' '}
                      <span className="font-mono tabular-nums">
                        {formatDateTimeCasablanca(sub.createdAt)}
                      </span>
                    </p>
                  </div>
                  {sub.requestTitle && (
                    <p className="text-navy-900 font-medium">
                      Réponse à : {sub.requestTitle}
                    </p>
                  )}
                  {sub.adminComment && (
                    <p className="text-slate-600 break-words">
                      Retour client : {sub.adminComment}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setPreviewSub(sub)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Aperçu</span>
                    </button>
                    <a
                      href={`/api/admin/documents/${sub.documentId}/download`}
                      download={sub.originalFilename}
                      aria-label={`Télécharger ${sub.title}`}
                      className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                      title="Télécharger"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => openReviewModal(sub)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[38px] rounded bg-navy-900 text-white hover:bg-navy-800 font-medium"
                    >
                      <CheckCircle2
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                      <span>Vérifier / Décider</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Document transmis</th>
                    <th className="py-3 px-4">Entreprise</th>
                    <th className="py-3 px-4">Catégorie & Période</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4">Date d'envoi</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {items.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {sub.title}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                          {sub.originalFilename} · {formatFileSize(sub.fileSize)}
                        </p>
                        {sub.requestTitle && (
                          <p className="text-navy-900 mt-0.5 font-medium">
                            Réponse à : {sub.requestTitle}
                          </p>
                        )}
                        {sub.adminComment && (
                          <p className="text-slate-600 mt-0.5 line-clamp-1">
                            Retour client : {sub.adminComment}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-800">
                          {sub.companyName}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums">
                          IF {sub.companyIf}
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
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTimeCasablanca(sub.createdAt)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewSub(sub)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Aperçu</span>
                          </button>
                          <a
                            href={`/api/admin/documents/${sub.documentId}/download`}
                            download={sub.originalFilename}
                            className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            title="Télécharger"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => openReviewModal(sub)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800 font-medium"
                          >
                            <CheckCircle2
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            <span>Vérifier / Décider</span>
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

      {/* Review Modal */}
      {reviewingSub && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveReview}
            className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Validation & contrôle — {reviewingSub.title}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {reviewingSub.companyName} · {reviewingSub.originalFilename}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewingSub(null)}
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {reviewingSub.clientDescription && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700">
                <span className="font-medium text-slate-900">
                  Message du client :{' '}
                </span>
                {reviewingSub.clientDescription}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Décision / Nouveau statut *
                </label>
                <select
                  value={reviewStatus}
                  onChange={(e) =>
                    setReviewStatus(
                      e.target.value as Exclude<
                        DocumentLifecycleStatus,
                        'Envoyé'
                      >
                    )
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {REVIEW_DECISIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Reclasser la catégorie
                </label>
                <select
                  value={reviewCategory}
                  onChange={(e) => setReviewCategory(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {topCategories.map((cat) => (
                    <option key={cat.id} value={cat.name}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Classer dans un dossier numérique de l'entreprise (optionnel)
                </label>
                <select
                  value={reviewFolderId}
                  onChange={(e) => setReviewFolderId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Conserver le classement actuel</option>
                  {companyFolders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.folderType === 'COMPANY_ROOT'
                        ? `Racine (${f.name})`
                        : f.year && f.categoryName
                        ? `${f.year} / ${f.name}`
                        : f.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Commentaire visible par le client
                </label>
                <textarea
                  rows={2}
                  value={reviewAdminComment}
                  onChange={(e) => setReviewAdminComment(e.target.value)}
                  placeholder="Ex. Pièce validée et comptabilisée, ou motif de refus / correction attendue..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-amber-800 mb-1">
                  Note interne cabinet (strictement confidentielle)
                </label>
                <textarea
                  rows={2}
                  value={reviewInternalNotes}
                  onChange={(e) => setReviewInternalNotes(e.target.value)}
                  placeholder="Observations internes comptables jamais exposées au client..."
                  className="w-full px-3 py-2 border border-amber-200 bg-amber-50/40 rounded-md"
                />
              </div>
            </div>

            {reviewingSub.history.length > 0 && (
              <div className="border-t border-slate-200 pt-4 space-y-2">
                <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-slate-500" />
                  <span>Historique de la transmission</span>
                </h4>
                <div className="space-y-1.5 max-h-36 overflow-y-auto text-xs">
                  {reviewingSub.history.map((h) => (
                    <div
                      key={h.id}
                      className="flex flex-wrap items-start justify-between gap-2 py-1.5 px-3 bg-slate-50 rounded border border-slate-100"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-slate-800">
                          {h.previousStatus
                            ? `${h.previousStatus} → ${h.newStatus}`
                            : h.newStatus}
                        </span>
                        {h.comment && (
                          <p className="text-slate-600 mt-0.5 break-words">{h.comment}</p>
                        )}
                      </div>
                      <span className="font-mono tabular-nums text-slate-400 shrink-0">
                        {formatDateTimeCasablanca(h.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReviewingSub(null)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={savingReview}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                {savingReview ? 'Validation...' : 'Enregistrer la décision'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Prepared notification draft */}
      {draftModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 text-xs max-h-[92dvh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Notification client enregistrée — {draftModal.companyName}
              </h3>
              <button
                type="button"
                onClick={() => setDraftModal(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3">
              Le statut et la notification interne ont été publiés dans
              l'espace client. Aucun envoi Email/WhatsApp externe automatique
              n'est configuré : vous pouvez copier le texte ci-dessous.
            </p>
            <div>
              <div className="flex justify-between gap-2 mb-1">
                <span className="font-medium text-slate-700">Message Email</span>
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      `${draftModal.payload.emailSubject}\n\n${draftModal.payload.emailBody}`,
                      'email'
                    )
                  }
                  className="inline-flex items-center gap-1 text-navy-900 font-medium hover:underline shrink-0"
                >
                  {copiedKind === 'email' ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedKind === 'email' ? 'Copié' : 'Copier'}</span>
                </button>
              </div>
              <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md whitespace-pre-wrap break-words overflow-x-auto font-sans text-slate-700">
                {draftModal.payload.emailBody}
              </pre>
            </div>
            <div>
              <div className="flex justify-between gap-2 mb-1">
                <span className="font-medium text-slate-700">
                  Message WhatsApp
                </span>
                <button
                  type="button"
                  onClick={() =>
                    copyText(draftModal.payload.whatsappText, 'whatsapp')
                  }
                  className="inline-flex items-center gap-1 text-navy-900 font-medium hover:underline shrink-0"
                >
                  {copiedKind === 'whatsapp' ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedKind === 'whatsapp' ? 'Copié' : 'Copier'}</span>
                </button>
              </div>
              <p className="p-3 bg-slate-50 border border-slate-200 rounded-md text-slate-700 break-words">
                {draftModal.payload.whatsappText}
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setDraftModal(null)}
                className="w-full sm:w-auto px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 font-medium text-white bg-navy-900 rounded-md"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      <DocumentPreviewModal
        open={Boolean(previewSub)}
        title={previewSub?.title || ''}
        filename={previewSub?.originalFilename || ''}
        mimeType={previewSub?.mimeType || ''}
        downloadUrl={
          previewSub
            ? `/api/admin/documents/${previewSub.documentId}/download`
            : ''
        }
        onClose={() => setPreviewSub(null)}
      />
    </div>
  );
}
