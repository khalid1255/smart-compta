interface StatCardProps {
  label: string;
  value: number | string;
  detail: string;
  tone?: 'neutral' | 'gold' | 'success' | 'warning' | 'danger';
}

const TONE_TEXT: Record<NonNullable<StatCardProps['tone']>, string> = {
  neutral: 'text-slate-900',
  gold: 'text-gold-600',
  success: 'text-emerald-700',
  warning: 'text-amber-700',
  danger: 'text-red-700',
};

export function StatCard({
  label,
  value,
  detail,
  tone = 'neutral',
}: StatCardProps) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 flex flex-col justify-between gap-2.5 sm:gap-3 min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-slate-500">{label}</span>
      </div>
      <div
        className={`text-xl sm:text-2xl font-semibold font-mono tabular-nums tracking-tight break-words ${TONE_TEXT[tone]}`}
      >
        {value}
      </div>
      <p className="text-xs text-slate-500">{detail}</p>
    </div>
  );
}
