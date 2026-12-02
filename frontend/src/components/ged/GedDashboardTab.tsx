import { useState } from 'react';
import { Eye, Download, RefreshCw, FolderOpen, ArrowRight } from 'lucide-react';
import { StatCard } from '../StatCard';
import { StatusText } from '../StatusBadge';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import type {
  CompanyGedSummaryDto,
  DocumentItemDto,
  DocumentTrackingDashboardDto,
} from '../../types/ged';
import { formatDateTimeCasablanca, formatFileSize } from '../../utils/format';

interface GedDashboardTabProps {
  dashboard: DocumentTrackingDashboardDto | null;
  loading: boolean;
  onRefresh: () => void;
  onOpenCompanyFolder: (companyId: number) => void;
  onOpenSubmissions: (statusFilter?: string) => void;
  onOpenRequests: (statusFilter?: string) => void;
}

export function GedDashboardTab({
  dashboard,
  loading,
  onRefresh,
  onOpenCompanyFolder,
  onOpenSubmissions,
  onOpenRequests,
}: GedDashboardTabProps) {
  const [selectedCompany, setSelectedCompany] =
    useState<CompanyGedSummaryDto | null>(null);
  const [previewDoc, setPreviewDoc] = useState<DocumentItemDto | null>(null);

  if (loading && !dashboard) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-xs text-slate-500">
        Chargement du tableau de suivi documentaire...
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-xs text-slate-500">
        Aucune donnée de suivi disponible.
      </div>
    );
  }

  const { kpis, recentDocuments, recentSubmissions, companySummaries } =
    dashboard;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Tableau de suivi documentaire du cabinet
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Pilotage des réceptions clients, contrôles en cours et demandes de
            pièces manquantes
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 w-full sm:w-auto"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Actualiser</span>
        </button>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Documents actifs"
          value={kpis.totalDocuments}
          detail={`${kpis.receivedTodayCount} déposé(s) aujourd'hui · ${kpis.archivedCount} archivé(s)`}
          tone="neutral"
        />
        <StatCard
          label="En attente de vérification"
          value={kpis.pendingVerificationCount}
          detail={`${kpis.validatedCount} validé(s) · ${kpis.refusedCount} refusé(s)`}
          tone={kpis.pendingVerificationCount > 0 ? 'warning' : 'success'}
        />
        <StatCard
          label="Documents à corriger"
          value={kpis.toCorrectCount}
          detail="Pièces renvoyées au client pour correction"
          tone={kpis.toCorrectCount > 0 ? 'gold' : 'neutral'}
        />
        <StatCard
          label="Demandes de pièces"
          value={kpis.pendingRequestsCount}
          detail={`${kpis.overdueRequestsCount} demande(s) en retard`}
          tone={kpis.overdueRequestsCount > 0 ? 'danger' : 'neutral'}
        />
      </div>

      {/* Quick Action Shortcuts */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <button
          type="button"
          onClick={() => onOpenSubmissions('Envoyé')}
          className="bg-white border border-slate-200 hover:border-navy-900/40 rounded-lg p-4 text-left flex items-center justify-between gap-4 transition-colors"
        >
          <div>
            <p className="text-xs font-semibold text-slate-900">
              File de vérification des transmissions clients
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Valider, refuser ou demander une correction sur les pièces
              déposées
            </p>
          </div>
          <ArrowRight className="h-4 w-4 text-navy-900 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => onOpenRequests('En retard')}
          className="bg-white border border-slate-200 hover:border-navy-900/40 rounded-lg p-4 text-left flex items-center justify-between gap-4 transition-colors"
        >
          <div>
            <p className="text-xs font-semibold text-slate-900">
              Suivi des demandes de documents manquants
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Relancer les pièces en retard et suivre les échéances demandées
            </p>
          </div>
          <ArrowRight className="h-4 w-4 text-navy-900 shrink-0" />
        </button>
      </div>

      {/* Per-Company Document Overview */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h4 className="text-sm font-semibold text-slate-900">
              Synthèse documentaire par entreprise
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Cliquez sur une entreprise pour afficher la répartition par
              catégorie et par année ou ouvrir son dossier numérique
            </p>
          </div>
        </div>
        {companySummaries.length === 0 ? (
          <div className="p-8 text-xs text-slate-500 text-center">
            Aucune entreprise active enregistrée.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {companySummaries.map((c) => {
                const isSelected = selectedCompany?.companyId === c.companyId;
                return (
                  <div
                    key={c.companyId}
                    onClick={() =>
                      setSelectedCompany(isSelected ? null : c)
                    }
                    className={`p-4 space-y-3 cursor-pointer transition-colors ${
                      isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">
                          {c.companyName}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                          IF {c.ifNumber}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenCompanyFolder(c.companyId);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded border border-slate-200 bg-white text-navy-900 hover:bg-slate-50 font-medium shrink-0"
                      >
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Ouvrir</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50/80 border border-slate-100 rounded-md p-2.5">
                      <div>
                        <span className="text-slate-500">Total docs : </span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">
                          {c.totalDocuments}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Vérification : </span>
                        <span className="font-mono tabular-nums font-semibold text-amber-700">
                          {c.pendingVerificationCount}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">À corriger : </span>
                        <span className="font-mono tabular-nums font-semibold text-slate-800">
                          {c.toCorrectCount}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Demandes : </span>
                        <span className="font-mono tabular-nums font-semibold text-slate-800">
                          {c.pendingRequestsCount}
                        </span>
                        {c.overdueRequestsCount > 0 && (
                          <span className="text-red-700 font-medium ml-1">
                            ({c.overdueRequestsCount} ret.)
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                      Dernière transmission :{' '}
                      {formatDateTimeCasablanca(c.lastTransmissionAt)}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Entreprise</th>
                    <th className="py-3 px-4 text-right">Total docs</th>
                    <th className="py-3 px-4 text-right">En vérification</th>
                    <th className="py-3 px-4 text-right">À corriger</th>
                    <th className="py-3 px-4 text-right">Demandes ouvertes</th>
                    <th className="py-3 px-4">Dernière transmission</th>
                    <th className="py-3 px-5 text-right">Dossier</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {companySummaries.map((c) => {
                    const isSelected = selectedCompany?.companyId === c.companyId;
                    return (
                      <tr
                        key={c.companyId}
                        onClick={() =>
                          setSelectedCompany(isSelected ? null : c)
                        }
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <td className="py-3 px-5">
                          <p className="font-semibold text-slate-900">
                            {c.companyName}
                          </p>
                          <p className="text-slate-500 font-mono tabular-nums">
                            IF {c.ifNumber}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                          {c.totalDocuments}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700 font-medium">
                          {c.pendingVerificationCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                          {c.toCorrectCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          <span className="text-slate-800">
                            {c.pendingRequestsCount}
                          </span>
                          {c.overdueRequestsCount > 0 && (
                            <span className="text-red-700 font-medium ml-1.5">
                              ({c.overdueRequestsCount} retard)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {formatDateTimeCasablanca(c.lastTransmissionAt)}
                        </td>
                        <td
                          className="py-3 px-5 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenCompanyFolder(c.companyId)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-200 text-navy-900 hover:bg-slate-50 font-medium"
                          >
                            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Ouvrir le dossier</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {selectedCompany && (
          <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
            <div>
              <h5 className="font-semibold text-slate-900 mb-2">
                Répartition par catégorie — {selectedCompany.companyName}
              </h5>
              {selectedCompany.byCategory.length === 0 ? (
                <p className="text-slate-500">Aucun document classé.</p>
              ) : (
                <div className="space-y-1.5">
                  {selectedCompany.byCategory.map((item) => (
                    <div
                      key={item.category}
                      className="flex items-center justify-between bg-white px-3 py-1.5 rounded border border-slate-200"
                    >
                      <span className="text-slate-700">{item.category}</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900">
                        {item.count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h5 className="font-semibold text-slate-900 mb-2">
                Répartition par exercice / année
              </h5>
              {selectedCompany.byYear.length === 0 ? (
                <p className="text-slate-500">Aucune année renseignée.</p>
              ) : (
                <div className="space-y-1.5">
                  {selectedCompany.byYear.map((item) => (
                    <div
                      key={item.year}
                      className="flex items-center justify-between bg-white px-3 py-1.5 rounded border border-slate-200"
                    >
                      <span className="font-mono tabular-nums text-slate-700">
                        Exercice {item.year}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900">
                        {item.count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Recent Submissions & Recent Documents */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-900">
              Dernières transmissions clients
            </h4>
            <button
              type="button"
              onClick={() => onOpenSubmissions('ALL')}
              className="text-xs font-medium text-navy-900 hover:underline py-1"
            >
              Tout voir
            </button>
          </div>
          {recentSubmissions.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">
              Aucune transmission client récente.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentSubmissions.slice(0, 6).map((sub) => (
                <div
                  key={sub.id}
                  className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {sub.title}
                    </p>
                    <p className="text-slate-500 truncate mt-0.5">
                      {sub.companyName} · {sub.category}
                      {sub.periodLabel ? ` · ${sub.periodLabel}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <StatusText status={sub.status} />
                    <p className="text-slate-400 font-mono tabular-nums mt-0.5">
                      {formatDateTimeCasablanca(sub.createdAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200">
            <h4 className="text-sm font-semibold text-slate-900">
              Derniers documents ajoutés
            </h4>
          </div>
          {recentDocuments.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">
              Aucun document récent.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentDocuments.slice(0, 6).map((doc) => (
                <div
                  key={doc.id}
                  className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {doc.title}
                    </p>
                    <p className="text-slate-500 truncate mt-0.5 font-mono tabular-nums">
                      {doc.companyName} · {doc.category} ·{' '}
                      {formatFileSize(doc.fileSize)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(doc)}
                      aria-label={`Aperçu ${doc.title}`}
                      className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] sm:min-h-0 sm:min-w-0 p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                    <a
                      href={`/api/admin/documents/${doc.id}/download`}
                      download={doc.originalFilename}
                      aria-label={`Télécharger ${doc.title}`}
                      className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] sm:min-h-0 sm:min-w-0 p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <DocumentPreviewModal
        open={Boolean(previewDoc)}
        title={previewDoc?.title || ''}
        filename={previewDoc?.originalFilename || ''}
        mimeType={previewDoc?.mimeType || ''}
        downloadUrl={
          previewDoc ? `/api/admin/documents/${previewDoc.id}/download` : ''
        }
        onClose={() => setPreviewDoc(null)}
      />
    </div>
  );
}
