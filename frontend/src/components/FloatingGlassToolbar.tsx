import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Check, Share2, Star } from 'lucide-react';

export interface ScrollCompactInput {
  scrollTop: number;
  lastScrollTop: number;
  currentCompact: boolean;
}

/**
 * Pure hysteresis helper for Apple iOS 26-style scroll-minimizing floating toolbars.
 * - Expanded near the top of the list (`scrollTop <= 18`)
 * - Compacts when scrolling down meaningfully (`delta > 10 && scrollTop > 36`)
 * - Re-expands when scrolling back up (`delta < -14`)
 */
export function computeScrollCompactState({
  scrollTop,
  lastScrollTop,
  currentCompact,
}: ScrollCompactInput): boolean {
  if (scrollTop <= 18) return false;
  const delta = scrollTop - lastScrollTop;
  if (delta > 10 && scrollTop > 36) return true;
  if (delta < -14) return false;
  return currentCompact;
}

export function useScrollCompact(scrollRef: RefObject<HTMLElement | null>): boolean {
  const [compact, setCompact] = useState(false);
  const compactRef = useRef(false);
  const anchorTopRef = useRef(0);
  const prevTopRef = useRef(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const initTop = el.scrollTop;
    anchorTopRef.current = initTop;
    prevTopRef.current = initTop;
    const initialCompact = initTop > 36;
    compactRef.current = initialCompact;
    setCompact(initialCompact);

    const onScroll = () => {
      const nextTop = el.scrollTop;
      const step = nextTop - prevTopRef.current;
      // Reset anchor whenever scroll direction reverses so smooth trackpad/touch
      // scrolling (2-4px per frame) accumulates reliably across frames.
      if ((step > 0 && nextTop < anchorTopRef.current) || (step < 0 && nextTop > anchorTopRef.current)) {
        anchorTopRef.current = prevTopRef.current;
      }
      prevTopRef.current = nextTop;

      const nextCompact = computeScrollCompactState({
        scrollTop: nextTop,
        lastScrollTop: anchorTopRef.current,
        currentCompact: compactRef.current,
      });

      if (nextCompact !== compactRef.current) {
        compactRef.current = nextCompact;
        anchorTopRef.current = nextTop;
        setCompact(nextCompact);
      } else if (nextTop <= 18) {
        anchorTopRef.current = nextTop;
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollRef]);

  return compact;
}

interface FloatingGlassToolbarProps {
  compact?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}

/**
 * Floating iOS 26 Liquid Glass action bar anchored over the bottom of scrollable sheets.
 * Replaces static opaque bottom bars so stop lists and arrivals glide seamlessly underneath.
 */
export function FloatingGlassToolbar({
  compact = false,
  leading,
  trailing,
  className = '',
}: FloatingGlassToolbarProps) {
  if (!leading && !trailing) return null;

  return (
    <div
      className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 pb-2.5 pt-7 bg-gradient-to-t from-white/90 via-white/45 to-transparent ${className}`}
    >
      <div
        className={`flex items-center gap-2 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          leading && trailing ? 'justify-between' : leading ? 'justify-start' : 'justify-end'
        } ${compact ? 'translate-y-0.5 scale-[0.96]' : 'translate-y-0 scale-100'}`}
      >
        {leading && <div className="pointer-events-auto flex items-center gap-1.5">{leading}</div>}
        {trailing && (
          <div className="liquid-glass-floating pointer-events-auto inline-flex shrink-0 items-center gap-1 rounded-full p-1">
            {trailing}
          </div>
        )}
      </div>
    </div>
  );
}

interface FloatingUtilityButtonsProps {
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onShare?: () => void;
  coords?: { lat: number; lon: number };
}

/**
 * Compact circular Star + Share/Copy-Coords buttons designed to live inside a
 * FloatingGlassToolbar trailing glass island.
 */
export function FloatingUtilityButtons({
  isFavorite = false,
  onToggleFavorite,
  onShare,
  coords,
}: FloatingUtilityButtonsProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);

  const hasCoords =
    coords !== undefined && Number.isFinite(coords.lat) && Number.isFinite(coords.lon);

  const handleCopyOrShare = () => {
    if (hasCoords && coords) {
      const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${coords.lat.toFixed(6)},${coords.lon.toFixed(6)}`;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(mapsUrl).catch(() => {});
      }
      setCopied(true);
      return;
    }
    onShare?.();
    setCopied(true);
  };

  return (
    <>
      {onToggleFavorite && (
        <button
          type="button"
          onClick={onToggleFavorite}
          title={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
          aria-label={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 cursor-pointer ${
            isFavorite
              ? 'bg-amber-400/20 text-amber-600'
              : 'text-[#3A3A3C] hover:bg-black/[0.06] hover:text-[#1D1D1F]'
          }`}
        >
          <Star className={`h-4 w-4 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
        </button>
      )}
      {(hasCoords || onShare) && (
        <button
          type="button"
          onClick={handleCopyOrShare}
          title={
            copied
              ? 'Copiato!'
              : hasCoords
                ? 'Copia posizione Google Maps'
                : 'Condividi'
          }
          aria-label={hasCoords ? 'Copia posizione Google Maps' : 'Condividi'}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 cursor-pointer ${
            copied
              ? 'bg-emerald-500/18 text-[#15803D]'
              : 'text-[#3A3A3C] hover:bg-black/[0.06] hover:text-[#1D1D1F]'
          }`}
        >
          {copied ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
        </button>
      )}
    </>
  );
}
