import type { OperatorLogoInfo } from '../../../shared/utils/operatorLogos';

export * from '../../../shared/utils/operatorLogos';

export function OperatorBadge({
  info,
  size = 'sm',
  className = '',
}: {
  info: OperatorLogoInfo;
  size?: 'xs' | 'sm' | 'md' | 'circle';
  className?: string;
}) {
  if (!info.iconUrl) return null;

  const isSvg = info.iconUrl.endsWith('.svg');
  const boxCls =
    size === 'circle'
      ? isSvg
        ? 'h-10 max-w-[78px] w-auto rounded-lg px-1.5 py-1'
        : 'h-10 w-auto rounded-md'
      : size === 'xs'
        ? 'h-[22px] min-w-[24px] max-w-[36px] w-auto rounded px-1'
        : size === 'md'
          ? 'h-6 w-8 rounded-md px-0.5'
          : 'h-5 w-7 rounded-md px-0.5';

  const imgCls =
    size === 'circle' && !isSvg
      ? 'h-full w-full object-cover'
      : size === 'xs'
        ? 'h-full w-auto object-contain'
        : 'h-full w-full object-contain';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-[#E5E7EB] bg-white ${boxCls} ${className}`}
      title={info.label}
    >
      <img
        src={info.iconUrl}
        alt={info.label}
        className={imgCls}
        loading="lazy"
      />
    </span>
  );
}
