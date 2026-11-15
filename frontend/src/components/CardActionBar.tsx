import { Navigation, Share2, Star } from 'lucide-react';

interface CardActionBarProps {
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
}

/**
 * Compact shared action strip used inside detail drawers/cards for quick Favorites,
 * A->B Route Planning from/to the selected item, and Deep-Link Sharing.
 */
export function CardActionBar({
  isFavorite = false,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
}: CardActionBarProps) {
  if (!onToggleFavorite && !onPlanFrom && !onPlanTo && !onShare) return null;

  return (
    <div className="mt-3 flex flex-nowrap items-center gap-2 overflow-x-auto no-scrollbar">
      {onPlanTo && (
        <button
          type="button"
          onClick={onPlanTo}
          className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full bg-[#007AFF] px-4 py-2 text-[13px] font-semibold text-white shadow-xs transition hover:bg-[#0066D6] active:scale-[0.98] cursor-pointer md:min-h-[32px] md:px-3.5 md:py-1.5 md:text-xs"
          title="Calcola percorso fino a questo punto"
        >
          <Navigation className="h-3.5 w-3.5" />
          Indicazioni
        </button>
      )}
      {onPlanFrom && (
        <button
          type="button"
          onClick={onPlanFrom}
          className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/75 px-3.5 py-2 text-[13px] font-medium text-neutral-800 transition hover:bg-white active:scale-[0.98] cursor-pointer md:min-h-[32px] md:px-3 md:py-1.5 md:text-xs"
          title="Imposta come partenza"
        >
          Da qui
        </button>
      )}
      {onToggleFavorite && (
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[32px] md:px-3 md:py-1.5 md:text-xs ${
            isFavorite
              ? 'border-amber-300/90 bg-amber-50/90 text-amber-800'
              : 'border-black/[0.08] bg-white/75 text-neutral-700 hover:bg-white hover:text-neutral-900'
          }`}
          title={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
        >
          <Star className={`h-3.5 w-3.5 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
          {isFavorite ? 'Salvato' : 'Salva'}
        </button>
      )}
      {onShare && (
        <button
          type="button"
          onClick={onShare}
          className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-full border border-black/[0.08] bg-white/75 p-2 text-neutral-700 transition hover:bg-white hover:text-neutral-900 active:scale-[0.98] cursor-pointer md:min-h-[32px] md:min-w-[32px]"
          title="Copia link diretto"
        >
          <Share2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
