import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Play, Pencil, Trash2, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { ConfirmDialog } from '../ConfirmDialog';
import { formatDateCasablanca } from '../../utils/format';
import {
  FREQUENCY_LABELS,
  PRIMARY_TAX_CATEGORIES,
  type CompanyOption,
  type TaxCalendarTemplate,
} from './types';

export function TaxTemplatesTab({
  companies,
  onNotify,
  onGenerated,
}: {
  companies: CompanyOption[];
  onNotify: (type: 'success' | 'error', message: string) => void;
  onGenerated?: () => void;
}) {
  const [templates, setTemplates] = useState<TaxCalendarTemplate[]>([]);
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('TVA');
  const [frequency, setFrequency] =
    useState<TaxCalendarTemplate['frequency']>('MONTHLY');
  const [customDays, setCustomDays] = useState('30');
  const [dueDay, setDueDay] = useState('20');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [scopeType, setScopeType] =
    useState<TaxCalendarTemplate['scopeType']>('GLOBAL');
  const [companyId, setCompanyId] = useState('');
  const [targetIds, setTargetIds] = useState<number[]>([]);
  const [responsible, setResponsible] = useState('');
  const [defaultStatus, setDefaultStatus] = useState<'À venir' | 'À traiter'>(
    'À venir'
  );
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const [generatingId, setGeneratingId] = useState<number | null>(null);
  const [deletingTpl, setDeletingTpl] = useState<TaxCalendarTemplate | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: TaxCalendarTemplate[] }>(
        '/api/admin/deadlines/templates'
      );
      setTemplates(res.items);
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les modèles récurrents.'
      );
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const openCreate = () => {
    setEditingId(null);
    setTitle('');
    setCategory('TVA');
    setFrequency('MONTHLY');
    setCustomDays('30');
    setDueDay('20');
    setStartDate(new Date().toISOString().slice(0, 10));
    setEndDate('');
    setScopeType('GLOBAL');
    setCompanyId(companies[0] ? String(companies[0].id) : '');
    setTargetIds([]);
    setResponsible('');
    setDefaultStatus('À venir');
    setDescription('');
    setIsActive(true);
    setFormOpen(true);
  };

  const openEdit = (tpl: TaxCalendarTemplate) => {
    setEditingId(tpl.id);
    setTitle(tpl.title);
    setCategory(tpl.taxCategory);
    setFrequency(tpl.frequency);
    setCustomDays(
      tpl.customIntervalDays ? String(tpl.customIntervalDays) : '30'
    );
    setDueDay(String(tpl.dueDay));
    setStartDate(tpl.startDate);
    setEndDate(tpl.endDate || '');
    setScopeType(tpl.scopeType);
    setCompanyId(tpl.companyId ? String(tpl.companyId) : '');
    setTargetIds(tpl.targetCompanyIds || []);
    setResponsible(tpl.responsiblePerson || '');
    setDefaultStatus(tpl.defaultStatus);
    setDescription(tpl.description || '');
    setIsActive(tpl.isActive);
    setFormOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        taxCategory: category,
        description: description.trim() || null,
        frequency,
        customIntervalDays:
          frequency === 'CUSTOM' ? Number(customDays || 30) : null,
        dueDay: Number(dueDay || 20),
        startDate,
        endDate: endDate || null,
        scopeType,
        companyId:
          scopeType === 'SINGLE_COMPANY' && companyId
            ? Number(companyId)
            : null,
        targetCompanyIds: scopeType === 'MULTI_COMPANY' ? targetIds : undefined,
        responsiblePerson: responsible.trim() || null,
        defaultStatus,
        isActive,
      };

      if (editingId) {
        await apiRequest(`/api/admin/deadlines/templates/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Modèle récurrent mis à jour.');
      } else {
        await apiRequest('/api/admin/deadlines/templates', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Modèle récurrent créé.');
      }
      setFormOpen(false);
      void loadTemplates();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la sauvegarde du modèle.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleGenerate = async (tpl: TaxCalendarTemplate) => {
    setGeneratingId(tpl.id);
    try {
      const res = await apiRequest<{
        createdCount: number;
        skippedCount: number;
      }>(`/api/admin/deadlines/templates/${tpl.id}/generate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify(
        'success',
        `Modèle « ${tpl.title} » : ${res.createdCount} échéance(s) générée(s), ${res.skippedCount} déjà existante(s) ignorée(s).`
      );
      void loadTemplates();
      onGenerated?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de générer les échéances.'
      );
    } finally {
      setGeneratingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deletingTpl) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/admin/deadlines/templates/${deletingTpl.id}`, {
        method: 'DELETE',
      });
      setDeletingTpl(null);
      onNotify('success', 'Modèle récurrent supprimé.');
      void loadTemplates();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de supprimer le modèle.'
      );
      setDeletingTpl(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Modèles d'obligations fiscales récurrentes
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Paramétrez librement vos modèles mensuels, trimestriels ou annuels
            et générez les échéances sans doublon.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Nouveau modèle</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && templates.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des modèles...
          </div>
        ) : templates.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">
              Aucun modèle récurrent configuré
            </p>
            <p className="text-xs text-slate-500">
              Créez vos propres modèles selon le régime fiscal de chaque client
              ou pour l'ensemble du cabinet.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile cards (< md) */}
            <div className="md:hidden divide-y divide-slate-200">
              {templates.map((tpl) => (
                <div key={tpl.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-words">
                        {tpl.title}
                      </p>
                      <p className="text-slate-500 mt-0.5">
                        {tpl.taxCategory} · {tpl.isActive ? 'Actif' : 'Inactif'}
                        {tpl.responsiblePerson
                          ? ` · ${tpl.responsiblePerson}`
                          : ''}
                      </p>
                    </div>
                    <span className="font-mono tabular-nums font-semibold text-navy-900 shrink-0">
                      {tpl.generatedCount} gén.
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                    <span>
                      {FREQUENCY_LABELS[tpl.frequency]} · jour {tpl.dueDay}
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatDateCasablanca(tpl.startDate)}
                      {tpl.endDate
                        ? ` → ${formatDateCasablanca(tpl.endDate)}`
                        : ' (+12 mois)'}
                    </span>
                    <span>
                      {tpl.scopeType === 'GLOBAL'
                        ? 'Globale'
                        : tpl.scopeType === 'SINGLE_COMPANY'
                        ? tpl.companyName || 'Entreprise'
                        : `${tpl.targetCompanyIds.length} entreprises`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleGenerate(tpl)}
                      disabled={generatingId === tpl.id}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {generatingId === tpl.id ? 'Génération...' : 'Générer'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(tpl)}
                      aria-label="Modifier modèle"
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Modifier</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingTpl(tpl)}
                      aria-label="Supprimer modèle"
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded border border-red-200 text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Supprimer</span>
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
                    <th className="py-3 px-5">Modèle</th>
                    <th className="py-3 px-4">Catégorie</th>
                    <th className="py-3 px-4">Fréquence & Jour</th>
                    <th className="py-3 px-4">Période</th>
                    <th className="py-3 px-4">Portée</th>
                    <th className="py-3 px-4 text-right">Générées</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {templates.map((tpl) => (
                    <tr key={tpl.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {tpl.title}
                        </p>
                        <p className="text-slate-500 mt-0.5">
                          {tpl.isActive ? 'Actif' : 'Inactif'}
                          {tpl.responsiblePerson
                            ? ` · ${tpl.responsiblePerson}`
                            : ''}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                        {tpl.taxCategory}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                        {FREQUENCY_LABELS[tpl.frequency]} · jour{' '}
                        <span className="font-mono tabular-nums">
                          {tpl.dueDay}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateCasablanca(tpl.startDate)}
                        {tpl.endDate
                          ? ` → ${formatDateCasablanca(tpl.endDate)}`
                          : ' (+12 mois)'}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700">
                        {tpl.scopeType === 'GLOBAL'
                          ? 'Globale'
                          : tpl.scopeType === 'SINGLE_COMPANY'
                          ? tpl.companyName || 'Entreprise'
                          : `${tpl.targetCompanyIds.length} entreprises`}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-navy-900">
                        {tpl.generatedCount}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleGenerate(tpl)}
                            disabled={generatingId === tpl.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                          >
                            <Play className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {generatingId === tpl.id
                                ? 'Génération...'
                                : 'Générer'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(tpl)}
                            aria-label="Modifier modèle"
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingTpl(tpl)}
                            aria-label="Supprimer modèle"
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
          </>
        )}
      </div>

      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tpl-modal-title"
        >
          <form
            onSubmit={handleSave}
            className="w-full max-w-xl max-h-[92dvh] overflow-y-auto bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3
                id="tpl-modal-title"
                className="text-sm font-semibold text-slate-900"
              >
                {editingId
                  ? 'Modifier le modèle récurrent'
                  : 'Créer un modèle fiscal récurrent'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                aria-label="Fermer"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Intitulé du modèle *
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ex. Déclaration TVA mensuelle"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Catégorie fiscale *
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {PRIMARY_TAX_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Fréquence *
                </label>
                <select
                  value={frequency}
                  onChange={(e) =>
                    setFrequency(
                      e.target.value as TaxCalendarTemplate['frequency']
                    )
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="MONTHLY">Mensuelle</option>
                  <option value="QUARTERLY">Trimestrielle</option>
                  <option value="ANNUAL">Annuelle</option>
                  <option value="CUSTOM">Personnalisée (en jours)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Jour limite du mois (1–31) *
                </label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>

              {frequency === 'CUSTOM' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Intervalle (jours) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={366}
                    required
                    value={customDays}
                    onChange={(e) => setCustomDays(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Statut initial généré
                  </label>
                  <select
                    value={defaultStatus}
                    onChange={(e) =>
                      setDefaultStatus(
                        e.target.value as 'À venir' | 'À traiter'
                      )
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="À venir">À venir</option>
                    <option value="À traiter">À traiter</option>
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Date de début *
                </label>
                <input
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Date de fin (optionnel)
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Portée *
                </label>
                <select
                  value={scopeType}
                  onChange={(e) =>
                    setScopeType(
                      e.target.value as TaxCalendarTemplate['scopeType']
                    )
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="GLOBAL">Globale (toutes entreprises)</option>
                  <option value="SINGLE_COMPANY">Entreprise unique</option>
                  <option value="MULTI_COMPANY">Plusieurs entreprises</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Responsable dossier
                </label>
                <input
                  type="text"
                  value={responsible}
                  onChange={(e) => setResponsible(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              {scopeType === 'SINGLE_COMPANY' && (
                <div className="sm:col-span-2">
                  <select
                    required
                    value={companyId}
                    onChange={(e) => setCompanyId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Sélectionner une entreprise...</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.companyName} (IF {c.ifNumber})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {scopeType === 'MULTI_COMPANY' && (
                <div className="sm:col-span-2 border border-slate-200 rounded-md p-3 max-h-32 overflow-y-auto space-y-1.5">
                  {companies.map((c) => (
                    <label
                      key={c.id}
                      className="flex items-center gap-2 text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={targetIds.includes(c.id)}
                        onChange={() =>
                          setTargetIds((prev) =>
                            prev.includes(c.id)
                              ? prev.filter((x) => x !== c.id)
                              : [...prev, c.id]
                          )
                        }
                      />
                      <span>
                        {c.companyName} (IF {c.ifNumber})
                      </span>
                    </label>
                  ))}
                </div>
              )}

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>Modèle actif</span>
                </label>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-slate-700 border border-slate-200 rounded-md"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white bg-navy-900 rounded-md hover:bg-navy-800 disabled:opacity-60"
              >
                {saving ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deletingTpl)}
        title="Supprimer ce modèle récurrent ?"
        description={`Le modèle « ${deletingTpl?.title} » sera supprimé. Les échéances déjà générées seront conservées.`}
        confirmLabel="Supprimer"
        tone="danger"
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeletingTpl(null)}
      />
    </div>
  );
}
