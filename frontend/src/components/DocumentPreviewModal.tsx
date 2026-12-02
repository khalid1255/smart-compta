import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Printer, X } from 'lucide-react';

interface DocumentPreviewModalProps {
  open: boolean;
  title: string;
  filename: string;
  mimeType: string;
  downloadUrl: string;
  onClose: () => void;
}

export function DocumentPreviewModal({
  open,
  title,
  filename,
  mimeType,
  downloadUrl,
  onClose,
}: DocumentPreviewModalProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (!open || !downloadUrl) {
      setBlobUrl(null);
      return;
    }

    let revoked = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);

    fetch(`${downloadUrl}?inline=1`, { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error("Impossible de charger l'aperçu du document.");
        }
        const blob = await res.blob();
        if (revoked) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
      })
      .catch((err) => {
        if (!revoked) {
          setError(
            err instanceof Error
              ? err.message
              : "Erreur lors du chargement de l'aperçu."
          );
        }
      })
      .finally(() => {
        if (!revoked) setLoading(false);
      });

    return () => {
      revoked = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [open, downloadUrl]);

  const handlePrint = () => {
    try {
      iframeRef.current?.contentWindow?.focus();
      iframeRef.current?.contentWindow?.print();
    } catch {
      window.print();
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/70"
      role="dialog"
      aria-modal="true"
      aria-labelledby="preview-modal-title"
    >
      <div className="w-full max-w-4xl h-[92dvh] sm:h-[85vh] bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
        <div className="px-3 sm:px-5 py-3 border-b border-slate-200 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4">
          <div className="min-w-0 flex-1">
            <h3
              id="preview-modal-title"
              className="text-sm font-semibold text-slate-900 truncate"
            >
              {title}
            </h3>
            <p className="text-xs text-slate-500 truncate">{filename}</p>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap">
            {blobUrl && mimeType === 'application/pdf' && (
              <>
                <a
                  href={blobUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Ouvrir</span>
                </a>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="hidden sm:inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Imprimer</span>
                </button>
              </>
            )}
            <a
              href={downloadUrl}
              download={filename}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Télécharger</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer l'aperçu"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-slate-100 flex items-center justify-center overflow-auto p-2 sm:p-4">
          {loading ? (
            <p className="text-xs text-slate-600">
              Chargement sécurisé du document...
            </p>
          ) : error ? (
            <p className="text-xs text-red-700">{error}</p>
          ) : mimeType === 'application/pdf' && blobUrl ? (
            <iframe
              ref={iframeRef}
              src={blobUrl}
              title={title}
              className="w-full h-full bg-white rounded border border-slate-200"
            />
          ) : mimeType.startsWith('image/') && blobUrl ? (
            <img
              src={blobUrl}
              alt={title}
              className="max-w-full max-h-full object-contain rounded border border-slate-200 bg-white"
            />
          ) : (
            <div className="max-w-md w-full bg-white border border-slate-200 rounded-lg p-6 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-900">{title}</p>
              <p className="text-xs font-mono text-slate-500 break-all">
                {filename}
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                L'aperçu intégré dans le navigateur est disponible pour les
                fichiers PDF et images. Téléchargez ce fichier bureautique pour
                l'ouvrir dans Word ou Excel.
              </p>
              <a
                href={downloadUrl}
                download={filename}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Télécharger le fichier</span>
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
