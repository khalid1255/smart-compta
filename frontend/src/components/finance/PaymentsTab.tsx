import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Plus,
  Download,
  Eye,
  Ban,
  X,
  Pencil,
  History,
  Filter,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import { StatCard } from '../StatCard';
import { StatusText } from '../StatusBadge';
import type {
  AdminPaymentsOverviewDto,
  FinancialCompanyOption,
  InvoiceDto,
  PaymentDto,
  PaymentHistoryDto,
} from '../../types/finance';
import {
  formatDateCasablanca,
  formatDateTimeCasablanca,
  formatMad,
} from '../../utils/format';

export function PaymentsTab({
  companies,
  initialInvoiceForPayment,
  onClearInitialInvoice,
}: {
  companies: FinancialCompanyOption[];
  initialInvoiceForPayment: InvoiceDto | null;
  onClearInitialInvoice: () => void;
}) {
  const [payments, setPayments] = useState<PaymentDto[]>([]);
  const [overview, setOverview] = useState<AdminPaymentsOverviewDto | null>(null);
  const [openInvoices, setOpenInvoices] = useState<InvoiceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [companyFilter, setCompanyFilter] = useState('ALL');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('ALL');
  const [methodFilter, setMethodFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [includeVoided, setIncludeVoided] = useState(false);
  const [search, setSearch] = useState('');

  // Record Payment Modal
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

  // Edit / Correct Payment Modal
  const [editTarget, setEditTarget] = useState<PaymentDto | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editMethod, setEditMethod] =
    useState<PaymentDto['paymentMethod']>('Virement bancaire');
  const [editReference, setEditReference] = useState('');
  const [editObservation, setEditObservation] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editOverpaymentConfirmed, setEditOverpaymentConfirmed] =
    useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // History Audit Modal
  const [historyTarget, setHistoryTarget] = useState<PaymentDto | null>(null);
  const [historyItems, setHistoryItems] = useState<PaymentHistoryDto[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Void Modal
  const [voidTarget, setVoidTarget] = useState<PaymentDto | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidSaving, setVoidSaving] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  // PDF Preview Modal
  const [previewReceipt, setPreviewReceipt] = useState<{
    id: number;
    reference: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (paymentStatusFilter !== 'ALL') {
        qs.set('paymentStatus', paymentStatusFilter);
      }
      if (methodFilter !== 'ALL') qs.set('paymentMethod', methodFilter);
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (includeVoided || paymentStatusFilter === 'VOIDED') {
        qs.set('includeVoided', 'true');
      }
      if (search.trim()) qs.set('search', search.trim());

      const ovQs = new URLSearchParams();
      if (companyFilter !== 'ALL') ovQs.set('companyId', companyFilter);
      if (paymentStatusFilter !== 'ALL' && paymentStatusFilter !== 'VOIDED') {
        ovQs.set('paymentStatus', paymentStatusFilter);
      }
      if (dateFrom) ovQs.set('dateFrom', dateFrom);
      if (dateTo) ovQs.set('dateTo', dateTo);

      const [payRes, ovRes, invRes] = await Promise.all([
        apiRequest<{ items: PaymentDto[] }>(
          `/api/admin/finance/payments?${qs.toString()}`
        ),
        apiRequest<AdminPaymentsOverviewDto>(
          `/api/admin/finance/payments/overview?${ovQs.toString()}`
        ),
        apiRequest<{ items: InvoiceDto[] }>('/api/admin/finance/invoices'),
      ]);

      setPayments(payRes.items);
      setOverview(ovRes);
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
  }, [
    companyFilter,
    paymentStatusFilter,
    methodFilter,
    dateFrom,
    dateTo,
    includeVoided,
    search,
  ]);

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

  const openModal = (preferredCompanyId?: number) => {
    const candidates = preferredCompanyId
      ? openInvoices.filter((i) => i.companyId === preferredCompanyId)
      : openInvoices;
    const first = candidates[0] || openInvoices[0];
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

  const openEditModal = (p: PaymentDto) => {
    setEditTarget(p);
    setEditAmount(String(p.amount));
    setEditDate(p.paymentDate);
    setEditMethod(p.paymentMethod);
    setEditReference(p.paymentReference || '');
    setEditObservation(p.observation || '');
    setEditReason('');
    setEditOverpaymentConfirmed(false);
    setEditError(null);
  };

  const openHistoryModal = async (p: PaymentDto) => {
    setHistoryTarget(p);
    setHistoryItems([]);
    setHistoryLoading(true);
    try {
      const res = await apiRequest<{ history: PaymentHistoryDto[] }>(
        `/api/admin/finance/payments/${p.id}/history`
      );
      setHistoryItems(res.history);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger l’historique du paiement.'
      );
    } finally {
      setHistoryLoading(false);
    }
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

  const handleEditPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditSaving(true);
    setEditError(null);
    try {
      await apiRequest(`/api/admin/finance/payments/${editTarget.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount: Number(editAmount),
          paymentDate: editDate,
          paymentMethod: editMethod,
          paymentReference: editReference.trim() || null,
          observation: editObservation.trim() || null,
          editReason: editReason.trim(),
          allowOverpaymentConfirmed: editOverpaymentConfirmed,
        }),
      });
      setEditTarget(null);
      await loadData();
    } catch (err) {
      setEditError(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la correction du paiement.'
      );
    } finally {
      setEditSaving(false);
    }
  };

  const handleVoid = async (e: FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    setVoidSaving(true);
    setVoidError(null);
    try {
      await apiRequest(`/api/admin/finance/payments/${voidTarget.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason }),
      });
      setVoidTarget(null);
      setVoidReason('');
      await loadData();
    } catch (err) {
      setVoidError(
        err instanceof ApiError
          ? err.message
          : 'Impossible d’annuler ce paiement.'
      );
    } finally {
      setVoidSaving(false);
    }
  };

  const resetFilters = () => {
    setCompanyFilter('ALL');
    setPaymentStatusFilter('ALL');
    setMethodFilter('ALL');
    setDateFrom('');
    setDateTo('');
    setIncludeVoided(false);
    setSearch('');
  };

  const hasActiveFilters =
    companyFilter !== 'ALL' ||
    paymentStatusFilter !== 'ALL' ||
    methodFilter !== 'ALL' ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    includeVoided ||
    Boolean(search.trim());

  const maxAllowedOnEdit = editTarget
    ? Math.round(
        (editTarget.invoiceRemainingBalance + editTarget.amount) * 100
      ) / 100
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Suivi des règlements clients
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Soldes par client, règlements partiels ou intégraux, corrections auditées et reçus PDF
          </p>
        </div>
        <button
          type="button"
          onClick={() => openModal()}
          disabled={openInvoices.length === 0}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 disabled:opacity-50 self-start sm:self-auto"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Enregistrer un paiement</span>
        </button>
      </div>

      {/* KPI Summary Strip */}
      {overview && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Total facturé TTC"
            value={formatMad(overview.totals.totalInvoiced)}
            detail={`${overview.totals.invoicesCount} facture(s) · ${overview.totals.clientsCount} client(s)`}
          />
          <StatCard
            label="Total encaissé"
            value={formatMad(overview.totals.totalCollected)}
            detail={`${overview.totals.activePaymentsCount} règlement(s) actif(s)`}
            tone="gold"
          />
          <StatCard
            label="Solde restant dû"
            value={formatMad(overview.totals.outstandingBalance)}
            detail={`${overview.totals.unpaidInvoicesCount} impayée(s) · ${overview.totals.partialInvoicesCount} partielle(s)`}
            tone={overview.totals.outstandingBalance > 0 ? 'danger' : 'neutral'}
          />
          <StatCard
            label="Taux d'encaissement"
            value={`${overview.totals.paymentProgressPercent} %`}
            detail={`${overview.totals.paidInvoicesCount} facture(s) soldée(s)`}
          />
        </div>
      )}

      {/* Client Balances Summary Table */}
      {overview && overview.clients.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900">
                Synthèse des règlements par entreprise cliente
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                Montants facturés, encaissés et soldes ouverts calculés côté serveur
              </p>
            </div>
            {companyFilter !== 'ALL' && (
              <button
                type="button"
                onClick={() => setCompanyFilter('ALL')}
                className="text-xs font-medium text-navy-900 hover:underline"
              >
                Voir tous les clients
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                  <th className="py-2.5 px-5">Client</th>
                  <th className="py-2.5 px-3 text-center">Factures (N / P / S)</th>
                  <th className="py-2.5 px-4 text-right">Total facturé TTC</th>
                  <th className="py-2.5 px-4 text-right">Total encaissé</th>
                  <th className="py-2.5 px-4 text-right">Solde restant dû</th>
                  <th className="py-2.5 px-4">Progression</th>
                  <th className="py-2.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.clients.map((c) => {
                  const hasOpenInvoice = openInvoices.some(
                    (i) => i.companyId === c.companyId
                  );
                  return (
                    <tr key={c.companyId} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5">
                        <p className="font-semibold text-slate-900">
                          {c.companyName}
                        </p>
                        <p className="text-slate-500 font-mono">
                          IF {c.companyIf}
                          {c.lastPaymentDate
                            ? ` · Dernier règlement : ${formatDateCasablanca(c.lastPaymentDate)}`
                            : ''}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-center font-mono tabular-nums whitespace-nowrap">
                        <span className="text-red-700" title="Non payées">
                          {c.unpaidCount}
                        </span>
                        {' / '}
                        <span className="text-amber-700" title="Partielles">
                          {c.partialCount}
                        </span>
                        {' / '}
                        <span className="text-emerald-700" title="Soldées">
                          {c.paidCount}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatMad(c.totalInvoiced)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-emerald-700 whitespace-nowrap">
                        {formatMad(c.totalCollected)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                        {formatMad(c.outstandingBalance)}
                      </td>
                      <td className="py-3 px-4 min-w-[130px]">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                c.paymentProgressPercent === 100
                                  ? 'bg-emerald-600'
                                  : 'bg-navy-900'
                              }`}
                              style={{ width: `${c.paymentProgressPercent}%` }}
                            />
                          </div>
                          <span className="font-mono tabular-nums text-slate-700 w-9 text-right">
                            {c.paymentProgressPercent}%
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setCompanyFilter(
                                companyFilter === String(c.companyId)
                                  ? 'ALL'
                                  : String(c.companyId)
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <Filter className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {companyFilter === String(c.companyId)
                                ? 'Tout'
                                : 'Filtrer'}
                            </span>
                          </button>
                          {hasOpenInvoice && (
                            <button
                              type="button"
                              onClick={() => openModal(c.companyId)}
                              className="px-2 py-1 rounded bg-emerald-700 text-white hover:bg-emerald-800"
                            >
                              Encaisser
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Multi-criteria Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
          <select
            value={companyFilter}
            onChange={(e) => setCompanyFilter(e.target.value)}
            aria-label="Filtrer par client"
            className="px-3 py-2 border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous les clients</option>
            {companies.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.companyName}
              </option>
            ))}
          </select>

          <select
            value={paymentStatusFilter}
            onChange={(e) => setPaymentStatusFilter(e.target.value)}
            aria-label="Filtrer par statut de paiement"
            className="px-3 py-2 border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous statuts règlement</option>
            <option value="Partiellement payée">Factures partiellement payées</option>
            <option value="Payée">Factures intégralement payées</option>
            <option value="Non payée">Factures non payées</option>
            <option value="VOIDED">Paiements annulés</option>
          </select>

          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
            aria-label="Filtrer par mode de paiement"
            className="px-3 py-2 border border-slate-200 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">Tous modes de paiement</option>
            {[
              'Espèces',
              'Virement bancaire',
              'Chèque',
              'Versement',
              'Autre',
            ].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Date début"
            title="Date de paiement minimum"
            className="px-3 py-2 border border-slate-200 rounded-md text-slate-700"
          />

          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            aria-label="Date fin"
            title="Date de paiement maximum"
            className="px-3 py-2 border border-slate-200 rounded-md text-slate-700"
          />

          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher reçu, facture, client, réf..."
            className="px-3 py-2 border border-slate-200 rounded-md"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={includeVoided || paymentStatusFilter === 'VOIDED'}
              disabled={paymentStatusFilter === 'VOIDED'}
              onChange={(e) => setIncludeVoided(e.target.checked)}
            />
            <span>Inclure les paiements annulés (piste d'audit)</span>
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-navy-900 font-medium hover:underline"
            >
              Réinitialiser les filtres
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Payments History Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h4 className="text-sm font-semibold text-slate-900">
            Historique des paiements ({payments.length})
          </h4>
        </div>

        {loading && payments.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des paiements...
          </div>
        ) : payments.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucun paiement trouvé pour les critères sélectionnés.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Reçu & Client</th>
                  <th className="py-3 px-4">Facture & Statut</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Mode & Référence</th>
                  <th className="py-3 px-4 text-right">Montant payé</th>
                  <th className="py-3 px-5 text-right">Actions & Reçu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {payments.map((p) => (
                  <tr
                    key={p.id}
                    className={
                      p.isVoided ? 'bg-red-50/30 text-slate-400' : 'hover:bg-slate-50/70'
                    }
                  >
                    <td className="py-3.5 px-5">
                      <p
                        className={`font-mono font-semibold ${
                          p.isVoided
                            ? 'line-through text-slate-500'
                            : 'text-navy-900'
                        }`}
                      >
                        {p.receiptReference}
                      </p>
                      <p className="text-slate-700 mt-0.5">{p.companyName}</p>
                      {p.isVoided && p.voidReason && (
                        <p className="text-red-700 mt-0.5">
                          Annulé : {p.voidReason}
                        </p>
                      )}
                      {!p.isVoided && p.lastCorrectionReason && (
                        <p className="text-amber-700 mt-0.5">
                          Corrigé : {p.lastCorrectionReason}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <p className="font-mono tabular-nums font-medium text-slate-800">
                        {p.invoiceReference}
                      </p>
                      <div className="mt-0.5 flex items-center gap-2">
                        <StatusText status={p.invoicePaymentStatus} />
                        {p.invoiceRemainingBalance > 0 && (
                          <span className="text-slate-400 font-mono">
                            Reste : {formatMad(p.invoiceRemainingBalance)}
                          </span>
                        )}
                      </div>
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
                      {p.observation && (
                        <p className="text-slate-400 truncate max-w-[200px]">
                          Note : {p.observation}
                        </p>
                      )}
                    </td>
                    <td
                      className={`py-3.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        p.isVoided
                          ? 'line-through text-slate-400'
                          : 'text-emerald-700'
                      }`}
                    >
                      {formatMad(p.amount)}
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openHistoryModal(p)}
                          title="Voir la piste d'audit"
                          className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                        >
                          <History className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        {!p.isVoided && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(p)}
                              title="Corriger ce paiement"
                              className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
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
                              <Download
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>PDF</span>
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                setVoidTarget(p);
                                setVoidReason('');
                                setVoidError(null);
                              }}
                              title="Annuler ce paiement"
                              className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                            >
                              <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </>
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
                <div className="p-3 bg-slate-50 border border-slate-200 rounded space-y-1">
                  <div className="flex justify-between">
                    <span>
                      Total TTC :{' '}
                      <strong className="font-mono">
                        {formatMad(selectedInvoiceObj.totalTtc)}
                      </strong>
                    </span>
                    <span>
                      Déjà payé :{' '}
                      <strong className="font-mono text-emerald-700">
                        {formatMad(selectedInvoiceObj.amountPaid)}
                      </strong>
                    </span>
                    <span>
                      Reste dû :{' '}
                      <strong className="font-mono text-navy-900">
                        {formatMad(selectedInvoiceObj.remainingBalance)}
                      </strong>
                    </span>
                  </div>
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
                  Notes internes (non visibles client)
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

      {/* Edit / Correct Payment Modal */}
      {editTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-900">
                Corriger le paiement {editTarget.receiptReference}
              </h4>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleEditPayment} className="p-6 space-y-4 text-xs">
              {editError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700">
                  {editError}
                </div>
              )}

              <div className="p-3 bg-slate-50 border border-slate-200 rounded flex justify-between">
                <span>
                  Facture :{' '}
                  <strong className="font-mono">
                    {editTarget.invoiceReference}
                  </strong>
                </span>
                <span>
                  Plafond sans trop-perçu :{' '}
                  <strong className="font-mono text-navy-900">
                    {formatMad(maxAllowedOnEdit)}
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Montant corrigé (MAD) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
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
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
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
                    value={editMethod}
                    onChange={(e) =>
                      setEditMethod(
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
                    value={editReference}
                    onChange={(e) => setEditReference(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Notes internes (non visibles client)
                </label>
                <input
                  type="text"
                  value={editObservation}
                  onChange={(e) => setEditObservation(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-red-700 mb-1">
                  Motif obligatoire de correction (piste d'audit) *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Ex : Rectification référence chèque ou montant encaissé"
                  className="w-full px-3 py-2 border border-red-200 rounded-md"
                />
              </div>

              {Number(editAmount) > maxAllowedOnEdit && (
                <label className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded cursor-pointer text-amber-900">
                  <input
                    type="checkbox"
                    checked={editOverpaymentConfirmed}
                    onChange={(e) =>
                      setEditOverpaymentConfirmed(e.target.checked)
                    }
                    className="mt-0.5"
                  />
                  <span>
                    Le montant dépasse le solde maximal autorisé (
                    {formatMad(maxAllowedOnEdit)}). Confirmer explicitement ce
                    trop-perçu.
                  </span>
                </label>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 rounded-md border border-slate-200 text-slate-700"
                >
                  Fermer
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-2 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {editSaving ? 'Mise à jour...' : 'Enregistrer la correction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Payment Audit History Modal */}
      {historyTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl max-h-[85vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  Piste d'audit — {historyTarget.receiptReference}
                </h4>
                <p className="text-xs text-slate-500">
                  Facture {historyTarget.invoiceReference} · {historyTarget.companyName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-3 text-xs">
              {historyLoading ? (
                <p className="text-slate-500">Chargement de l'historique...</p>
              ) : historyItems.length === 0 ? (
                <p className="text-slate-500">Aucun événement enregistré.</p>
              ) : (
                historyItems.map((h) => (
                  <div
                    key={h.id}
                    className="border border-slate-200 rounded-md p-3.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`font-semibold ${
                          h.action === 'VOID'
                            ? 'text-red-700'
                            : h.action === 'UPDATE'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {h.action === 'CREATE'
                          ? 'Enregistrement initial'
                          : h.action === 'UPDATE'
                            ? 'Correction administrateur'
                            : 'Annulation'}
                      </span>
                      <span className="font-mono text-slate-500">
                        {formatDateTimeCasablanca(h.createdAt)} · {h.actorLabel}
                      </span>
                    </div>
                    <p className="font-mono text-slate-800">
                      Montant : <strong>{formatMad(h.amount)}</strong> · Date :{' '}
                      {formatDateCasablanca(h.paymentDate)} · {h.paymentMethod}
                      {h.paymentReference ? ` · Réf. ${h.paymentReference}` : ''}
                    </p>
                    {h.reason && (
                      <p className="text-slate-600">
                        Motif : <strong>{h.reason}</strong>
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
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
            {voidError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700">
                {voidError}
              </div>
            )}
            <p className="text-slate-600">
              Cette opération annulera l'encaissement de{' '}
              <strong className="font-mono">{formatMad(voidTarget.amount)}</strong>{' '}
              et recalculera automatiquement le solde et le statut de la facture{' '}
              {voidTarget.invoiceReference}.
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
                disabled={voidSaving}
                className="px-4 py-2 rounded bg-red-700 text-white hover:bg-red-800 disabled:opacity-60"
              >
                {voidSaving ? 'Annulation...' : "Confirmer l'annulation"}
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
