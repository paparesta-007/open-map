import { Check, Clock } from 'lucide-react';

export interface PlatformBadgeProps {
  platformLabel?: string;
  scheduledPlatform?: string;
  confirmedPlatform?: string;
  isPlatformConfirmed?: boolean;
  className?: string;
  compact?: boolean;
}

export function formatPlatformTooltip(params: {
  platformLabel?: string;
  scheduledPlatform?: string;
  confirmedPlatform?: string;
  isPlatformConfirmed?: boolean;
}): { displayLabel: string; tooltip: string; isConfirmed: boolean } | null {
  const isConfirmed = Boolean(params.confirmedPlatform || params.isPlatformConfirmed);
  const displayLabel = params.confirmedPlatform || params.platformLabel || params.scheduledPlatform;

  if (!displayLabel) return null;

  let tooltip = '';
  if (isConfirmed) {
    if (params.scheduledPlatform && params.scheduledPlatform !== displayLabel) {
      tooltip = `Binario confermato: ${displayLabel}\nBinario programmato: ${params.scheduledPlatform}`;
    } else if (params.scheduledPlatform) {
      tooltip = `Binario confermato: ${displayLabel}\nBinario programmato: ${params.scheduledPlatform}`;
    } else {
      tooltip = `Binario confermato in tempo reale: ${displayLabel}`;
    }
  } else {
    tooltip = `Binario programmato: ${displayLabel}\n(In attesa di conferma)`;
  }

  return { displayLabel, tooltip, isConfirmed };
}

export function PlatformBadge(props: PlatformBadgeProps) {
  const info = formatPlatformTooltip(props);
  if (!info) return null;

  const { displayLabel, tooltip, isConfirmed } = info;
  const { className = '', compact = false } = props;

  return (
    <span
      title={tooltip}
      aria-label={tooltip.replace('\n', ' · ')}
      className={`group relative inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px]  ${
        isConfirmed
          ? 'border border-neutral-300/80  text-neutral-800'
          : 'border border-neutral-200/80 text-neutral-800'
      } ${className}`}
    >
      {isConfirmed ? (
        <Check
          data-testid="platform-confirmed-icon"
          className={`${compact ? 'h-2.5 w-2.5' : 'h-3 w-3'} shrink-0 text-emerald-600 stroke-[2.5]`}
        />
      ) : (
        <Clock
          data-testid="platform-scheduled-icon"
          className={`${compact ? 'h-2.5 w-2.5' : 'h-3 w-3'} shrink-0 text-neutral-400 stroke-[2]`}
        />
      )}
      <span>{displayLabel}</span>
    </span>
  );
}
