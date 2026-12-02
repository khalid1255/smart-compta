import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Edit3, Trash2, Paperclip, Eye, Download, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import { StatusText } from '../StatusBadge';
import type { ExpenseCategoryDto, ExpenseDto } from '../../types/finance';
import {
  formatDateCasablanca,
  formatMad,
  getCasablancaTodayIso,
} from '../../utils/format';

export function ExpensesTab() {
  const [expenses, setExpenses] = useState<ExpenseDto[]>([]);
  const [categories, setCategories] = useState<ExpenseCategoryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [catFilter, setCatFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<ExpenseDto | null>(null);
  const [categoryId, setCategoryId] = useState('');
  const [customCategoryName, setCustomCategoryName] = useState('');
  const [description, setDescription] = useState('');
  const [supplier, setSupplier] = useState('');
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState(() => getCasablancaTodayIso());
  const [paymentStatus, setPaymentStatus] = useState<'PAYÉE' | 'NON PAYÉE'>(
    'PAYÉE'
  );
  const [paymentDate, setPaymentDate] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Virement bancaire');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [removeAttachment, setRemoveAttachment] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ExpenseDto | null>(null);
  const [previewAttachment, setPreviewAttachment] =
    useState<ExpenseDto | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (catFilter !== 'ALL') qs.set('categoryId', catFilter);
      if (statusFilter !== 'ALL') qs.set('paymentStatus', statusFilter);
      if (search.trim()) qs.set('search', search.trim());

      const [expRes, catRes] = await Promise.all([
        apiRequest<{ items: ExpenseDto[] }>(
          `/api/admin/finance/expenses?${qs.toString()}`
        ),
        apiRequest<{ categories: ExpenseCategoryDto[] }>(
          '/api/admin/finance/expense-categories'
        ),
      ]);
      setExpenses(expRes.items);
      setCategories(catRes.categories);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les dépenses du cabinet.'
      );
    } finally {
      setLoading(false);
    }
  }, [catFilter, statusFilter, search]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreate = () => {
    setEditingExpense(null);
    setCategoryId(categories[0] ? String(categories[0].id) : 'CUSTOM');
    setCustomCategoryName('');
    setDescription('');
    setSupplier('');
    setReference('');
    setAmount('');
    setExpenseDate(getCasablancaTodayIso());
    setPaymentStatus('PAYÉE');
    setPaymentDate(getCasablancaTodayIso());
    setPaymentMethod('Virement bancaire');
    setNotes('');
    setFile(null);
    setRemoveAttachment(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (exp: ExpenseDto) => {
    setEditingExpense(exp);
    setCategoryId(String(exp.categoryId));
    setCustomCategoryName('');
    setDescription(exp.description);
    setSupplier(exp.supplier || '');
    setReference(exp.reference || '');
    setAmount(String(exp.amount));
    setExpenseDate(exp.expenseDate);
    setPaymentStatus(exp.paymentStatus);
    setPaymentDate(exp.paymentDate || '');
    setPaymentMethod(exp.paymentMethod || 'Virement bancaire');
    setNotes(exp.notes || '');
    setFile(null);
    setRemoveAttachment(false);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const fd = new FormData();
      if (categoryId === 'CUSTOM') {
        fd.append('categoryName', customCategoryName);
      } else {
        fd.append('categoryId', categoryId);
      }
      fd.append('description', description);
      if (supplier) fd.append('supplier', supplier);
      if (reference) fd.append('reference', reference);
      fd.append('amount', amount);
      fd.append('expenseDate', expenseDate);
      fd.append('paymentStatus', paymentStatus);
      if (paymentStatus === 'PAYÉE') {
        if (paymentDate) fd.append('paymentDate', paymentDate);
        fd.append('paymentMethod', paymentMethod);
      }
      if (notes) fd.append('notes', notes);
      if (removeAttachment) fd.append('removeAttachment', 'true');
      if (file) fd.append('file', file);

      if (editingExpense) {
        await apiRequest(`/api/admin/finance/expenses/${editingExpense.id}`, {
          method: 'PUT',
          body: fd,
        });
      } else {
        await apiRequest('/api/admin/finance/expenses', {
          method: 'POST',
          body: fd,
        });
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Erreur lors de la sauvegarde.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/api/admin/finance/expenses/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de supprimer cette dépense.'
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Dépenses et charges du cabinet
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Les dépenses au statut « PAYÉE » génèrent automatiquement une sortie de trésorerie
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-0 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 w-full sm:w-auto"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Nouvelle dépense</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <select
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value)}
          aria-label="Filtrer par catégorie"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes catégories</option>
          {categories.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filtrer par statut de paiement"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Tous statuts</option>
          <option value="PAYÉE">Payée</option>
          <option value="NON PAYÉE">Non payée</option>
        </select>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher fournisseur, libellé ou référence..."
          className="px-3 py-2 text-xs border border-slate-200 rounded-md"
        />
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && expenses.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des dépenses...
          </div>
        ) : expenses.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucune dépense enregistrée selon ces critères.
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {expenses.map((exp) => (
                <div key={exp.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{exp.description}</p>
                      <p className="text-slate-600 mt-0.5">{exp.categoryName}</p>
                      <p className="font-mono text-slate-500 mt-0.5">
                        {formatDateCasablanca(exp.expenseDate)}
                        {exp.paymentMethod ? ` · ${exp.paymentMethod}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums font-semibold text-slate-900">
                        {formatMad(exp.amount)}
                      </p>
                      <div className="mt-0.5">
                        <StatusText status={exp.paymentStatus} />
                      </div>
                    </div>
                  </div>
                  {(exp.supplier || exp.reference) && (
                    <p className="text-slate-600">
                      {exp.supplier || '—'}
                      {exp.reference ? ` · Réf. ${exp.reference}` : ''}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div>
                      {exp.hasAttachment ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPreviewAttachment(exp)}
                            className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1.5 rounded border border-slate-200 text-navy-900 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Aperçu</span>
                          </button>
                          <a
                            href={`/api/admin/finance/expenses/${exp.id}/attachment`}
                            className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] rounded border border-slate-200 text-slate-600 hover:text-navy-900"
                            title="Télécharger justificatif"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                        </div>
                      ) : (
                        <span className="text-slate-400">Sans justificatif</span>
                      )}
                    </div>
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEdit(exp)}
                        className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        title="Modifier"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Modifier</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(exp)}
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] rounded border border-red-200 text-red-600 hover:bg-red-50"
                        title="Supprimer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Date & Description</th>
                    <th className="py-3 px-4">Catégorie</th>
                    <th className="py-3 px-4">Fournisseur / Réf.</th>
                    <th className="py-3 px-4 text-right">Montant</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4">Justificatif</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {expenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {exp.description}
                        </p>
                        <p className="font-mono text-slate-500 mt-0.5">
                          {formatDateCasablanca(exp.expenseDate)}
                          {exp.paymentMethod ? ` · ${exp.paymentMethod}` : ''}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                        {exp.categoryName}
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        <p>{exp.supplier || '—'}</p>
                        {exp.reference && (
                          <p className="font-mono text-slate-400">
                            {exp.reference}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatMad(exp.amount)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <StatusText status={exp.paymentStatus} />
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {exp.hasAttachment ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPreviewAttachment(exp)}
                              className="inline-flex items-center gap-1 text-navy-900 hover:underline"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>Aperçu</span>
                            </button>
                            <a
                              href={`/api/admin/finance/expenses/${exp.id}/attachment`}
                              className="text-slate-500 hover:text-navy-900"
                              title="Télécharger justificatif"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                          </div>
                        ) : (
                          <span className="text-slate-400">Aucun</span>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEdit(exp)}
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                            title="Modifier"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(exp)}
                            className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                            title="Supprimer"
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
          </>
        )}
      </div>

      {/* Create / Edit Expense Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl max-h-[92dvh] overflow-y-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-900">
                {editingExpense
                  ? 'Modifier la dépense'
                  : 'Enregistrer une dépense du cabinet'}
              </h4>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4 text-xs">
              {formError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Catégorie *
                  </label>
                  <select
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                    <option value="CUSTOM">+ Autre catégorie...</option>
                  </select>
                </div>

                {categoryId === 'CUSTOM' ? (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Nouvelle catégorie *
                    </label>
                    <input
                      type="text"
                      required
                      value={customCategoryName}
                      onChange={(e) => setCustomCategoryName(e.target.value)}
                      placeholder="Nom de la nouvelle catégorie"
                      className="w-full px-3 py-2 border border-slate-200 rounded-md"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Montant (MAD) *
                    </label>
                    <input
                      type="number"
                      required
                      min="0.01"
                      step="0.01"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                    />
                  </div>
                )}
              </div>

              {categoryId === 'CUSTOM' && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Montant (MAD) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Description *
                </label>
                <input
                  type="text"
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Ex : Loyer bureau cabinet mois de novembre"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Fournisseur
                  </label>
                  <input
                    type="text"
                    value={supplier}
                    onChange={(e) => setSupplier(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Référence facture/reçu
                  </label>
                  <input
                    type="text"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date de dépense *
                  </label>
                  <input
                    type="date"
                    required
                    value={expenseDate}
                    onChange={(e) => setExpenseDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Statut de paiement *
                  </label>
                  <select
                    value={paymentStatus}
                    onChange={(e) =>
                      setPaymentStatus(
                        e.target.value as 'PAYÉE' | 'NON PAYÉE'
                      )
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    <option value="PAYÉE">Payée (sortie trésorerie)</option>
                    <option value="NON PAYÉE">Non payée (à payer)</option>
                  </select>
                </div>

                {paymentStatus === 'PAYÉE' && (
                  <>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        Mode de règlement
                      </label>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                      >
                        <option value="Virement bancaire">
                          Virement bancaire
                        </option>
                        <option value="Espèces">Espèces</option>
                        <option value="Chèque">Chèque</option>
                        <option value="Versement">Versement</option>
                        <option value="Autre">Autre</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        Date de paiement
                      </label>
                      <input
                        type="date"
                        value={paymentDate}
                        onChange={(e) => setPaymentDate(e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-md"
                      />
                    </div>
                  </>
                )}
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Pièce justificative (PDF, JPG ou PNG)
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 border border-slate-200 rounded-md cursor-pointer hover:bg-slate-50 max-w-full">
                    <Paperclip className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate max-w-[240px]">
                      {file ? file.name : 'Choisir un fichier'}
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(e) => setFile(e.target.files?.[0] || null)}
                    />
                  </label>
                  {editingExpense?.hasAttachment && !file && (
                    <label className="flex items-center gap-1.5 text-red-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={removeAttachment}
                        onChange={(e) => setRemoveAttachment(e.target.checked)}
                      />
                      <span>
                        Supprimer le justificatif actuel (
                        {editingExpense.attachmentOriginalFilename})
                      </span>
                    </label>
                  )}
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Notes
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {saving ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirm Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-md max-h-[92dvh] overflow-y-auto p-4 sm:p-6 space-y-4 text-xs">
            <h4 className="text-sm font-semibold text-slate-900">
              Confirmer la suppression de la dépense
            </h4>
            <p className="text-slate-600">
              Supprimer « {deleteTarget.description} » (
              <strong className="font-mono">{formatMad(deleteTarget.amount)}</strong>) ?
              Si cette dépense était payée, son mouvement de trésorerie associé sera
              également retiré.
            </p>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-2 min-h-[40px] sm:min-h-0 rounded border border-slate-200 text-slate-700"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleDelete}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded bg-red-700 text-white hover:bg-red-800"
              >
                Supprimer
              </button>
            </div>
          </div>
        </div>
      )}

      <DocumentPreviewModal
        open={Boolean(previewAttachment)}
        title={previewAttachment ? `Justificatif : ${previewAttachment.description}` : ''}
        filename={previewAttachment?.attachmentOriginalFilename || ''}
        mimeType={previewAttachment?.attachmentMimeType || ''}
        downloadUrl={
          previewAttachment
            ? `/api/admin/finance/expenses/${previewAttachment.id}/attachment`
            : ''
        }
        onClose={() => setPreviewAttachment(null)}
      />
    </div>
  );
}
