import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Copy,
  Check,
  CheckCircle2,
  Mail,
  MessageSquare,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { StatusText } from '../StatusBadge';
import type { ReminderOverviewDto } from '../../types/finance';
import {
  formatDateCasablanca,
  formatDateTimeCasablanca,
  formatMad,
} from '../../utils/format';

export function PaymentRemindersTab() {
  const [data, setData] = useState<ReminderOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [preparingCandidate, setPreparingCandidate] = useState<
    ReminderOverviewDto['candidates'][number] | null
  >(null);
  const [channel, setChannel] = useState<
    'INTERNAL' | 'EMAIL_PREPARED' | 'WHATSAPP_PREPARED'
  >('EMAIL_PREPARED');
  const [customText, setCustomText] = useState('');
  const [markCompleted, setMarkCompleted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<ReminderOverviewDto>(
        '/api/admin/finance/reminders'
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les relances clients.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openPrepare = (c: ReminderOverviewDto['candidates'][number]) => {
    setPreparingCandidate(c);
    setChannel('EMAIL_PREPARED');
    setCustomText('');
    setMarkCompleted(false);
  };

  const handlePrepare = async (e: FormEvent) => {
    e.preventDefault();
    if (!preparingCandidate) return;
    setSaving(true);
    setError(null);
    try {
      await apiRequest('/api/admin/finance/reminders', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: preparingCandidate.invoiceId,
          reminderType: preparingCandidate.suggestedType,
          channel,
          customText: customText.trim() || null,
          markCompleted,
        }),
      });
      setPreparingCandidate(null);
      await loadData();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la préparation de la relance.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleComplete = async (id: number) => {
    try {
      await apiRequest(`/api/admin/finance/reminders/${id}/complete`, {
        method: 'POST',
      });
      await loadData();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de marquer la relance comme traitée.'
      );
    }
  };

  const copyMessage = async (id: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard fallback not needed
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-base font-semibold text-slate-900">
          Relances des clients et suivi des impayés
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          {data?.externalDeliveryNote ||
            'Préparation manuelle des relances E-mail et WhatsApp avec traçabilité.'}
        </p>
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Company Balances Summary */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h4 className="text-sm font-semibold text-slate-900">
            Soldes impayés par entreprise cliente
          </h4>
        </div>
        {loading && !data ? (
          <div className="p-6 text-xs text-slate-500">Chargement...</div>
        ) : !data || data.companyBalances.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            Aucune créance impayée en cours.
          </div>
        ) : (
          <>
            {/* Mobile Company Balances Cards */}
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {data.companyBalances.map((cb) => (
                <div key={cb.companyId} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{cb.companyName}</p>
                      <p className="font-mono text-slate-500">IF {cb.companyIf}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-slate-400 block">Solde dû</span>
                      <span className="font-mono tabular-nums font-semibold text-navy-900">
                        {formatMad(cb.remainingBalance)}
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                    <div>
                      <span className="text-slate-400 block">Facturé / Payé</span>
                      <span className="font-mono tabular-nums">
                        {formatMad(cb.totalInvoicedTtc)} ·{' '}
                        <span className="text-emerald-700">{formatMad(cb.totalPaid)}</span>
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-slate-400 block">Ouvertes / Retard</span>
                      <span className="font-mono tabular-nums">
                        {cb.openInvoicesCount} ·{' '}
                        <span className="text-red-700 font-semibold">
                          {cb.overdueInvoicesCount} ret.
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Company Balances Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                    <th className="py-2.5 px-5">Entreprise</th>
                    <th className="py-2.5 px-4 text-right">Factures ouvertes</th>
                    <th className="py-2.5 px-4 text-right">En retard</th>
                    <th className="py-2.5 px-4 text-right">Total facturé</th>
                    <th className="py-2.5 px-4 text-right">Total payé</th>
                    <th className="py-2.5 px-5 text-right">Solde restant dû</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.companyBalances.map((cb) => (
                    <tr key={cb.companyId}>
                      <td className="py-3 px-5 font-semibold text-slate-900">
                        {cb.companyName}{' '}
                        <span className="font-mono font-normal text-slate-500">
                          (IF {cb.companyIf})
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {cb.openInvoicesCount}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-red-700 font-semibold">
                        {cb.overdueInvoicesCount}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {formatMad(cb.totalInvoicedTtc)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {formatMad(cb.totalPaid)}
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold text-navy-900">
                        {formatMad(cb.remainingBalance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Invoices requiring follow-up */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200">
          <h4 className="text-sm font-semibold text-slate-900">
            Factures à relancer (en retard, échéance proche ou paiement partiel)
          </h4>
        </div>
        {!data || data.candidates.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Toutes les factures émises sont soldées.
          </div>
        ) : (
          <>
            {/* Mobile Candidates Cards */}
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {data.candidates.map((c) => (
                <div key={c.invoiceId} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono font-semibold text-navy-900">
                        {c.invoiceReference}
                      </p>
                      <p className="font-semibold text-slate-900">{c.companyName}</p>
                      <p className="text-slate-500 mt-0.5 break-words">
                        {c.companyEmail || 'Email non renseigné'} ·{' '}
                        {c.companyPhone || 'Tél. non renseigné'} ·{' '}
                        {c.remindersCount} relance(s)
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums font-semibold text-navy-900">
                        {formatMad(c.remainingBalance)}
                      </p>
                      <div className="mt-0.5">
                        <StatusText status={c.status} />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="font-mono tabular-nums text-slate-600">
                      Éch. {formatDateCasablanca(c.dueDate)}
                      {c.daysOverdue > 0 && (
                        <span className="text-red-700 font-semibold ml-1.5">
                          +{c.daysOverdue} j
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => openPrepare(c)}
                      className="min-h-[38px] px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                    >
                      Préparer la relance
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Candidates Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                    <th className="py-2.5 px-5">Facture & Client</th>
                    <th className="py-2.5 px-4">Échéance</th>
                    <th className="py-2.5 px-4">Statut</th>
                    <th className="py-2.5 px-4 text-right">Reste à payer</th>
                    <th className="py-2.5 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.candidates.map((c) => (
                    <tr key={c.invoiceId} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5">
                        <p className="font-mono font-semibold text-navy-900">
                          {c.invoiceReference} · {c.companyName}
                        </p>
                        <p className="text-slate-500 mt-0.5">
                          {c.companyEmail || 'Email non renseigné'} ·{' '}
                          {c.companyPhone || 'Tél. non renseigné'} ·{' '}
                          {c.remindersCount} relance(s)
                        </p>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                        <p>{formatDateCasablanca(c.dueDate)}</p>
                        {c.daysOverdue > 0 && (
                          <p className="text-red-700 font-semibold">
                            +{c.daysOverdue} j de retard
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StatusText status={c.status} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                        {formatMad(c.remainingBalance)}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openPrepare(c)}
                          className="px-3 py-1.5 rounded bg-navy-900 text-white hover:bg-navy-800"
                        >
                          Préparer la relance
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* History of prepared reminders */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h4 className="text-sm font-semibold text-slate-900">
            Historique des relances préparées
          </h4>
        </div>
        {!data || data.history.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Aucune relance enregistrée pour le moment.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 text-xs">
            {data.history.map((h) => (
              <div key={h.id} className="p-4 sm:p-5 space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-semibold text-navy-900">
                      {h.invoiceReference}
                    </span>{' '}
                    · <span className="font-semibold">{h.companyName}</span> ·{' '}
                    <span className="text-slate-500">{h.channel}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-slate-500">
                      {formatDateTimeCasablanca(h.createdAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyMessage(h.id, h.preparedText)}
                      className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      {copiedId === h.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                          <span>Copié</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>Copier le texte</span>
                        </>
                      )}
                    </button>
                    {h.status !== 'COMPLETED' ? (
                      <button
                        type="button"
                        onClick={() => handleComplete(h.id)}
                        className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 rounded bg-emerald-700 text-white hover:bg-emerald-800"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Marquer traitée</span>
                      </button>
                    ) : (
                      <span className="text-emerald-700 font-medium">
                        Traitée
                      </span>
                    )}
                  </div>
                </div>
                <pre className="whitespace-pre-wrap font-sans bg-slate-50 border border-slate-200 rounded p-3 text-slate-700 overflow-x-auto">
                  {h.preparedText}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Prepare Modal */}
      {preparingCandidate && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg max-h-[92dvh] overflow-y-auto">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-900">
                Préparer une relance — {preparingCandidate.invoiceReference}
              </h4>
              <button
                type="button"
                onClick={() => setPreparingCandidate(null)}
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handlePrepare} className="p-4 sm:p-6 space-y-4 text-xs">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setChannel('EMAIL_PREPARED')}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded border ${
                    channel === 'EMAIL_PREPARED'
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>Modèle E-mail</span>
                </button>
                <button
                  type="button"
                  onClick={() => setChannel('WHATSAPP_PREPARED')}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded border ${
                    channel === 'WHATSAPP_PREPARED'
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>Modèle WhatsApp</span>
                </button>
                <button
                  type="button"
                  onClick={() => setChannel('INTERNAL')}
                  className={`min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded border ${
                    channel === 'INTERNAL'
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  Note interne
                </button>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Message personnalisé (laisser vide pour générer le modèle standard)
                </label>
                <textarea
                  rows={6}
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder="Laissez vide pour utiliser le texte professionnel généré automatiquement selon le statut et le solde..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={markCompleted}
                  onChange={(e) => setMarkCompleted(e.target.checked)}
                />
                <span>Marquer immédiatement comme traitée / envoyée manuellement</span>
              </label>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPreparingCandidate(null)}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {saving ? 'Enregistrement...' : 'Générer et enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
