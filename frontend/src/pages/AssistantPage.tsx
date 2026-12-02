import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Save,
  SlidersHorizontal,
} from 'lucide-react';
import { ApiError, apiRequest } from '../services/api';
import { AiChatWorkspace } from '../components/AiChatWorkspace';
import { StatCard } from '../components/StatCard';

interface AdminAiSettingsResponse {
  settings: {
    clientAccessEnabled: boolean;
    maxMessagesPerUser: number;
    maxMessageLength: number;
    dailyUsageLimit: number;
    enableWebSearch: boolean;
    updatedAt: string;
  };
  apiKeyConfigured: boolean;
  modelName: string;
  modelValid: boolean;
  globalUsage: {
    totalRequestsAllTime: number;
    totalRequestsToday: number;
    adminRequestsAllTime: number;
    clientRequestsAllTime: number;
    documentAnalysesAllTime: number;
    activeUsersToday: number;
  };
}

export function AssistantPage() {
  const [tab, setTab] = useState<'chat' | 'config'>('chat');
  const [adminData, setAdminData] = useState<AdminAiSettingsResponse | null>(
    null
  );
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable form states
  const [clientAccessEnabled, setClientAccessEnabled] = useState(false);
  const [maxMessagesPerUser, setMaxMessagesPerUser] = useState(100);
  const [maxMessageLength, setMaxMessageLength] = useState(4000);
  const [dailyUsageLimit, setDailyUsageLimit] = useState(30);
  const [enableWebSearch, setEnableWebSearch] = useState(true);

  const loadAdminSettings = useCallback(async () => {
    setLoadingConfig(true);
    setError(null);
    try {
      const res = await apiRequest<AdminAiSettingsResponse>(
        '/api/admin/ai/settings'
      );
      setAdminData(res);
      setClientAccessEnabled(res.settings.clientAccessEnabled);
      setMaxMessagesPerUser(res.settings.maxMessagesPerUser);
      setMaxMessageLength(res.settings.maxMessageLength);
      setDailyUsageLimit(res.settings.dailyUsageLimit);
      setEnableWebSearch(res.settings.enableWebSearch);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Impossible de charger la configuration de l'assistant IA."
      );
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'config') {
      void loadAdminSettings();
    }
  }, [tab, loadAdminSettings]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await apiRequest<{
        settings: AdminAiSettingsResponse['settings'];
      }>('/api/admin/ai/settings', {
        method: 'PUT',
        body: JSON.stringify({
          clientAccessEnabled,
          maxMessagesPerUser,
          maxMessageLength,
          dailyUsageLimit,
          enableWebSearch,
        }),
      });
      setAdminData((prev) =>
        prev ? { ...prev, settings: res.settings } : prev
      );
      setSaveMessage(
        "Configuration de l'assistant IA enregistrée avec succès."
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de sauvegarder la configuration.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Assistant Comptable IA
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Expertise comptable PCM, fiscalité marocaine (CGI), CNSS et analyse
            de justificatifs
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200 max-w-full overflow-x-auto no-scrollbar self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setTab('chat')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              tab === 'chat'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Bot className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Discussion & Analyse</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('config')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              tab === 'config'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Configuration & Quotas</span>
          </button>
        </div>
      </div>

      {tab === 'chat' ? (
        <AiChatWorkspace role="ADMIN" />
      ) : (
        <div className="space-y-6">
          {loadingConfig && !adminData ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-xs text-slate-500">
              Chargement de la configuration IA...
            </div>
          ) : (
            <>
              {adminData && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <StatCard
                    label="Requêtes aujourd'hui"
                    value={adminData.globalUsage.totalRequestsToday}
                    detail={`${adminData.globalUsage.activeUsersToday} utilisateur(s) actif(s)`}
                    tone="gold"
                  />
                  <StatCard
                    label="Total des échanges"
                    value={adminData.globalUsage.totalRequestsAllTime}
                    detail={`${adminData.globalUsage.adminRequestsAllTime} cabinet · ${adminData.globalUsage.clientRequestsAllTime} clients`}
                  />
                  <StatCard
                    label="Documents analysés"
                    value={adminData.globalUsage.documentAnalysesAllTime}
                    detail="Analyses PDF & images avec consentement"
                  />
                  <StatCard
                    label="Accès clients"
                    value={clientAccessEnabled ? 'Activé' : 'Désactivé'}
                    detail={`Modèle : ${adminData.modelName}`}
                  />
                </div>
              )}

              {/* Server Environment Status (Read-only, never collects keys in UI) */}
              {adminData && (
                <div
                  className={`rounded-lg border p-4 flex items-start gap-3 text-xs ${
                    adminData.apiKeyConfigured && adminData.modelValid
                      ? 'bg-white border-slate-200 text-slate-800'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {adminData.apiKeyConfigured && adminData.modelValid ? (
                    <CheckCircle2
                      className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="h-4 w-4 text-amber-700 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  )}
                  <div className="space-y-1">
                    <p className="font-semibold">
                      État du moteur Gemini (serveur uniquement)
                    </p>
                    <p className="text-slate-600">
                      Clé API serveur (GEMINI_API_KEY) :{' '}
                      <strong className="text-slate-900">
                        {adminData.apiKeyConfigured
                          ? 'Configurée et protégée côté serveur'
                          : 'Non configurée — définissez GEMINI_API_KEY dans les secrets serveur (Settings > Secrets)'}
                      </strong>
                      {' · '}
                      Modèle configuré (GEMINI_MODEL) :{' '}
                      <span className="font-mono text-slate-900">
                        {adminData.modelName}
                      </span>
                    </p>
                  </div>
                </div>
              )}

              {error && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-xs text-red-800">
                  {error}
                </div>
              )}

              {saveMessage && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 text-xs text-emerald-900">
                  {saveMessage}
                </div>
              )}

              <form
                onSubmit={handleSaveSettings}
                className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-6 max-w-3xl"
              >
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Paramètres d'accès et limites d'utilisation
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Les conversations des entreprises clientes restent
                    strictement privées et isolées par société.
                  </p>
                </div>

                <div className="space-y-4">
                  <label className="flex items-start gap-3 p-3.5 rounded-md border border-slate-200 bg-slate-50/60 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clientAccessEnabled}
                      onChange={(e) => setClientAccessEnabled(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300"
                    />
                    <div className="text-xs">
                      <span className="font-semibold text-slate-900 block">
                        Activer l'Assistant IA pour les comptes entreprises
                        clients
                      </span>
                      <span className="text-slate-600">
                        Lorsque désactivé, seul l'administrateur du cabinet peut
                        utiliser l'assistant comptable IA.
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 p-3.5 rounded-md border border-slate-200 bg-slate-50/60 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enableWebSearch}
                      onChange={(e) => setEnableWebSearch(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300"
                    />
                    <div className="text-xs">
                      <span className="font-semibold text-slate-900 block">
                        Activer la recherche web officielle (DGI / CNSS / MEF)
                      </span>
                      <span className="text-slate-600">
                        Permet à Gemini d'effectuer une vérification web sur les
                        textes fiscaux et barèmes marocains lorsqu'elle est
                        disponible.
                      </span>
                    </div>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <label className="block space-y-1.5">
                    <span className="font-medium text-slate-700">
                      Limite quotidienne / utilisateur
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      required
                      value={dailyUsageLimit}
                      onChange={(e) =>
                        setDailyUsageLimit(Number(e.target.value))
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-500 block">
                      Requêtes max par jour (Africa/Casablanca)
                    </span>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="font-medium text-slate-700">
                      Quota total / utilisateur
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      required
                      value={maxMessagesPerUser}
                      onChange={(e) =>
                        setMaxMessagesPerUser(Number(e.target.value))
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-500 block">
                      Messages cumulés maximum par compte
                    </span>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="font-medium text-slate-700">
                      Longueur max. d'un message
                    </span>
                    <input
                      type="number"
                      min={100}
                      max={20000}
                      required
                      value={maxMessageLength}
                      onChange={(e) =>
                        setMaxMessageLength(Number(e.target.value))
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                    />
                    <span className="text-[11px] text-slate-500 block">
                      Caractères autorisés (100 à 20 000)
                    </span>
                  </label>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {saving
                        ? 'Enregistrement...'
                        : 'Enregistrer la configuration'}
                    </span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}
