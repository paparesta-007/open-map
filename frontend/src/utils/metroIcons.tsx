import type { MetroLineVisual } from '../../../shared/utils/metroVisuals';

export * from '../../../shared/utils/metroVisuals';

export function MetroLineBadge({
  visual,
  size = 'sm',
  className = '',
}: {
  visual: MetroLineVisual;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const sizeCls =
    size === 'lg'
      ? 'h-8 w-auto max-w-[48px]'
      : size === 'md'
        ? 'h-6 w-auto max-w-[38px]'
        : size === 'xs'
          ? 'h-4 w-auto max-w-[26px]'
          : 'h-5 w-auto max-w-[32px]';

  return (
    <img
      src={visual.iconUrl}
      alt={`Metro ${visual.code}`}
      title={`${visual.city.charAt(0).toUpperCase() + visual.city.slice(1)} · ${visual.code}`}
      className={`inline-block shrink-0 select-none rounded-[3px] object-contain ${sizeCls} ${className}`}
      loading="lazy"
    />
  );
}
