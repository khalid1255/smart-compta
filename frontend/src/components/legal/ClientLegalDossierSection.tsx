import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Scale,
  Eye,
  Download,
  Search,
  FolderClosed,
  RefreshCw,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../services/api';
import { DocumentPreviewModal } from '../DocumentPreviewModal';
import {
  LEGAL_DOCUMENT_CATEGORIES,
  type ClientLegalDocumentDto,
  type ClientLegalDossierResponse,
} from '../../types/legalDossier';
import { formatDateCasablanca, formatFileSize } from '../../utils/format';

const SAFE_PREVIEW_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

function resolveClientPreviewMime(rawMime: string): string {
  const normalized = (rawMime || '').split(';')[0].trim().toLowerCase();
  if (normalized.startsWith('application/vnd.google-apps.')) {
    return 'application/pdf';
  }
  if (SAFE_PREVIEW_MIMES.has(normalized)) {
    return normalized;
  }
  return 'application/octet-stream';
}

function safeClientDownloadName(rawName: string): string {
  const clean = (rawName || '')
    .replace(/[\x00-\x1f\x7f/\\]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return clean || 'document';
}

export function ClientLegalDossierSection() {
  const [dossier, setDossier] = useState<ClientLegalDossierResponse | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [previewDoc, setPreviewDoc] = useState<ClientLegalDocumentDto | null>(
    null
  );

  const loadDossier = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiRequest<ClientLegalDossierResponse>(
        `/api/client/legal-dossier${suffix}`
      );
      setDossier(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger votre dossier juridique.'
      );
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, searchQuery]);

  useEffect(() => {
    void loadDossier();
  }, [loadDossier]);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSearchQuery(searchInput);
  };

  const categoriesToDisplay =
    categoryFilter === 'ALL'
      ? LEGAL_DOCUMENT_CATEGORIES
      : LEGAL_DOCUMENT_CATEGORIES.filter((c) => c === categoryFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-navy-900 text-gold-400 flex items-center justify-center shrink-0">
            <Scale className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-900">
                Dossier juridique
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                · {dossier?.stats.total ?? 0} document(s) · Lecture seule
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Actes constitutifs, RC, attestations et documents juridiques mis à
              disposition par votre cabinet comptable.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadDossier}
          disabled={loading}
          className="inline-flex items-center gap-2 min-h-[40px] sm:min-h-0 px-4 py-2 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 self-start sm:self-auto shrink-0"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Actualiser</span>
        </button>
      </div>

      {/* Search & Category Filter */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <form
          onSubmit={handleSearchSubmit}
          className="flex-1 flex items-center gap-2"
        >
          <div className="relative flex-1">
            <Search
              className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (e.target.value === '') setSearchQuery('');
              }}
              placeholder="Rechercher un statut, RC, ICE, PV, contrat..."
              aria-label="Rechercher dans mon dossier juridique"
              className="w-full pl-8 pr-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shrink-0"
          >
            Filtrer
          </button>
        </form>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filtrer par catégorie juridique"
          className="w-full sm:w-auto px-3 py-2 sm:py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20"
        >
          <option value="ALL">Toutes les catégories juridiques (7)</option>
          {LEGAL_DOCUMENT_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat} ({dossier?.stats.byCategory[cat] ?? 0})
            </option>
          ))}
        </select>
      </div>

      {/* Legal Categories & Documents */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-200">
        {loading && !dossier ? (
          <div className="p-6 text-xs text-slate-500">
            Chargement de votre dossier juridique...
          </div>
        ) : error ? (
          <div className="p-6 space-y-3 text-xs">
            <p className="text-red-700 font-medium">{error}</p>
            <button
              type="button"
              onClick={loadDossier}
              className="px-3.5 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
            >
              Réessayer
            </button>
          </div>
        ) : dossier && dossier.documents.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {searchQuery || categoryFilter !== 'ALL'
              ? 'Aucun document juridique ne correspond à vos critères de recherche.'
              : "Aucun document juridique n'est encore disponible pour votre société."}
          </div>
        ) : (
          categoriesToDisplay.map((category, index) => {
            const docs = dossier?.groupedByCategory[category] || [];
            return (
              <div key={category} className="p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono tabular-nums text-xs font-semibold text-gold-600 shrink-0">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <FolderClosed
                      className="h-4 w-4 text-navy-900 shrink-0"
                      aria-hidden="true"
                    />
                    <h3 className="text-xs font-semibold text-slate-900 truncate">
                      {category}
                    </h3>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                    {docs.length} pièce(s)
                  </span>
                </div>

                {docs.length === 0 ? (
                  <p className="text-xs text-slate-400 pl-0 sm:pl-7">
                    Aucun document classé dans cette catégorie.
                  </p>
                ) : (
                  <>
                    {/* Mobile Cards (< md) */}
                    <div className="md:hidden divide-y divide-slate-100 border border-slate-200 rounded-md bg-slate-50/40">
                      {docs.map((doc) => (
                        <div key={doc.id} className="p-3.5 space-y-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 break-words">
                              {doc.title}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 break-all">
                              {doc.filename}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                            <span className="font-mono tabular-nums">
                              {doc.fileSize !== null
                                ? formatFileSize(doc.fileSize)
                                : 'Document Google'}
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatDateCasablanca(
                                doc.modifiedAt || doc.lastSyncedAt
                              )}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Aperçu</span>
                            </button>
                            <a
                              href={`/api/client/legal-dossier/documents/${doc.id}/download`}
                              download={safeClientDownloadName(doc.filename)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
                            >
                              <Download
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>Télécharger</span>
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop Table (>= md) */}
                    <div className="hidden md:block overflow-x-auto pl-0 sm:pl-7">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                            <th className="py-2 pr-4">Document</th>
                            <th className="py-2 px-3">Taille</th>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 pl-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {docs.map((doc) => (
                            <tr key={doc.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 pr-4">
                                <p className="font-medium text-slate-900">
                                  {doc.title}
                                </p>
                                <p className="text-[11px] font-mono text-slate-500 truncate max-w-md">
                                  {doc.filename}
                                </p>
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {doc.fileSize !== null
                                  ? formatFileSize(doc.fileSize)
                                  : 'Document Google'}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {formatDateCasablanca(
                                  doc.modifiedAt || doc.lastSyncedAt
                                )}
                              </td>
                              <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setPreviewDoc(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50"
                                  >
                                    <Eye
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    <span>Aperçu</span>
                                  </button>
                                  <a
                                    href={`/api/client/legal-dossier/documents/${doc.id}/download`}
                                    download={safeClientDownloadName(doc.filename)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
                                  >
                                    <Download
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    <span>Télécharger</span>
                                  </a>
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
            );
          })
        )}
      </section>

      <DocumentPreviewModal
        open={Boolean(previewDoc)}
        title={previewDoc?.title || ''}
        filename={previewDoc?.filename || ''}
        mimeType={
          previewDoc ? resolveClientPreviewMime(previewDoc.mimeType) : ''
        }
        downloadUrl={
          previewDoc
            ? `/api/client/legal-dossier/documents/${previewDoc.id}/download`
            : ''
        }
        onClose={() => setPreviewDoc(null)}
      />
    </div>
  );
}
