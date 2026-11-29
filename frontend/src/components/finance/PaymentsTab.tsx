import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Download, Eye, Ban, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import type { InvoiceDto, PaymentDto } from '../../types/finance';
import { formatDateCasablanca, formatMad } from '../../utils/format';

export function PaymentsTab({
  initialInvoiceForPayment,
  onClearInitialInvoice,
}: {
  initialInvoiceForPayment: InvoiceDto | null;
  onClearInitialInvoice: () => void;
}) {
  const [payments, setPayments] = useState<PaymentDto[]>([]);
  const [openInvoices, setOpenInvoices] = useState<InvoiceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [methodFilter, setMethodFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentDto['paymentMethod']>('Virement bancaire');
  const [paymentReference, setPaymentReference] = useState('');
  const [observation, setObservation] = useState('');
  const [allowOverpaymentConfirmed, setAllowOverpaymentConfirmed] =
    useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [previewReceipt, setPreviewReceipt] = useState<{
    id: number;
    reference: string;
  } | null>(null);

  const [voidTarget, setVoidTarget] = useState<PaymentDto | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (methodFilter !== 'ALL') qs.set('paymentMethod', methodFilter);
      if (search.trim()) qs.set('search', search.trim());

      const [payRes, invRes] = await Promise.all([
        apiRequest<{ items: PaymentDto[] }>(
          `/api/admin/finance/payments?${qs.toString()}`
        ),
        apiRequest<{ items: InvoiceDto[] }>('/api/admin/finance/invoices'),
      ]);

      setPayments(payRes.items);
      setOpenInvoices(
        invRes.items.filter(
          (i) =>
            i.status !== 'Brouillon' &&
            i.status !== 'Annulée' &&
            i.remainingBalance > 0
        )
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les paiements.'
      );
    } finally {
      setLoading(false);
    }
  }, [methodFilter, search]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (initialInvoiceForPayment) {
      setInvoiceId(String(initialInvoiceForPayment.id));
      setAmount(String(initialInvoiceForPayment.remainingBalance));
      setPaymentDate(new Date().toISOString().slice(0, 10));
      setPaymentMethod('Virement bancaire');
      setPaymentReference('');
      setObservation('');
      setAllowOverpaymentConfirmed(false);
      setFormError(null);
      setModalOpen(true);
      onClearInitialInvoice();
    }
  }, [initialInvoiceForPayment, onClearInitialInvoice]);

  const selectedInvoiceObj = openInvoices.find(
    (i) => String(i.id) === invoiceId
  );

  const openModal = () => {
    const first = openInvoices[0];
    setInvoiceId(first ? String(first.id) : '');
    setAmount(first ? String(first.remainingBalance) : '');
    setPaymentDate(new Date().toISOString().slice(0, 10));
    setPaymentMethod('Virement bancaire');
    setPaymentReference('');
    setObservation('');
    setAllowOverpaymentConfirmed(false);
    setFormError(null);
    setModalOpen(true);
  };

  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await apiRequest('/api/admin/finance/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: Number(invoiceId),
          amount: Number(amount),
          paymentDate,
          paymentMethod,
          paymentReference: paymentReference || null,
          observation: observation || null,
          allowOverpaymentConfirmed,
        }),
      });
      setModalOpen(false);
      await loadData();
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de l’enregistrement du paiement.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleVoid = async (e: FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    try {
      await apiRequest(`/api/admin/finance/payments/${voidTarget.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason }),
      });
      setVoidTarget(null);
      setVoidReason('');
      await loadData();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible d’annuler ce paiement.'
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Suivi des paiements clients
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Règlements partiels ou intégraux, reçus PDF et alimentation automatique de la trésorerie
          </p>
        </div>
        <button
          type="button"
          onClick={openModal}
          disabled={openInvoices.length === 0}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50 self-start sm:self-auto"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Enregistrer un paiement</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <select
          value={methodFilter}
          onChange={(e) => setMethodFilter(e.target.value)}
          aria-label="Filtrer par mode de paiement"
          className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="ALL">Tous modes de paiement</option>
          {['Espèces', 'Virement bancaire', 'Chèque', 'Versement', 'Autre'].map(
            (m) => (
              <option key={m} value={m}>
                {m}
              </option>
            )
          )}
        </select>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher reçu, facture, client ou référence..."
          className="px-3 py-2 text-xs border border-slate-200 rounded-md"
        />
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && payments.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des paiements...
          </div>
        ) : payments.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucun paiement enregistré.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Reçu & Client</th>
                  <th className="py-3 px-4">Facture</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Mode & Référence</th>
                  <th className="py-3 px-4 text-right">Montant payé</th>
                  <th className="py-3 px-5 text-right">Reçu PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {payments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5">
                      <p className="font-mono font-semibold text-navy-900">
                        {p.receiptReference}
                      </p>
                      <p className="text-slate-700 mt-0.5">{p.companyName}</p>
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {p.invoiceReference}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatDateCasablanca(p.paymentDate)}
                    </td>
                    <td className="py-3.5 px-4 text-slate-700">
                      <p className="font-medium">{p.paymentMethod}</p>
                      {p.paymentReference && (
                        <p className="text-slate-500 font-mono">
                          Réf : {p.paymentReference}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                      {formatMad(p.amount)}
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewReceipt({
                              id: p.id,
                              reference: p.receiptReference,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Aperçu</span>
                        </button>
                        <a
                          href={`/api/admin/finance/payments/${p.id}/receipt-pdf`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-navy-900 text-white hover:bg-navy-800"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>PDF</span>
                        </a>
                        {!p.isVoided && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTarget(p);
                              setVoidReason('');
                            }}
                            title="Annuler ce paiement"
                            className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                          >
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Record Payment Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-900">
                Enregistrer un paiement client
              </h4>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="p-6 space-y-4 text-xs">
              {formError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700">
                  {formError}
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Facture à régler *
                </label>
                <select
                  required
                  value={invoiceId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setInvoiceId(id);
                    const inv = openInvoices.find((x) => String(x.id) === id);
                    if (inv) setAmount(String(inv.remainingBalance));
                  }}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                >
                  {openInvoices.map((inv) => (
                    <option key={inv.id} value={String(inv.id)}>
                      {inv.reference} — {inv.companyName} (Reste :{' '}
                      {formatMad(inv.remainingBalance)})
                    </option>
                  ))}
                </select>
              </div>

              {selectedInvoiceObj && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded flex justify-between">
                  <span>
                    Total TTC :{' '}
                    <strong className="font-mono">
                      {formatMad(selectedInvoiceObj.totalTtc)}
                    </strong>
                  </span>
                  <span>
                    Reste dû :{' '}
                    <strong className="font-mono text-navy-900">
                      {formatMad(selectedInvoiceObj.remainingBalance)}
                    </strong>
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Montant payé (MAD) *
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
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date de paiement *
                  </label>
                  <input
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Mode de paiement *
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) =>
                      setPaymentMethod(
                        e.target.value as PaymentDto['paymentMethod']
                      )
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    <option value="Virement bancaire">Virement bancaire</option>
                    <option value="Chèque">Chèque</option>
                    <option value="Espèces">Espèces</option>
                    <option value="Versement">Versement</option>
                    <option value="Autre">Autre</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Référence bancaire / chèque
                  </label>
                  <input
                    type="text"
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                    placeholder="Ex : VIR-2026-884"
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Observation
                </label>
                <input
                  type="text"
                  value={observation}
                  onChange={(e) => setObservation(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              {selectedInvoiceObj &&
                Number(amount) > selectedInvoiceObj.remainingBalance && (
                  <label className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded cursor-pointer text-amber-900">
                    <input
                      type="checkbox"
                      checked={allowOverpaymentConfirmed}
                      onChange={(e) =>
                        setAllowOverpaymentConfirmed(e.target.checked)
                      }
                      className="mt-0.5"
                    />
                    <span>
                      Le montant dépasse le reste à payer (
                      {formatMad(selectedInvoiceObj.remainingBalance)}). Je
                      confirme explicitement ce trop-perçu.
                    </span>
                  </label>
                )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-md border border-slate-200 text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {saving ? 'Validation...' : 'Valider le paiement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Void Payment Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleVoid}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-md p-6 space-y-4 text-xs"
          >
            <h4 className="text-sm font-semibold text-slate-900">
              Annuler le reçu {voidTarget.receiptReference}
            </h4>
            <p className="text-slate-600">
              Cette opération annulera l'encaissement de{' '}
              <strong className="font-mono">{formatMad(voidTarget.amount)}</strong>{' '}
              et recalculera le solde de la facture {voidTarget.invoiceReference}.
            </p>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Motif d'annulation *
              </label>
              <input
                type="text"
                required
                minLength={3}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Ex : Chèque impayé / erreur de saisie"
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="px-3 py-2 rounded border border-slate-200 text-slate-700"
              >
                Fermer
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded bg-red-700 text-white hover:bg-red-800"
              >
                Confirmer l'annulation
              </button>
            </div>
          </form>
        </div>
      )}

      <DocumentPreviewModal
        open={Boolean(previewReceipt)}
        title={previewReceipt ? `Reçu ${previewReceipt.reference}` : ''}
        filename={previewReceipt ? `${previewReceipt.reference}.pdf` : ''}
        mimeType="application/pdf"
        downloadUrl={
          previewReceipt
            ? `/api/admin/finance/payments/${previewReceipt.id}/receipt-pdf`
            : ''
        }
        onClose={() => setPreviewReceipt(null)}
      />
    </div>
  );
}
