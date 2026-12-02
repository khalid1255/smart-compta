import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { StatCard } from '../StatCard';
import type { TreasuryOverviewDto } from '../../types/finance';
import {
  formatDateCasablanca,
  formatMad,
  getCasablancaTodayIso,
} from '../../utils/format';

export function TreasuryTab() {
  const [data, setData] = useState<TreasuryOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [directionFilter, setDirectionFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [amount, setAmount] = useState('');
  const [movementDate, setMovementDate] = useState(() => getCasablancaTodayIso());
  const [paymentMethod, setPaymentMethod] = useState('Virement bancaire');
  const [reference, setReference] = useState('');
  const [label, setLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadTreasury = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (directionFilter !== 'ALL') qs.set('direction', directionFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<TreasuryOverviewDto>(
        `/api/admin/finance/treasury?${qs.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger la trésorerie.'
      );
    } finally {
      setLoading(false);
    }
  }, [directionFilter, search]);

  useEffect(() => {
    void loadTreasury();
  }, [loadTreasury]);

  const handleSaveCorrection = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await apiRequest('/api/admin/finance/treasury/corrections', {
        method: 'POST',
        body: JSON.stringify({
          direction,
          amount: Number(amount),
          movementDate,
          paymentMethod,
          reference: reference || null,
          label,
          notes,
        }),
      });
      setCorrectionOpen(false);
      setAmount('');
      setLabel('');
      setNotes('');
      setReference('');
      await loadTreasury();
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la correction de trésorerie.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Trésorerie du cabinet
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Flux de liquidités réels (distincts du résultat comptable). Le solde initial est configurable dans les paramètres financiers.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadTreasury}
            className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            />
            <span>Actualiser</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setCorrectionOpen(true);
            }}
            className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Correction auditée</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Solde initial configuré"
          value={data ? formatMad(data.initialBalance) : '—'}
          detail="Saisi manuellement par l'administrateur"
        />
        <StatCard
          label="Total des entrées (encaissements)"
          value={data ? formatMad(data.totalInflows) : '—'}
          detail="Paiements clients + ajustements positifs"
        />
        <StatCard
          label="Total des sorties (décaissements)"
          value={data ? formatMad(data.totalOutflows) : '—'}
          detail="Dépenses payées + ajustements négatifs"
        />
        <StatCard
          label="Solde théorique disponible"
          value={data ? formatMad(data.theoreticalBalance) : '—'}
          detail="Solde initial + entrées − sorties"
          tone={(data?.theoreticalBalance ?? 0) < 0 ? 'danger' : 'gold'}
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <select
          value={directionFilter}
          onChange={(e) => setDirectionFilter(e.target.value)}
          aria-label="Filtrer par sens de mouvement"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Tous mouvements</option>
          <option value="IN">Entrées uniquement</option>
          <option value="OUT">Sorties uniquement</option>
        </select>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher libellé, référence ou client..."
          className="px-3 py-2 text-xs border border-slate-200 rounded-md"
        />
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && !data ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement du journal de trésorerie...
          </div>
        ) : !data || data.movements.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucun mouvement de trésorerie enregistré.
          </div>
        ) : (
          <>
            {/* Mobile Treasury Cards */}
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {data.movements.map((m) => (
                <div key={m.id} className="p-4 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">{m.label}</p>
                      <p className="text-slate-500 mt-0.5">
                        <span
                          className={`font-medium ${
                            m.direction === 'IN' ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {m.direction === 'IN' ? 'Entrée' : 'Sortie'}
                        </span>{' '}
                        · {m.sourceType}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`font-mono tabular-nums font-semibold ${
                          m.direction === 'IN' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {m.direction === 'IN' ? '+' : '-'} {formatMad(m.amount)}
                      </p>
                      <p className="font-mono tabular-nums text-slate-500">
                        {formatDateCasablanca(m.movementDate)}
                      </p>
                    </div>
                  </div>
                  {(m.paymentMethod || m.reference) && (
                    <p className="text-slate-600">
                      {m.paymentMethod || '—'}
                      {m.reference ? ` · Réf. ${m.reference}` : ''}
                    </p>
                  )}
                  {m.notes && <p className="text-slate-500">{m.notes}</p>}
                </div>
              ))}
            </div>

            {/* Desktop Treasury Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                    <th className="py-3 px-5">Date</th>
                    <th className="py-3 px-4">Type / Origine</th>
                    <th className="py-3 px-4">Libellé & Notes</th>
                    <th className="py-3 px-4">Mode / Réf.</th>
                    <th className="py-3 px-5 text-right">Montant</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.movements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {formatDateCasablanca(m.movementDate)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            m.direction === 'IN'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                          }`}
                        >
                          {m.direction === 'IN' ? 'Entrée' : 'Sortie'}
                        </span>{' '}
                        <span className="text-slate-400">· {m.sourceType}</span>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900">{m.label}</p>
                        {m.notes && (
                          <p className="text-slate-500 mt-0.5">{m.notes}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        <span>{m.paymentMethod || '—'}</span>
                        {m.reference && (
                          <span className="block font-mono text-slate-400">
                            {m.reference}
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-3 px-5 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                          m.direction === 'IN'
                            ? 'text-emerald-700'
                            : 'text-red-700'
                        }`}
                      >
                        {m.direction === 'IN' ? '+' : '-'} {formatMad(m.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Correction Modal */}
      {correctionOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-md max-h-[92dvh] overflow-y-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-900">
                Correction manuelle de trésorerie (auditée)
              </h4>
              <button
                type="button"
                onClick={() => setCorrectionOpen(false)}
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCorrection} className="p-4 sm:p-6 space-y-4 text-xs">
              {formError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Sens *
                  </label>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as 'IN' | 'OUT')}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    <option value="IN">Entrée (+)</option>
                    <option value="OUT">Sortie (−)</option>
                  </select>
                </div>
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
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={movementDate}
                    onChange={(e) => setMovementDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Mode
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    <option value="Virement bancaire">Virement bancaire</option>
                    <option value="Espèces">Espèces</option>
                    <option value="Chèque">Chèque</option>
                    <option value="Versement">Versement</option>
                    <option value="Autre">Autre</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Libellé *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Ex : Apport associé / Régularisation caisse"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Justification détaillée obligatoire (journal d'audit) *
                </label>
                <textarea
                  rows={2}
                  required
                  minLength={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Motif exact de l'ajustement..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCorrectionOpen(false)}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {saving ? 'Validation...' : 'Enregistrer la correction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
