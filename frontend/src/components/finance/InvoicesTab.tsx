import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Plus,
  Eye,
  Download,
  Copy,
  Edit3,
  XCircle,
  Printer,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import { StatusText } from '../StatusBadge';
import type {
  ClientFeeDto,
  FinancialCompanyOption,
  InvoiceDto,
  InvoiceItemDto,
} from '../../types/finance';
import { formatDateCasablanca, formatMad } from '../../utils/format';

export function InvoicesTab({
  companies,
  onQuickRecordPayment,
}: {
  companies: FinancialCompanyOption[];
  onQuickRecordPayment: (invoice: InvoiceDto) => void;
}) {
  const [invoices, setInvoices] = useState<InvoiceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [companyFilter, setCompanyFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceDto | null>(null);
  const [previewInvoice, setPreviewInvoice] = useState<{
    id: number;
    reference: string;
  } | null>(null);

  // Create / Edit modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<InvoiceDto | null>(null);
  const [companyId, setCompanyId] = useState('');
  const [companyFees, setCompanyFees] = useState<ClientFeeDto[]>([]);
  const [issueStatus, setIssueStatus] = useState<'Brouillon' | 'Émise' | 'Envoyée'>('Émise');
  const [issueDate, setIssueDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [dueDate, setDueDate] = useState('');
  const [discountPercent, setDiscountPercent] = useState('0');
  const [additionalFees, setAdditionalFees] = useState('0');
  const [additionalFeesLabel, setAdditionalFeesLabel] = useState('');
  const [additionalFeesTvaRate, setAdditionalFeesTvaRate] = useState('20');
  const [additionalFeesIsTvaExempt, setAdditionalFeesIsTvaExempt] = useState(false);
  const [paymentTerms, setPaymentTerms] = useState('');
  const [observations, setObservations] = useState('');
  const [internalNotes, setInternalNotes] = useState('');
  const [editReason, setEditReason] = useState('');
  const [items, setItems] = useState<InvoiceItemDto[]>([
    {
      label: '',
      description: '',
      quantity: 1,
      unitLabel: 'Forfait',
      unitPrice: 0,
      discountPercent: 0,
      tvaRate: 20,
      isTvaExempt: false,
    },
  ]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Cancellation modal
  const [cancelTarget, setCancelTarget] = useState<InvoiceDto | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const loadInvoices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (companyFilter !== 'ALL') qs.set('companyId', companyFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ items: InvoiceDto[] }>(
        `/api/admin/finance/invoices?${qs.toString()}`
      );
      setInvoices(res.items);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les factures.'
      );
    } finally {
      setLoading(false);
    }
  }, [companyFilter, statusFilter, search]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  useEffect(() => {
    if (!editorOpen || !companyId) return;
    apiRequest<{ items: ClientFeeDto[] }>(
      `/api/admin/finance/fees?companyId=${companyId}&activeOnly=true`
    )
      .then((res) => setCompanyFees(res.items))
      .catch(() => setCompanyFees([]));
  }, [editorOpen, companyId]);

  const openInvoiceDetail = async (id: number) => {
    try {
      const res = await apiRequest<{ invoice: InvoiceDto }>(
        `/api/admin/finance/invoices/${id}`
      );
      setSelectedInvoice(res.invoice);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger la facture.'
      );
    }
  };

  const openCreateModal = () => {
    setEditingInvoice(null);
    setCompanyId(companies[0] ? String(companies[0].id) : '');
    setIssueStatus('Émise');
    setIssueDate(new Date().toISOString().slice(0, 10));
    setDueDate('');
    setDiscountPercent('0');
    setAdditionalFees('0');
    setAdditionalFeesLabel('');
    setAdditionalFeesTvaRate('20');
    setAdditionalFeesIsTvaExempt(false);
    setPaymentTerms('');
    setObservations('');
    setInternalNotes('');
    setEditReason('');
    setItems([
      {
        label: '',
        description: '',
        quantity: 1,
        unitLabel: 'Forfait',
        unitPrice: 0,
        discountPercent: 0,
        tvaRate: 20,
        isTvaExempt: false,
      },
    ]);
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditModal = async (inv: InvoiceDto) => {
    try {
      const res = await apiRequest<{ invoice: InvoiceDto }>(
        `/api/admin/finance/invoices/${inv.id}`
      );
      const full = res.invoice;
      setEditingInvoice(full);
      setCompanyId(String(full.companyId));
      setIssueDate(full.issueDate);
      setDueDate(full.dueDate || '');
      setDiscountPercent(String(full.discountPercent));
      setAdditionalFees(String(full.additionalFees));
      setAdditionalFeesLabel(full.additionalFeesLabel || '');
      setAdditionalFeesTvaRate(String(full.additionalFeesTvaRate));
      setAdditionalFeesIsTvaExempt(full.additionalFeesIsTvaExempt);
      setPaymentTerms(full.paymentTerms || '');
      setObservations(full.observations || '');
      setInternalNotes(full.internalNotes || '');
      setEditReason('');
      setItems(
        (full.items || []).map((it) => ({
          feeId: it.feeId,
          label: it.label,
          description: it.description || '',
          quantity: it.quantity,
          unitLabel: it.unitLabel,
          unitPrice: it.unitPrice,
          discountPercent: it.discountPercent,
          tvaRate: it.tvaRate,
          isTvaExempt: it.isTvaExempt,
        }))
      );
      setFormError(null);
      setEditorOpen(true);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger la facture à modifier.'
      );
    }
  };

  const addFeeAsLine = (fee: ClientFeeDto) => {
    setItems((prev) => [
      ...prev.filter((l) => l.label.trim().length > 0),
      {
        feeId: fee.id,
        label: fee.label,
        description: fee.description || '',
        quantity: 1,
        unitLabel: 'Forfait',
        unitPrice: fee.amountHt,
        discountPercent: 0,
        tvaRate: fee.tvaRate,
        isTvaExempt: fee.isTvaExempt,
      },
    ]);
  };

  const handleSaveInvoice = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const payloadItems = items.map((it) => ({
        feeId: it.feeId || null,
        label: it.label,
        description: it.description || null,
        quantity: Number(it.quantity),
        unitLabel: it.unitLabel || 'Forfait',
        unitPrice: Number(it.unitPrice),
        discountPercent: Number(it.discountPercent || 0),
        tvaRate: it.isTvaExempt ? 0 : Number(it.tvaRate || 20),
        isTvaExempt: Boolean(it.isTvaExempt),
      }));

      if (editingInvoice) {
        const res = await apiRequest<{ invoice: InvoiceDto }>(
          `/api/admin/finance/invoices/${editingInvoice.id}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              issueDate,
              dueDate: dueDate || null,
              discountPercent: Number(discountPercent || 0),
              additionalFees: Number(additionalFees || 0),
              additionalFeesLabel: additionalFeesLabel || null,
              additionalFeesTvaRate: additionalFeesIsTvaExempt
                ? 0
                : Number(additionalFeesTvaRate || 20),
              additionalFeesIsTvaExempt,
              paymentTerms: paymentTerms || null,
              observations: observations || null,
              internalNotes: internalNotes || null,
              editReason: editReason || null,
              items: payloadItems,
            }),
          }
        );
        if (selectedInvoice?.id === editingInvoice.id) {
          setSelectedInvoice(res.invoice);
        }
      } else {
        await apiRequest('/api/admin/finance/invoices', {
          method: 'POST',
          body: JSON.stringify({
            companyId: Number(companyId),
            status: issueStatus,
            issueDate,
            dueDate: dueDate || null,
            discountPercent: Number(discountPercent || 0),
            additionalFees: Number(additionalFees || 0),
            additionalFeesLabel: additionalFeesLabel || null,
            additionalFeesTvaRate: additionalFeesIsTvaExempt
              ? 0
              : Number(additionalFeesTvaRate || 20),
            additionalFeesIsTvaExempt,
            paymentTerms: paymentTerms || null,
            observations: observations || null,
            internalNotes: internalNotes || null,
            items: payloadItems,
          }),
        });
      }
      setEditorOpen(false);
      await loadInvoices();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Erreur lors de la sauvegarde.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (inv: InvoiceDto) => {
    try {
      await apiRequest(`/api/admin/finance/invoices/${inv.id}/duplicate`, {
        method: 'POST',
      });
      await loadInvoices();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Erreur lors de la duplication.'
      );
    }
  };

  const handleChangeStatus = async (
    inv: InvoiceDto,
    nextStatus: 'Émise' | 'Envoyée'
  ) => {
    try {
      const res = await apiRequest<{ invoice: InvoiceDto }>(
        `/api/admin/finance/invoices/${inv.id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        }
      );
      if (selectedInvoice?.id === inv.id) {
        setSelectedInvoice(res.invoice);
      }
      await loadInvoices();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Erreur changement de statut.'
      );
    }
  };

  const handleCancelInvoice = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    try {
      const res = await apiRequest<{ invoice: InvoiceDto }>(
        `/api/admin/finance/invoices/${cancelTarget.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: cancelReason }),
        }
      );
      if (selectedInvoice?.id === cancelTarget.id) {
        setSelectedInvoice(res.invoice);
      }
      setCancelTarget(null);
      setCancelReason('');
      await loadInvoices();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible d’annuler cette facture.'
      );
    }
  };

  if (selectedInvoice) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 print:hidden">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSelectedInvoice(null)}
              className="px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              Retour aux factures
            </button>
            <div>
              <div className="flex items-center gap-2 text-xs">
                <span className="font-mono font-semibold text-navy-900">
                  {selectedInvoice.reference}
                </span>
                <span>·</span>
                <StatusText status={selectedInvoice.status} />
              </div>
              <h3 className="text-base font-semibold text-slate-900">
                {selectedInvoice.companyName}
              </h3>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedInvoice.status === 'Brouillon' && (
              <button
                type="button"
                onClick={() => handleChangeStatus(selectedInvoice, 'Émise')}
                className="px-3 py-2 rounded-md text-xs font-medium border border-gold-500/60 text-navy-900 bg-gold-50 hover:bg-gold-100"
              >
                Émettre la facture
              </button>
            )}
            {selectedInvoice.status !== 'Brouillon' &&
              selectedInvoice.status !== 'Annulée' &&
              selectedInvoice.status !== 'Payée' && (
                <button
                  type="button"
                  onClick={() => onQuickRecordPayment(selectedInvoice)}
                  className="px-3 py-2 rounded-md text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800"
                >
                  Enregistrer un paiement
                </button>
              )}
            {selectedInvoice.status !== 'Annulée' &&
              selectedInvoice.status !== 'Payée' && (
                <button
                  type="button"
                  onClick={() => openEditModal(selectedInvoice)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Modifier</span>
                </button>
              )}
            <button
              type="button"
              onClick={() =>
                setPreviewInvoice({
                  id: selectedInvoice.id,
                  reference: selectedInvoice.reference,
                })
              }
              className="inline-flex items-center gap-1 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Aperçu PDF</span>
            </button>
            <a
              href={`/api/admin/finance/invoices/${selectedInvoice.id}/pdf`}
              download={`${selectedInvoice.reference}.pdf`}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Télécharger PDF</span>
            </a>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-md text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Imprimer</span>
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-6 grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <p className="text-slate-500">Date d'émission</p>
            <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {formatDateCasablanca(selectedInvoice.issueDate)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Date d'échéance</p>
            <p className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {formatDateCasablanca(selectedInvoice.dueDate)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Total TTC / Payé</p>
            <p className="mt-1 font-mono tabular-nums font-semibold text-navy-900">
              {formatMad(selectedInvoice.totalTtc)} · Payé :{' '}
              {formatMad(selectedInvoice.amountPaid)}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    selectedInvoice.paymentProgressPercent === 100
                      ? 'bg-emerald-600'
                      : 'bg-navy-900'
                  }`}
                  style={{ width: `${selectedInvoice.paymentProgressPercent}%` }}
                />
              </div>
              <span className="font-mono text-slate-600">
                {selectedInvoice.paymentProgressPercent}%
              </span>
            </div>
          </div>
          <div>
            <p className="text-slate-500">Reste à payer</p>
            <p className="mt-1 font-mono tabular-nums font-semibold text-base text-gold-600">
              {formatMad(selectedInvoice.remainingBalance)}
            </p>
            <p className="mt-1">
              <StatusText status={selectedInvoice.paymentStatus} />
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="py-3 px-5">Désignation</th>
                <th className="py-3 px-4 text-right">Qté</th>
                <th className="py-3 px-4 text-right">P.U. HT</th>
                <th className="py-3 px-4 text-right">Remise</th>
                <th className="py-3 px-4 text-right">TVA</th>
                <th className="py-3 px-5 text-right">Total HT</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(selectedInvoice.items || []).map((it, i) => (
                <tr key={it.id || i}>
                  <td className="py-3 px-5">
                    <p className="font-semibold text-slate-900">{it.label}</p>
                    {it.description && (
                      <p className="text-slate-500 mt-0.5">{it.description}</p>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {it.quantity} {it.unitLabel}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {formatMad(it.unitPrice)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {it.discountPercent > 0 ? `${it.discountPercent}%` : '—'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {it.isTvaExempt ? 'Exonéré' : `${it.tvaRate}%`}
                  </td>
                  <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold">
                    {formatMad(it.lineHt || 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Payments & History */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h4 className="font-semibold text-slate-900">Paiements liés</h4>
            {(selectedInvoice.payments || []).length === 0 ? (
              <p className="text-slate-500">Aucun paiement enregistré.</p>
            ) : (
              <div className="space-y-2">
                {selectedInvoice.payments!.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between border border-slate-100 rounded p-2.5"
                  >
                    <div>
                      <p className="font-mono font-semibold text-slate-900">
                        {p.receiptReference}{' '}
                        {p.isVoided ? '(Annulé)' : `· ${p.paymentMethod}`}
                      </p>
                      <p className="text-slate-500">
                        {formatDateCasablanca(p.paymentDate)}
                        {p.paymentReference ? ` · Réf. ${p.paymentReference}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono tabular-nums font-semibold text-navy-900">
                        {formatMad(p.amount)}
                      </span>
                      {!p.isVoided && (
                        <a
                          href={`/api/admin/finance/payments/${p.id}/receipt-pdf`}
                          className="text-navy-900 hover:underline"
                        >
                          Reçu PDF
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h4 className="font-semibold text-slate-900">
              Traçabilité et historique
            </h4>
            {(selectedInvoice.history || []).map((h) => (
              <div key={h.id} className="border-b border-slate-100 pb-2">
                <p className="font-medium text-slate-800">{h.summary}</p>
                <p className="text-slate-400 font-mono">
                  {h.createdAt} · {h.actorLabel}
                </p>
              </div>
            ))}
          </div>
        </div>

        <DocumentPreviewModal
          open={Boolean(previewInvoice)}
          title={previewInvoice ? `Facture ${previewInvoice.reference}` : ''}
          filename={previewInvoice ? `${previewInvoice.reference}.pdf` : ''}
          mimeType="application/pdf"
          downloadUrl={
            previewInvoice
              ? `/api/admin/finance/invoices/${previewInvoice.id}/pdf`
              : ''
          }
          onClose={() => setPreviewInvoice(null)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Facturation clients
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Numérotation séquentielle automatique, TVA configurable, suivi des règlements
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 self-start sm:self-auto"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Nouvelle facture</span>
        </button>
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
          {[
            'Brouillon',
            'Émise',
            'Envoyée',
            'Partiellement payée',
            'Payée',
            'En retard',
            'Annulée',
          ].map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher n° facture ou client..."
          className="px-3 py-2 text-xs border border-slate-200 rounded-md"
        />
      </div>

      {error && (
        <div className="bg-white border border-red-200 rounded-lg p-4 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && invoices.length === 0 ? (
          <div className="p-8 text-xs text-slate-500">
            Chargement des factures...
          </div>
        ) : invoices.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Aucune facture trouvée pour les critères sélectionnés.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Numéro & Client</th>
                  <th className="py-3 px-4">Émission / Échéance</th>
                  <th className="py-3 px-4 text-right">Total TTC</th>
                  <th className="py-3 px-4 text-right">Payé</th>
                  <th className="py-3 px-4 text-right">Reste à payer</th>
                  <th className="py-3 px-4">Statut</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {invoices.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5">
                      <button
                        type="button"
                        onClick={() => openInvoiceDetail(inv.id)}
                        className="font-mono tabular-nums font-semibold text-navy-900 hover:underline"
                      >
                        {inv.reference}
                      </button>
                      <p className="text-slate-700 mt-0.5">{inv.companyName}</p>
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      <p>{formatDateCasablanca(inv.issueDate)}</p>
                      <p className="text-slate-400">
                        Éch. {formatDateCasablanca(inv.dueDate)}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                      {formatMad(inv.totalTtc)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                      {formatMad(inv.amountPaid)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-navy-900 whitespace-nowrap">
                      {formatMad(inv.remainingBalance)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <StatusText status={inv.status} />
                      {inv.status !== 'Brouillon' &&
                        inv.status !== 'Annulée' &&
                        inv.status !== inv.paymentStatus && (
                          <p className="mt-0.5 text-xs text-slate-500">
                            {inv.paymentStatus} ({inv.paymentProgressPercent}%)
                          </p>
                        )}
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openInvoiceDetail(inv.id)}
                          className="px-2 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          Détail
                        </button>
                        {inv.status !== 'Brouillon' &&
                          inv.status !== 'Annulée' &&
                          inv.status !== 'Payée' && (
                            <button
                              type="button"
                              onClick={() => onQuickRecordPayment(inv)}
                              className="px-2 py-1 rounded bg-emerald-700 text-white hover:bg-emerald-800"
                            >
                              Payer
                            </button>
                          )}
                        <button
                          type="button"
                          onClick={() => handleDuplicate(inv)}
                          title="Dupliquer"
                          className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <a
                          href={`/api/admin/finance/invoices/${inv.id}/pdf`}
                          title="Télécharger PDF"
                          className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                        {inv.status !== 'Annulée' && inv.amountPaid === 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCancelTarget(inv);
                              setCancelReason('');
                            }}
                            title="Annuler la facture"
                            className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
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

      {/* Invoice Create / Edit Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-4xl max-h-[92vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-900">
                {editingInvoice
                  ? `Modifier facture ${editingInvoice.reference}`
                  : 'Créer une nouvelle facture'}
              </h4>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveInvoice} className="p-6 space-y-5 text-xs">
              {formError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-medium text-slate-700 mb-1">
                    Client *
                  </label>
                  <select
                    disabled={Boolean(editingInvoice)}
                    value={companyId}
                    onChange={(e) => setCompanyId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white disabled:bg-slate-50"
                  >
                    {companies.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.companyName} (IF {c.ifNumber})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date d'émission *
                  </label>
                  <input
                    type="date"
                    required
                    value={issueDate}
                    onChange={(e) => setIssueDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Date d'échéance
                  </label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              {!editingInvoice && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Statut initial
                    </label>
                    <select
                      value={issueStatus}
                      onChange={(e) =>
                        setIssueStatus(
                          e.target.value as 'Brouillon' | 'Émise' | 'Envoyée'
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                    >
                      <option value="Émise">Émise</option>
                      <option value="Brouillon">Brouillon</option>
                      <option value="Envoyée">Envoyée</option>
                    </select>
                  </div>
                  {companyFees.length > 0 && (
                    <div>
                      <p className="font-medium text-slate-700 mb-1">
                        Importer un honoraire configuré :
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {companyFees.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => addFeeAsLine(f)}
                            className="px-2 py-1 rounded border border-gold-500/50 bg-gold-50 text-navy-900 hover:bg-gold-100"
                          >
                            + {f.label} ({formatMad(f.amountHt)})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {editingInvoice && editingInvoice.status !== 'Brouillon' && (
                <div>
                  <label className="block font-medium text-red-700 mb-1">
                    Motif obligatoire de modification après émission *
                  </label>
                  <input
                    type="text"
                    required
                    value={editReason}
                    onChange={(e) => setEditReason(e.target.value)}
                    placeholder="Expliquez la correction apportée à cette facture déjà émise..."
                    className="w-full px-3 py-2 border border-red-200 rounded-md"
                  />
                </div>
              )}

              {/* Invoice Lines */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">
                    Lignes de facture
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setItems((prev) => [
                        ...prev,
                        {
                          label: '',
                          description: '',
                          quantity: 1,
                          unitLabel: 'Forfait',
                          unitPrice: 0,
                          discountPercent: 0,
                          tvaRate: 20,
                          isTvaExempt: false,
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Ajouter une ligne</span>
                  </button>
                </div>

                {items.map((it, idx) => (
                  <div
                    key={idx}
                    className="border border-slate-200 rounded-md p-3 space-y-2 bg-slate-50/50"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <input
                        type="text"
                        required
                        placeholder="Libellé de la prestation *"
                        value={it.label}
                        onChange={(e) => {
                          const v = e.target.value;
                          setItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, label: v } : row
                            )
                          );
                        }}
                        className="sm:col-span-5 px-2.5 py-1.5 border border-slate-200 rounded bg-white"
                      />
                      <input
                        type="number"
                        required
                        min="0.01"
                        step="0.01"
                        placeholder="Qté"
                        value={it.quantity}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, quantity: v } : row
                            )
                          );
                        }}
                        className="sm:col-span-2 px-2.5 py-1.5 border border-slate-200 rounded bg-white font-mono"
                      />
                      <input
                        type="number"
                        required
                        min="0"
                        step="0.01"
                        placeholder="P.U. HT"
                        value={it.unitPrice}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, unitPrice: v } : row
                            )
                          );
                        }}
                        className="sm:col-span-2 px-2.5 py-1.5 border border-slate-200 rounded bg-white font-mono"
                      />
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        placeholder="TVA %"
                        disabled={it.isTvaExempt}
                        value={it.isTvaExempt ? 0 : it.tvaRate}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, tvaRate: v } : row
                            )
                          );
                        }}
                        className="sm:col-span-2 px-2.5 py-1.5 border border-slate-200 rounded bg-white font-mono disabled:bg-slate-100"
                      />
                      <div className="sm:col-span-1 flex items-center justify-end">
                        {items.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1.5 text-red-600 hover:bg-red-50 rounded"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-4">
                      <input
                        type="text"
                        placeholder="Description complémentaire"
                        value={it.description || ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          setItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, description: v } : row
                            )
                          );
                        }}
                        className="flex-1 min-w-[180px] px-2.5 py-1 border border-slate-200 rounded bg-white"
                      />
                      <label className="flex items-center gap-1.5">
                        <span>Remise (%) :</span>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          value={it.discountPercent}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, discountPercent: v } : row
                              )
                            );
                          }}
                          className="w-16 px-2 py-1 border border-slate-200 rounded bg-white font-mono"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={it.isTvaExempt}
                          onChange={(e) => {
                            const chk = e.target.checked;
                            setItems((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? { ...row, isTvaExempt: chk, tvaRate: chk ? 0 : 20 }
                                  : row
                              )
                            );
                          }}
                        />
                        <span>Exonéré TVA</span>
                      </label>
                    </div>
                  </div>
                ))}
              </div>

              {/* Global options */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Remise globale (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={discountPercent}
                    onChange={(e) => setDiscountPercent(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Frais additionnels (MAD)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={additionalFees}
                    onChange={(e) => setAdditionalFees(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Libellé frais add.
                  </label>
                  <input
                    type="text"
                    value={additionalFeesLabel}
                    onChange={(e) => setAdditionalFeesLabel(e.target.value)}
                    placeholder="Débours / Timbres..."
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div className="flex items-end gap-2 pb-1">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    disabled={additionalFeesIsTvaExempt}
                    value={additionalFeesIsTvaExempt ? '0' : additionalFeesTvaRate}
                    onChange={(e) => setAdditionalFeesTvaRate(e.target.value)}
                    className="w-20 px-2 py-2 border border-slate-200 rounded-md font-mono"
                  />
                  <label className="flex items-center gap-1.5 text-xs pb-2">
                    <input
                      type="checkbox"
                      checked={additionalFeesIsTvaExempt}
                      onChange={(e) =>
                        setAdditionalFeesIsTvaExempt(e.target.checked)
                      }
                    />
                    <span>Exonéré</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Modalités de paiement
                  </label>
                  <input
                    type="text"
                    value={paymentTerms}
                    onChange={(e) => setPaymentTerms(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Observations (visibles client)
                  </label>
                  <input
                    type="text"
                    value={observations}
                    onChange={(e) => setObservations(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Notes internes (cabinet)
                  </label>
                  <input
                    type="text"
                    value={internalNotes}
                    onChange={(e) => setInternalNotes(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="px-4 py-2 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50"
                >
                  Fermer
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {saving ? 'Enregistrement...' : 'Enregistrer la facture'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cancel Invoice Modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCancelInvoice}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-md p-6 space-y-4 text-xs"
          >
            <h4 className="text-sm font-semibold text-slate-900">
              Annuler la facture {cancelTarget.reference}
            </h4>
            <p className="text-slate-600">
              La facture restera conservée pour la piste d'audit avec le statut
              « Annulée ». Aucun paiement actif n'est enregistré dessus.
            </p>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Motif d'annulation *
              </label>
              <input
                type="text"
                required
                minLength={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Ex : Erreur de facturation remplacée par nouvelle facture"
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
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
    </div>
  );
}
