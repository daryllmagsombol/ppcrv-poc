type BadgeVariant = 'success' | 'failed' | 'running' | 'neutral';

const BADGE_CLASS: Record<BadgeVariant, string> = {
  success: 'bg-statusActiveBg text-statusActiveText',
  failed: 'bg-alert/10 text-alert',
  running: 'bg-primary/10 text-primary',
  neutral: 'bg-zebra text-body',
};

export default function StatusBadge({
  label,
  variant,
}: Readonly<{ label: string; variant: BadgeVariant }>) {
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${BADGE_CLASS[variant]}`}
    >
      {label}
    </span>
  );
}

export function statusVariant(status: string): BadgeVariant {
  if (status === 'SUCCESS' || status === 'SUCCEEDED') return 'success';
  if (status === 'FAILED') return 'failed';
  if (status === 'RUNNING') return 'running';
  return 'neutral';
}
