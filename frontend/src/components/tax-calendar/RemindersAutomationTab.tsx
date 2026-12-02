import { useCallback, useEffect, useState } from 'react';
import { Play, CheckCircle2, RotateCcw, Save } from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import {
  formatDateCasablanca,
  formatDateTimeCasablanca,
} from '../../utils/format';
import type { TaxReminderLog, TaxReminderSetting } from './types';

export function RemindersAutomationTab({
  onNotify,
  onAutomationRan,
}: {
  onNotify: (type: 'success' | 'error', message: string) => void;
  onAutomationRan?: () => void;
}) {
  const [settings, setSettings] = useState<TaxReminderSetting[]>([]);
  const [logs, setLogs] = useState<TaxReminderLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [treatedFilter, setTreatedFilter] = useState<
    'ALL' | 'UNTREATED' | 'TREATED'
  >('ALL');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, logsRes] = await Promise.all([
        apiRequest<{ items: TaxReminderSetting[] }>(
          '/api/admin/deadlines/reminder-settings'
        ),
        apiRequest<{ items: TaxReminderLog[] }>(
          `/api/admin/deadlines/reminder-logs?isTreated=${treatedFilter}`
        ),
      ]);
      setSettings(settingsRes.items);
      setLogs(logsRes.items);
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les règles de rappel.'
      );
    } finally {
      setLoading(false);
    }
  }, [treatedFilter, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleRuleChange = (
    ruleKey: string,
    patch: Partial<TaxReminderSetting>
  ) => {
    setSettings((prev) =>
      prev.map((s) => (s.ruleKey === ruleKey ? { ...s, ...patch } : s))
    );
  };

  const saveRule = async (rule: TaxReminderSetting) => {
    setSavingKey(rule.ruleKey);
    try {
      await apiRequest(
        `/api/admin/deadlines/reminder-settings/${rule.ruleKey}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            label: rule.label,
            enabled: rule.enabled,
            offsetDays: rule.offsetDays,
            channelInternal: rule.channelInternal,
            channelEmailPrepared: rule.channelEmailPrepared,
            channelWhatsappPrepared: rule.channelWhatsappPrepared,
          }),
        }
      );
      onNotify('success', `Règle « ${rule.label} » enregistrée.`);
      void loadData();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de la sauvegarde de la règle.'
      );
    } finally {
      setSavingKey(null);
    }
  };

  const handleRunAutomation = async () => {
    setRunning(true);
    try {
      const res = await apiRequest<{
        summary: {
          referenceDate: string;
          overdueTransitioned: number;
          remindersCreated: number;
          notificationsCreated: number;
        };
      }>('/api/admin/deadlines/reminders/run', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify(
        'success',
        `Exécution (${res.summary.referenceDate}) : ${res.summary.overdueTransitioned} passage(s) en retard, ${res.summary.remindersCreated} rappel(s) généré(s).`
      );
      void loadData();
      onAutomationRan?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible d’exécuter le moteur de rappels.'
      );
    } finally {
      setRunning(false);
    }
  };

  const handleToggleTreated = async (log: TaxReminderLog) => {
    try {
      await apiRequest(`/api/admin/deadlines/reminder-logs/${log.id}/treat`, {
        method: 'PATCH',
        body: JSON.stringify({ isTreated: !log.isTreated }),
      });
      void loadData();
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : 'Impossible de mettre à jour ce rappel.'
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Moteur automatique de rappels fiscaux
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Évaluation quotidienne (Africa/Casablanca) · Sans doublon · Les
            canaux Email et WhatsApp restent désactivés tant qu’aucun
            fournisseur externe n’est configuré.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunAutomation}
          disabled={running}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap self-start sm:self-auto disabled:opacity-60"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            {running ? 'Vérification...' : 'Exécuter la vérification'}
          </span>
        </button>
      </div>

      {/* Rules Config */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70">
          <h4 className="text-xs font-semibold text-slate-900">
            Règles de déclenchement configurables
          </h4>
        </div>
        {loading && settings.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            Chargement des règles...
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {settings.map((rule) => (
              <div
                key={rule.ruleKey}
                className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
              >
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    aria-label={`Activer ${rule.label}`}
                    onChange={(e) =>
                      handleRuleChange(rule.ruleKey, {
                        enabled: e.target.checked,
                      })
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <p className="font-semibold text-slate-900">{rule.label}</p>
                    <p className="text-slate-500 font-mono mt-0.5">
                      Code : {rule.ruleKey} · Décalage :{' '}
                      {rule.offsetDays > 0
                        ? `+${rule.offsetDays} j (après échéance)`
                        : rule.offsetDays === 0
                        ? '0 j (jour J)'
                        : `${rule.offsetDays} j`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-1.5 text-slate-700">
                    <span>Décalage (j)</span>
                    <input
                      type="number"
                      value={rule.offsetDays}
                      onChange={(e) =>
                        handleRuleChange(rule.ruleKey, {
                          offsetDays: Number(e.target.value),
                        })
                      }
                      className="w-16 px-2 py-1 text-xs font-mono border border-slate-200 rounded"
                    />
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.channelInternal}
                      onChange={(e) =>
                        handleRuleChange(rule.ruleKey, {
                          channelInternal: e.target.checked,
                        })
                      }
                    />
                    <span>Notification interne</span>
                  </label>

                  <label
                    className="inline-flex items-center gap-1.5 text-slate-500 cursor-pointer"
                    title="Architecture prête — fournisseur SMTP non configuré"
                  >
                    <input
                      type="checkbox"
                      checked={rule.channelEmailPrepared}
                      onChange={(e) =>
                        handleRuleChange(rule.ruleKey, {
                          channelEmailPrepared: e.target.checked,
                        })
                      }
                    />
                    <span>Email (préparé)</span>
                  </label>

                  <label
                    className="inline-flex items-center gap-1.5 text-slate-500 cursor-pointer"
                    title="Architecture prête — passerelle WhatsApp non configurée"
                  >
                    <input
                      type="checkbox"
                      checked={rule.channelWhatsappPrepared}
                      onChange={(e) =>
                        handleRuleChange(rule.ruleKey, {
                          channelWhatsappPrepared: e.target.checked,
                        })
                      }
                    />
                    <span>WhatsApp (préparé)</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => saveRule(rule)}
                    disabled={savingKey === rule.ruleKey}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-1 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded border border-slate-200 text-navy-900 hover:bg-slate-50 font-medium"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {savingKey === rule.ruleKey
                        ? 'Sauvegarde...'
                        : 'Enregistrer'}
                    </span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Reminder Logs */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <h4 className="text-xs font-semibold text-slate-900">
            Historique des rappels déclenchés
          </h4>
          <select
            value={treatedFilter}
            onChange={(e) =>
              setTreatedFilter(
                e.target.value as 'ALL' | 'UNTREATED' | 'TREATED'
              )
            }
            aria-label="Filtrer par traitement"
            className="px-2.5 py-1.5 sm:py-1 text-xs border border-slate-200 rounded bg-white text-slate-700"
          >
            <option value="ALL">Tous</option>
            <option value="UNTREATED">Non traités</option>
            <option value="TREATED">Traités</option>
          </select>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Aucun rappel enregistré pour le moment.
          </div>
        ) : (
          <>
            {/* Mobile cards (< md) */}
            <div className="md:hidden divide-y divide-slate-200">
              {logs.map((log) => (
                <div key={log.id} className="p-4 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono text-slate-700 font-medium">
                      {log.ruleKey}
                    </span>
                    {log.isTreated ? (
                      <span className="text-emerald-700 font-medium shrink-0">
                        Traité
                      </span>
                    ) : (
                      <span className="text-amber-700 font-medium shrink-0">
                        À traiter
                      </span>
                    )}
                  </div>
                  <p className="text-slate-800 break-words">{log.message}</p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-500">
                    <span>Décl. : {formatDateCasablanca(log.triggerDate)}</span>
                    <span>
                      Éch. : {formatDateCasablanca(log.dueDateSnapshot)}
                    </span>
                  </div>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => handleToggleTreated(log)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      {log.isTreated ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Rouvrir</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2
                            className="h-3.5 w-3.5 text-emerald-700"
                            aria-hidden="true"
                          />
                          <span>Marquer traité</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Date déclenchement</th>
                    <th className="py-3 px-4">Règle</th>
                    <th className="py-3 px-4">Message</th>
                    <th className="py-3 px-4">Échéance</th>
                    <th className="py-3 px-4">État</th>
                    <th className="py-3 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {logs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateCasablanca(log.triggerDate)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                        {log.ruleKey}
                      </td>
                      <td className="py-3 px-4 text-slate-800">{log.message}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateCasablanca(log.dueDateSnapshot)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {log.isTreated ? (
                          <span className="text-emerald-700 font-medium">
                            Traité{' '}
                            {log.treatedAt
                              ? `(${formatDateTimeCasablanca(log.treatedAt)})`
                              : ''}
                          </span>
                        ) : (
                          <span className="text-amber-700 font-medium">
                            À traiter
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleTreated(log)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          {log.isTreated ? (
                            <>
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              <span>Rouvrir</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2
                                className="h-3 w-3 text-emerald-700"
                                aria-hidden="true"
                              />
                              <span>Marquer traité</span>
                            </>
                          )}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
