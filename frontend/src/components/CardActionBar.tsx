import { Check, Navigation, Share2, Star } from 'lucide-react';
import { useEffect, useState } from 'react';

interface CardActionBarProps {
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  /** Kept optional for backward compatibility with callers; no longer rendered in compact bar */
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  coords?: { lat: number; lon: number };
  className?: string;
}

/**
 * Compact shared action pill group used inside detail drawers/cards for
 * quick navigation ("Vai"), Favorites (Star), and copying Google Maps coordinates.
 */
export function CardActionBar({
  isFavorite = false,
  onToggleFavorite,
  onPlanTo,
  onShare,
  coords,
  className = 'mt-2',
}: CardActionBarProps) {
  const [copiedCoords, setCopiedCoords] = useState(false);

  useEffect(() => {
    if (!copiedCoords) return;
    const t = setTimeout(() => setCopiedCoords(false), 1600);
    return () => clearTimeout(t);
  }, [copiedCoords]);

  const hasCoords =
    coords !== undefined &&
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lon);

  if (!onToggleFavorite && !onPlanTo && !onShare && !hasCoords) return null;

  const handleCopyOrShare = () => {
    if (hasCoords && coords) {
      const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${coords.lat.toFixed(6)},${coords.lon.toFixed(6)}`;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(mapsUrl).catch(() => {});
      }
      setCopiedCoords(true);
      return;
    }
    onShare?.();
  };

  return (
    <div className={`${className} inline-flex flex-nowrap items-center gap-1.5`}>
      {onPlanTo && (
        <button
          type="button"
          onClick={onPlanTo}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#007AFF] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition hover:bg-[#0066D6] active:scale-[0.97] cursor-pointer"
          title="Calcola percorso fino a questo punto"
        >
          <Navigation className="h-3.5 w-3.5" />
          Vai
        </button>
      )}
      {onToggleFavorite && (
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition active:scale-[0.97] cursor-pointer ${
            isFavorite
              ? 'border-amber-300/70 bg-amber-100 text-amber-600 shadow-2xs'
              : 'border-black/[0.08] bg-white/90 text-neutral-700 shadow-2xs hover:bg-white hover:text-neutral-900'
          }`}
          title={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
          aria-label={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
        >
          <Star className={`h-3.5 w-3.5 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
        </button>
      )}
      {(hasCoords || onShare) && (
        <button
          type="button"
          onClick={handleCopyOrShare}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition active:scale-[0.97] cursor-pointer ${
            copiedCoords
              ? 'border-emerald-300/70 bg-emerald-100 text-emerald-700'
              : 'border-black/[0.08] bg-white/90 text-neutral-700 shadow-2xs hover:bg-white hover:text-neutral-900'
          }`}
          title={
            copiedCoords
              ? 'Coordinate Google Maps copiate!'
              : hasCoords
                ? 'Copia coordinate Google Maps'
                : 'Copia link diretto'
          }
          aria-label={hasCoords ? 'Copia coordinate Google Maps' : 'Copia link diretto'}
        >
          {copiedCoords ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Share2 className="h-3.5 w-3.5" />
          )}
        </button>
      )}
    </div>
  );
}
