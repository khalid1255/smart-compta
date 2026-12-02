import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Save, Plus, Trash2 } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import type {
  ExpenseCategoryDto,
  FinancialSettingsDto,
} from '../../types/finance';

export function FinanceSettingsTab() {
  const [settings, setSettings] = useState<FinancialSettingsDto | null>(null);
  const [categories, setCategories] = useState<ExpenseCategoryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newCategoryName, setNewCategoryName] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        settings: FinancialSettingsDto;
        expenseCategories: ExpenseCategoryDto[];
      }>('/api/admin/finance/settings');
      setSettings(res.settings);
      setCategories(res.expenseCategories);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les paramètres financiers.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ settings: FinancialSettingsDto }>(
        '/api/admin/finance/settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            invoicePrefix: settings.invoicePrefix,
            invoiceNumberPadding: settings.invoiceNumberPadding,
            receiptPrefix: settings.receiptPrefix,
            feeReportPrefix: settings.feeReportPrefix,
            statementPrefix: settings.statementPrefix,
            bankName: settings.bankName,
            bankRib: settings.bankRib,
            bankIban: settings.bankIban,
            bankSwift: settings.bankSwift,
            defaultPaymentTerms: settings.defaultPaymentTerms,
            defaultPdfFooter: settings.defaultPdfFooter,
            showBankDetailsOnInvoice: settings.showBankDetailsOnInvoice,
            showHeaderOnPdf: settings.showHeaderOnPdf,
            currencyDisplay: settings.currencyDisplay,
            initialCashBalance: settings.initialCashBalance,
            allowOverpaymentWithConfirmation:
              settings.allowOverpaymentWithConfirmation,
          }),
        }
      );
      setSettings(res.settings);
      setMessage('Paramètres financiers enregistrés avec succès.');
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Erreur lors de la sauvegarde.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAddCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!newCategoryName.trim()) return;
    setError(null);
    try {
      await apiRequest('/api/admin/finance/expense-categories', {
        method: 'POST',
        body: JSON.stringify({ name: newCategoryName.trim() }),
      });
      setNewCategoryName('');
      await loadSettings();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de créer la catégorie.'
      );
    }
  };

  const handleDeleteCategory = async (id: number) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/finance/expense-categories/${id}`, {
        method: 'DELETE',
      });
      await loadSettings();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de supprimer la catégorie.'
      );
    }
  };

  if (loading || !settings) {
    return (
      <div className="p-8 text-xs text-slate-500">
        Chargement des paramètres financiers...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {message && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-800">
          {message}
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700">
          {error}
        </div>
      )}

      <form
        onSubmit={handleSaveSettings}
        className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5 text-xs"
      >
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Numérotation, coordonnées bancaires et PDF financiers
          </h3>
          <p className="text-slate-500 mt-0.5">
            Les informations d'identité du cabinet (nom, logo, IF, ICE, RC) sont partagées avec les paramètres généraux.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Préfixe factures
            </label>
            <input
              type="text"
              required
              value={settings.invoicePrefix}
              onChange={(e) =>
                setSettings({ ...settings, invoicePrefix: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Chiffres séquence
            </label>
            <input
              type="number"
              min={3}
              max={8}
              value={settings.invoiceNumberPadding}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  invoiceNumberPadding: Number(e.target.value),
                })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Préfixe reçus
            </label>
            <input
              type="text"
              required
              value={settings.receiptPrefix}
              onChange={(e) =>
                setSettings({ ...settings, receiptPrefix: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Préfixe honoraires
            </label>
            <input
              type="text"
              required
              value={settings.feeReportPrefix}
              onChange={(e) =>
                setSettings({ ...settings, feeReportPrefix: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Préfixe relevés
            </label>
            <input
              type="text"
              required
              value={settings.statementPrefix}
              onChange={(e) =>
                setSettings({ ...settings, statementPrefix: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Banque du cabinet (optionnel)
            </label>
            <input
              type="text"
              value={settings.bankName || ''}
              onChange={(e) =>
                setSettings({ ...settings, bankName: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              RIB (24 chiffres)
            </label>
            <input
              type="text"
              value={settings.bankRib || ''}
              onChange={(e) =>
                setSettings({ ...settings, bankRib: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              IBAN
            </label>
            <input
              type="text"
              value={settings.bankIban || ''}
              onChange={(e) =>
                setSettings({ ...settings, bankIban: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              SWIFT / BIC
            </label>
            <input
              type="text"
              value={settings.bankSwift || ''}
              onChange={(e) =>
                setSettings({ ...settings, bankSwift: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Solde initial de trésorerie (MAD)
            </label>
            <input
              type="number"
              step="0.01"
              value={settings.initialCashBalance}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  initialCashBalance: Number(e.target.value),
                })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Devise d'affichage
            </label>
            <input
              type="text"
              value={settings.currencyDisplay}
              onChange={(e) =>
                setSettings({ ...settings, currencyDisplay: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono"
            />
          </div>
          <div className="flex flex-col justify-end gap-1.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.showBankDetailsOnInvoice}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    showBankDetailsOnInvoice: e.target.checked,
                  })
                }
              />
              <span>Afficher RIB/IBAN sur les factures PDF</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowOverpaymentWithConfirmation}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    allowOverpaymentWithConfirmation: e.target.checked,
                  })
                }
              />
              <span>Autoriser le trop-perçu après confirmation explicite</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Modalités de paiement par défaut
            </label>
            <textarea
              rows={2}
              value={settings.defaultPaymentTerms || ''}
              onChange={(e) =>
                setSettings({ ...settings, defaultPaymentTerms: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Pied de page PDF personnalisé
            </label>
            <textarea
              rows={2}
              value={settings.defaultPdfFooter || ''}
              onChange={(e) =>
                setSettings({ ...settings, defaultPdfFooter: e.target.value })
              }
              className="w-full px-3 py-2 border border-slate-200 rounded-md"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-0 px-4 py-2 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Sauvegarde...' : 'Enregistrer les paramètres'}</span>
          </button>
        </div>
      </form>

      {/* Expense Categories */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-slate-900">
              Catégories de dépenses du cabinet
            </h4>
            <p className="text-slate-500 mt-0.5">
              12 catégories par défaut et catégories personnalisées
            </p>
          </div>
          <form onSubmit={handleAddCategory} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
            <input
              type="text"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="Nouvelle catégorie..."
              className="w-full sm:w-auto px-3 py-2 sm:py-1.5 border border-slate-200 rounded-md"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-md bg-navy-900 text-white hover:bg-navy-800 shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Ajouter</span>
            </button>
          </form>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {categories.map((c) => (
            <div
              key={c.id}
              className="flex items-center justify-between px-3 py-2 border border-slate-200 rounded bg-slate-50/50"
            >
              <div>
                <p className="font-medium text-slate-800">{c.name}</p>
                <p className="text-slate-400 font-mono">
                  {c.usageCount} dépense(s)
                </p>
              </div>
              {c.usageCount === 0 && (
                <button
                  type="button"
                  onClick={() => handleDeleteCategory(c.id)}
                  className="p-1 text-red-600 hover:bg-red-50 rounded"
                  title="Supprimer catégorie inutilisée"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
