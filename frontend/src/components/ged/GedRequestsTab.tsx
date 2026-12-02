import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Plus,
  Search,
  Copy,
  Check,
  X,
  Pencil,
  Ban,
  Mail,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { StatusText } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import type {
  CompanyOption,
  DocumentRequestDto,
  GedCategoryDto,
  ManualReminderPayloadDto,
} from '../../types/ged';
import { formatDateCasablanca } from '../../utils/format';

interface GedRequestsTabProps {
  companies: CompanyOption[];
  categories: GedCategoryDto[];
  initialStatusFilter?: string;
  onChanged?: () => void;
}

const REQUEST_STATUSES = [
  'En attente',
  'Document transmis',
  'En vérification',
  'Accepté',
  'Refusé',
  'En retard',
  'Annulé',
];

export function GedRequestsTab({
  companies,
  categories,
  initialStatusFilter = 'ALL',
  onChanged,
}: GedRequestsTabProps) {
  const [items, setItems] = useState<DocumentRequestDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [companyFilter, setCompanyFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Create / Edit modal
  const [showForm, setShowForm] = useState(false);
  const [editingReq, setEditingReq] = useState<DocumentRequestDto | null>(null);
  const [formCompanyId, setFormCompanyId] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formCategory, setFormCategory] = useState('Documents comptables');
  const [formPeriodLabel, setFormPeriodLabel] = useState('');
  const [formDueDate, setFormDueDate] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formAdminComment, setFormAdminComment] = useState('');
  const [formInternalNotes, setFormInternalNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Cancel confirmation & Manual Reminder Draft modal
  const [cancellingReq, setCancellingReq] =
    useState<DocumentRequestDto | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reminderModal, setReminderModal] = useState<{
    title: string;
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

  useEffect(() => {
    if (companies.length > 0 && !formCompanyId) {
      setFormCompanyId(String(companies[0].id));
    }
  }, [companies, formCompanyId]);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      const res = await apiRequest<{ items: DocumentRequestDto[] }>(
        `/api/admin/document-requests?${qs.toString()}`
      );
      setItems(res.items);
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger les demandes de documents.',
      });
    } finally {
      setLoading(false);
    }
  }, [companyFilter, statusFilter, searchQuery]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const openCreateModal = () => {
    setEditingReq(null);
    setFormCompanyId(companies[0] ? String(companies[0].id) : '');
    setFormTitle('');
    setFormCategory(categories[0]?.name || 'Documents comptables');
    setFormPeriodLabel('');
    setFormDueDate('');
    setFormDescription('');
    setFormAdminComment('');
    setFormInternalNotes('');
    setShowForm(true);
  };

  const openEditModal = (req: DocumentRequestDto) => {
    setEditingReq(req);
    setFormCompanyId(String(req.companyId));
    setFormTitle(req.title);
    setFormCategory(req.category);
    setFormPeriodLabel(req.periodLabel || '');
    setFormDueDate(req.dueDate || '');
    setFormDescription(req.description || '');
    setFormAdminComment(req.adminComment || '');
    setFormInternalNotes(req.internalNotes || '');
    setShowForm(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingReq) {
        await apiRequest(`/api/admin/document-requests/${editingReq.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: formTitle.trim(),
            category: formCategory,
            periodLabel: formPeriodLabel.trim() || null,
            dueDate: formDueDate || null,
            description: formDescription.trim() || null,
            adminComment: formAdminComment.trim() || null,
            internalNotes: formInternalNotes.trim() || null,
          }),
        });
        setShowForm(false);
        setNotice({
          type: 'success',
          message: 'Demande de document mise à jour.',
        });
      } else {
        const res = await apiRequest<{
          request: DocumentRequestDto;
          manualReminderDraft: ManualReminderPayloadDto;
        }>('/api/admin/document-requests', {
          method: 'POST',
          body: JSON.stringify({
            companyId: Number(formCompanyId),
            title: formTitle.trim(),
            category: formCategory,
            periodLabel: formPeriodLabel.trim() || null,
            dueDate: formDueDate || null,
            description: formDescription.trim() || null,
            adminComment: formAdminComment.trim() || null,
            internalNotes: formInternalNotes.trim() || null,
          }),
        });
        setShowForm(false);
        setNotice({
          type: 'success',
          message: `Demande « ${res.request.title} » créée et notifiée dans l'espace client.`,
        });
        setReminderModal({
          title: `Relance préparée — ${res.request.companyName}`,
          payload: res.manualReminderDraft,
        });
      }
      await loadRequests();
      onChanged?.();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Erreur lors de l'enregistrement de la demande.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancellingReq) return;
    setCancelling(true);
    try {
      await apiRequest(`/api/admin/document-requests/${cancellingReq.id}/cancel`, {
        method: 'POST',
      });
      setCancellingReq(null);
      setNotice({
        type: 'success',
        message: 'Demande de document annulée.',
      });
      await loadRequests();
      onChanged?.();
    } catch (err) {
      setNotice({
        type: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : "Impossible d'annuler cette demande.",
      });
    } finally {
      setCancelling(false);
    }
  };

  const openManualDraftFromRequest = (req: DocumentRequestDto) => {
    const periodPart = req.periodLabel ? ` (${req.periodLabel})` : '';
    const duePart = req.dueDate ? ` avant le ${req.dueDate}` : '';
    setReminderModal({
      title: `Relance préparée — ${req.companyName}`,
      payload: {
        emailSubject: `SMART COMPTA — Demande de pièce : ${req.title}${periodPart}`,
        emailBody: [
          `Bonjour ${req.companyName},`,
          '',
          `Merci de nous transmettre sur votre espace SMART COMPTA la pièce suivante :`,
          `- Intitulé : ${req.title}`,
          `- Catégorie : ${req.category}${periodPart}`,
          req.dueDate ? `- Date limite : ${req.dueDate}` : null,
          req.adminComment ? `- Consigne : ${req.adminComment}` : null,
          '',
          `Cordialement,`,
          `Cabinet SMART COMPTA`,
        ]
          .filter(Boolean)
          .join('\n'),
        whatsappText: `Bonjour ${req.companyName}, rappel SMART COMPTA : merci de déposer "${req.title}" (${req.category}${periodPart})${duePart}.`,
        externalDeliveryConfigured: false,
      },
    });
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

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Demandes de documents manquants
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Suivez les pièces réclamées aux entreprises clientes avec échéance
            et relances automatisées dans l'espace client
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap w-full sm:w-auto"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Demander un document</span>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="relative">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Rechercher demande ou entreprise..."
            aria-label="Rechercher une demande"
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
          {REQUEST_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des demandes de documents...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucune demande de document pour les critères sélectionnés.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {items.map((req) => (
                <div key={req.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-words">
                        {req.title}
                      </p>
                      <p className="text-slate-600 mt-0.5">
                        {req.companyName}{' '}
                        <span className="font-mono tabular-nums text-slate-500">
                          · IF {req.companyIf}
                        </span>
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <StatusText status={req.status} />
                      {req.submissionCount > 0 && (
                        <p className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                          {req.submissionCount} dépôt(s)
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      {req.category}
                      {req.periodLabel ? ` · ${req.periodLabel}` : ''}
                    </span>
                    <span className="font-mono tabular-nums">
                      Limite : {formatDateCasablanca(req.dueDate)}
                    </span>
                  </div>
                  {req.adminComment && (
                    <p className="text-slate-600 break-words">
                      Consigne : {req.adminComment}
                    </p>
                  )}
                  {req.internalNotes && (
                    <p className="text-amber-700 break-words">
                      Note interne : {req.internalNotes}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openManualDraftFromRequest(req)}
                      title="Préparer une relance Email / WhatsApp"
                      className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Relance</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(req)}
                      aria-label="Modifier la demande"
                      className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Modifier</span>
                    </button>
                    {req.status !== 'Annulé' && req.status !== 'Accepté' && (
                      <button
                        type="button"
                        onClick={() => setCancellingReq(req)}
                        aria-label="Annuler la demande"
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded border border-red-200 text-red-700 hover:bg-red-50"
                      >
                        <Ban className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Pièce demandée</th>
                    <th className="py-3 px-4">Entreprise</th>
                    <th className="py-3 px-4">Catégorie & Période</th>
                    <th className="py-3 px-4">Date limite</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {items.map((req) => (
                    <tr key={req.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">{req.title}</p>
                        {req.adminComment && (
                          <p className="text-slate-600 mt-0.5 line-clamp-1">
                            Consigne : {req.adminComment}
                          </p>
                        )}
                        {req.internalNotes && (
                          <p className="text-amber-700 mt-0.5 line-clamp-1">
                            Note interne : {req.internalNotes}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-800">
                          {req.companyName}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums">
                          IF {req.companyIf}
                        </p>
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
                        {req.submissionCount > 0 && (
                          <p className="text-slate-400 font-mono tabular-nums mt-0.5">
                            {req.submissionCount} dépôt(s)
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openManualDraftFromRequest(req)}
                            title="Préparer une relance Email / WhatsApp"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Relance</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(req)}
                            aria-label="Modifier la demande"
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          {req.status !== 'Annulé' && req.status !== 'Accepté' && (
                            <button
                              type="button"
                              onClick={() => setCancellingReq(req)}
                              aria-label="Annuler la demande"
                              className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                            >
                              <Ban className="h-3.5 w-3.5" />
                            </button>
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
      </div>

      {/* Create/Edit Request Modal */}
      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSave}
            className="w-full max-w-xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingReq
                  ? 'Modifier la demande de document'
                  : 'Nouvelle demande de document manquant'}
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Entreprise *
                </label>
                <select
                  required
                  disabled={Boolean(editingReq)}
                  value={formCompanyId}
                  onChange={(e) => setFormCompanyId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.companyName} (IF {c.ifNumber})
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Intitulé de la pièce demandée *
                </label>
                <input
                  type="text"
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Ex. Relevé bancaire Attijariwafa — Octobre 2026"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Catégorie *
                </label>
                <select
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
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
                  Période concernée
                </label>
                <input
                  type="text"
                  value={formPeriodLabel}
                  onChange={(e) => setFormPeriodLabel(e.target.value)}
                  placeholder="Ex. Octobre 2026 ou T4 2026"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Date limite souhaitée
                </label>
                <input
                  type="date"
                  value={formDueDate}
                  onChange={(e) => setFormDueDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Description complémentaire
                </label>
                <input
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Détail optionnel..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">
                  Consigne visible par le client
                </label>
                <textarea
                  rows={2}
                  value={formAdminComment}
                  onChange={(e) => setFormAdminComment(e.target.value)}
                  placeholder="Ex. Merci de joindre le relevé complet au format PDF."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-amber-800 mb-1">
                  Note interne cabinet (strictement confidentielle)
                </label>
                <textarea
                  rows={2}
                  value={formInternalNotes}
                  onChange={(e) => setFormInternalNotes(e.target.value)}
                  placeholder="Jamais visible côté client..."
                  className="w-full px-3 py-2 border border-amber-200 bg-amber-50/40 rounded-md"
                />
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                {saving
                  ? 'Enregistrement...'
                  : editingReq
                  ? 'Mettre à jour'
                  : 'Créer la demande'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Prepared Manual Reminder Modal */}
      {reminderModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                {reminderModal.title}
              </h3>
              <button
                type="button"
                onClick={() => setReminderModal(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3">
              La notification a été enregistrée dans l'espace client. Aucun
              connecteur SMTP ou WhatsApp externe n'est configuré : copiez
              ci-dessous le message préparé pour un envoi manuel.
            </p>

            <div className="space-y-3 text-xs">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <span className="font-medium text-slate-700 break-words">
                    Modèle Email ({reminderModal.payload.emailSubject})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyText(
                        `${reminderModal.payload.emailSubject}\n\n${reminderModal.payload.emailBody}`,
                        'email'
                      )
                    }
                    className="inline-flex items-center gap-1 text-navy-900 hover:underline font-medium shrink-0"
                  >
                    {copiedKind === 'email' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKind === 'email' ? 'Copié' : 'Copier email'}
                    </span>
                  </button>
                </div>
                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md whitespace-pre-wrap break-words overflow-x-auto font-sans text-slate-700">
                  {reminderModal.payload.emailBody}
                </pre>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <span className="font-medium text-slate-700">
                    Message WhatsApp préparé
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyText(reminderModal.payload.whatsappText, 'whatsapp')
                    }
                    className="inline-flex items-center gap-1 text-navy-900 hover:underline font-medium shrink-0"
                  >
                    {copiedKind === 'whatsapp' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKind === 'whatsapp' ? 'Copié' : 'Copier WhatsApp'}
                    </span>
                  </button>
                </div>
                <p className="p-3 bg-slate-50 border border-slate-200 rounded-md text-slate-700 break-words">
                  {reminderModal.payload.whatsappText}
                </p>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setReminderModal(null)}
                className="w-full sm:w-auto px-4 py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(cancellingReq)}
        title="Annuler cette demande de document ?"
        description={`La demande « ${cancellingReq?.title} » sera marquée comme annulée et ne générera plus d'alerte de retard.`}
        confirmLabel="Annuler la demande"
        tone="amber"
        loading={cancelling}
        onConfirm={handleConfirmCancel}
        onCancel={() => setCancellingReq(null)}
      />
    </div>
  );
}
