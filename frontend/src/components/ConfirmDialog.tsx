import { useState, useEffect } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'navy' | 'amber' | 'danger';
  requireMatchValue?: string;
  requireMatchLabel?: string;
  loading?: boolean;
  onConfirm: (typedValue?: string) => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Annuler',
  tone = 'navy',
  requireMatchValue,
  requireMatchLabel,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (open) {
      setTyped('');
    }
  }, [open]);

  if (!open) return null;

  const canConfirm =
    !requireMatchValue || typed.trim() === requireMatchValue.trim();

  const btnStyle =
    tone === 'danger'
      ? 'bg-red-700 hover:bg-red-800 text-white'
      : tone === 'amber'
      ? 'bg-amber-700 hover:bg-amber-800 text-white'
      : 'bg-navy-900 hover:bg-navy-800 text-white';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div>
          <h3
            id="confirm-dialog-title"
            className="text-base font-semibold text-slate-900"
          >
            {title}
          </h3>
          <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
            {description}
          </p>
        </div>

        {requireMatchValue && (
          <div>
            <label
              htmlFor="confirm-match-input"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              {requireMatchLabel ||
                `Saisissez "${requireMatchValue}" pour confirmer`}
            </label>
            <input
              id="confirm-match-input"
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={requireMatchValue}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-red-600"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={!canConfirm || loading}
            onClick={() => onConfirm(typed)}
            className={`px-4 py-2 text-xs font-medium rounded-md transition-colors disabled:opacity-50 ${btnStyle}`}
          >
            {loading ? 'Traitement...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
