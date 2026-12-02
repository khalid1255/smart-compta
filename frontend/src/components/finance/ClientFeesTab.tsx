import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Edit3, History, FileDown, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import type {
  ClientFeeDto,
  ClientFeeHistoryDto,
  FinancialCompanyOption,
} from '../../types/finance';
import {
  formatDateCasablanca,
  formatDateTimeCasablanca,
  formatFeeFrequency,
  formatMad,
  getCasablancaTodayIso,
} from '../../utils/format';

export function ClientFeesTab({
  companies,
}: {
  companies: FinancialCompanyOption[];
}) {
  const [fees, setFees] = useState<ClientFeeDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [companyFilter, setCompanyFilter] = useState('ALL');
  const [freqFilter, setFreqFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingFee, setEditingFee] = useState<ClientFeeDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [companyId, setCompanyId] = useState('');
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [billingFrequency, setBillingFrequency] =
    useState<ClientFeeDto['billingFrequency']>('MONTHLY');
  const [amountHt, setAmountHt] = useState('');
  const [tvaRate, setTvaRate] = useState('20');
  const [isTvaExempt, setIsTvaExempt] = useState(false);
  const [startDate, setStartDate] = useState(() => getCasablancaTodayIso());
  const [endDate, setEndDate] = useState('');
  const [internalNotes, setInternalNotes] = useState('');
  const [isActive, setIsActive] = useState(true);

  const [historyFee, setHistoryFee] = useState<ClientFeeDto | null>(null);
  const [historyItems, setHistoryItems] = useState<ClientFeeHistoryDto[]>([]);

  const loadFees = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (freqFilter !== 'ALL') qs.set('frequency', freqFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ items: ClientFeeDto[] }>(
        `/api/admin/finance/fees?${qs.toString()}`
      );
      setFees(res.items);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les honoraires clients.'
      );
    } finally {
      setLoading(false);
    }
  }, [companyFilter, freqFilter, search]);

  useEffect(() => {
    void loadFees();
  }, [loadFees]);

  const openCreate = () => {
    setEditingFee(null);
    setCompanyId(companies[0] ? String(companies[0].id) : '');
    setLabel('');
    setDescription('');
    setBillingFrequency('MONTHLY');
    setAmountHt('');
    setTvaRate('20');
    setIsTvaExempt(false);
    setStartDate(getCasablancaTodayIso());
    setEndDate('');
    setInternalNotes('');
    setIsActive(true);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (fee: ClientFeeDto) => {
    setEditingFee(fee);
    setCompanyId(String(fee.companyId));
    setLabel(fee.label);
    setDescription(fee.description || '');
    setBillingFrequency(fee.billingFrequency);
    setAmountHt(String(fee.amountHt));
    setTvaRate(String(fee.tvaRate));
    setIsTvaExempt(fee.isTvaExempt);
    setStartDate(fee.startDate);
    setEndDate(fee.endDate || '');
    setInternalNotes(fee.internalNotes || '');
    setIsActive(fee.isActive);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      if (editingFee) {
        await apiRequest(`/api/admin/finance/fees/${editingFee.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            label,
            description: description || null,
            billingFrequency,
            amountHt: Number(amountHt),
            tvaRate: isTvaExempt ? 0 : Number(tvaRate),
            isTvaExempt,
            startDate,
            endDate: endDate || null,
            internalNotes: internalNotes || null,
            isActive,
          }),
        });
      } else {
        await apiRequest('/api/admin/finance/fees', {
          method: 'POST',
          body: JSON.stringify({
            companyId: Number(companyId),
            label,
            description: description || null,
            billingFrequency,
            amountHt: Number(amountHt),
            tvaRate: isTvaExempt ? 0 : Number(tvaRate),
            isTvaExempt,
            startDate,
            endDate: endDate || null,
            internalNotes: internalNotes || null,
            isActive,
          }),
        });
      }
      setModalOpen(false);
      await loadFees();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Erreur lors de la sauvegarde.'
      );
    } finally {
      setSaving(false);
    }
  };

  const openHistory = async (fee: ClientFeeDto) => {
    setHistoryFee(fee);
    setHistoryItems([]);
    try {
      const res = await apiRequest<{ history: ClientFeeHistoryDto[] }>(
        `/api/admin/finance/fees/${fee.id}/history`
      );
      setHistoryItems(res.history);
    } catch {
      setHistoryItems([]);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Honoraires des clients
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Tarifs personnalisés définis exclusivement par l’administrateur
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {companyFilter !== 'ALL' && (
            <>
              <a
                href={`/api/admin/finance/companies/${companyFilter}/fees-pdf`}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>État honoraires PDF</span>
              </a>
              <a
                href={`/api/admin/finance/companies/${companyFilter}/statement-pdf`}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Relevé client PDF</span>
              </a>
            </>
          )}
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Définir un honoraire</span>
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <select
          value={companyFilter}
          onChange={(e) => setCompanyFilter(e.target.value)}
          aria-label="Filtrer par entreprise"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes les entreprises</option>
          {companies.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {c.companyName} (IF {c.ifNumber})
            </option>
          ))}
        </select>

        <select
          value={freqFilter}
          onChange={(e) => setFreqFilter(e.target.value)}
          aria-label="Filtrer par fréquence"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Toutes fréquences</option>
          <option value="MONTHLY">Mensuel</option>
          <option value="QUARTERLY">Trimestriel</option>
          <option value="ANNUAL">Annuel</option>
          <option value="PONCTUEL">Ponctuel</option>
          <option value="CUSTOM">Personnalisé</option>
        </select>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher un honoraire ou client..."
          className="px-3 py-2 text-xs border border-slate-200 rounded-md"
        />
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && fees.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des honoraires...
          </div>
        ) : fees.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucun honoraire configuré. Utilisez « Définir un honoraire » pour fixer un tarif client.
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {fees.map((fee) => (
                <div key={fee.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{fee.companyName}</p>
                      <p className="text-slate-700 mt-0.5">{fee.label}</p>
                      {fee.description && (
                        <p className="text-slate-500 mt-0.5">{fee.description}</p>
                      )}
                    </div>
                    <span
                      className={`font-medium shrink-0 ${
                        fee.isActive ? 'text-emerald-700' : 'text-slate-400'
                      }`}
                    >
                      {fee.isActive ? 'Actif' : 'Archivé'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600">
                    <span>{formatFeeFrequency(fee.billingFrequency)}</span>
                    <span className="font-mono tabular-nums">
                      {formatDateCasablanca(fee.startDate)}
                      {fee.endDate ? ` → ${formatDateCasablanca(fee.endDate)}` : ' (en cours)'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                    <div>
                      <span className="text-slate-400 block">HT</span>
                      <span className="font-mono tabular-nums font-medium">{formatMad(fee.amountHt)}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">TVA</span>
                      <span className="font-mono tabular-nums">{fee.isTvaExempt ? 'Exonéré' : `${fee.tvaRate}%`}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-slate-400 block">Total TTC</span>
                      <span className="font-mono tabular-nums font-semibold text-navy-900">{formatMad(fee.amountTtc)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openEdit(fee)}
                      className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Modifier</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openHistory(fee)}
                      className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <History className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Historique</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Client & Prestation</th>
                    <th className="py-3 px-4">Fréquence</th>
                    <th className="py-3 px-4">Période</th>
                    <th className="py-3 px-4 text-right">Montant HT</th>
                    <th className="py-3 px-4 text-right">TVA</th>
                    <th className="py-3 px-4 text-right">Total TTC</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {fees.map((fee) => (
                    <tr key={fee.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">
                          {fee.companyName}
                        </p>
                        <p className="text-slate-700 mt-0.5">{fee.label}</p>
                        {fee.description && (
                          <p className="text-slate-500 mt-0.5">{fee.description}</p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                        {formatFeeFrequency(fee.billingFrequency)}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateCasablanca(fee.startDate)}
                        {fee.endDate
                          ? ` → ${formatDateCasablanca(fee.endDate)}`
                          : ' (en cours)'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatMad(fee.amountHt)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {fee.isTvaExempt ? 'Exonéré' : `${fee.tvaRate}%`}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                        {formatMad(fee.amountTtc)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            fee.isActive ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                        >
                          {fee.isActive ? 'Actif' : 'Archivé'}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEdit(fee)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Modifier</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openHistory(fee)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Historique</span>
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

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl max-h-[92dvh] overflow-y-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-900">
                {editingFee
                  ? `Modifier honoraire — ${editingFee.companyName}`
                  : 'Définir un honoraire client'}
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

              {!editingFee && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Entreprise cliente *
                  </label>
                  <select
                    required
                    value={companyId}
                    onChange={(e) => setCompanyId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    {companies.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.companyName} (IF {c.ifNumber})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Intitulé de l’honoraire *
                </label>
                <input
                  type="text"
                  required
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Ex : Tenue comptable mensuelle et déclarations TVA"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Fréquence de facturation *
                  </label>
                  <select
                    value={billingFrequency}
                    onChange={(e) =>
                      setBillingFrequency(
                        e.target.value as ClientFeeDto['billingFrequency']
                      )
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    <option value="MONTHLY">Mensuel</option>
                    <option value="QUARTERLY">Trimestriel</option>
                    <option value="ANNUAL">Annuel</option>
                    <option value="PONCTUEL">Ponctuel</option>
                    <option value="CUSTOM">Personnalisé</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Montant HT personnalisé (MAD) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0"
                    step="0.01"
                    value={amountHt}
                    onChange={(e) => setAmountHt(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Taux TVA (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    disabled={isTvaExempt}
                    value={isTvaExempt ? '0' : tvaRate}
                    onChange={(e) => setTvaRate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono disabled:bg-slate-50"
                  />
                </div>
                <label className="flex items-center gap-2 pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isTvaExempt}
                    onChange={(e) => setIsTvaExempt(e.target.checked)}
                  />
                  <span>Exonéré de TVA</span>
                </label>
                <label className="flex items-center gap-2 pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>Honoraire actif</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date de début *
                  </label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date de fin (optionnelle)
                  </label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Notes internes cabinet (confidentielles)
                </label>
                <textarea
                  rows={2}
                  value={internalNotes}
                  onChange={(e) => setInternalNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50"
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

      {/* Fee History Modal */}
      {historyFee && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg max-h-[90dvh] overflow-y-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-slate-900">
                  Historique de l’honoraire
                </h4>
                <p className="text-xs text-slate-500 truncate">
                  {historyFee.companyName} · {historyFee.label}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryFee(null)}
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 sm:p-6 space-y-3 text-xs">
              {historyItems.length === 0 ? (
                <p className="text-slate-500">Aucun historique disponible.</p>
              ) : (
                historyItems.map((h) => (
                  <div
                    key={h.id}
                    className="border border-slate-200 rounded p-3 space-y-1"
                  >
                    <div className="flex justify-between">
                      <span className="font-semibold text-navy-900">
                        {h.action}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {formatDateTimeCasablanca(h.createdAt)}
                      </span>
                    </div>
                    <p className="text-slate-600">
                      Par : {h.changedByLabel} · Montant HT :{' '}
                      <span className="font-mono font-medium">
                        {typeof h.snapshot.amountHt === 'number'
                          ? formatMad(h.snapshot.amountHt)
                          : '—'}
                      </span>{' '}
                      · Statut :{' '}
                      {h.snapshot.isActive ? 'Actif' : 'Archivé'}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
