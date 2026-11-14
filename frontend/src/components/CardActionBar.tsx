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
    <div className="mt-2.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar">
      {onPlanTo && (
        <button
          type="button"
          onClick={onPlanTo}
          className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl bg-[#1D4ED8] px-3.5 py-2 text-[13px] font-medium text-white transition hover:bg-[#1E40AF] active:scale-[0.98] cursor-pointer md:min-h-0 md:px-3 md:py-1.5 md:text-xs"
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
          className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-[13px] font-medium text-neutral-800 transition hover:bg-neutral-50 active:scale-[0.98] cursor-pointer md:min-h-0 md:px-3 md:py-1.5 md:text-xs"
          title="Imposta come partenza"
        >
          Da qui
        </button>
      )}
      {onToggleFavorite && (
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-0 md:px-2.5 md:py-1.5 md:text-xs ${
            isFavorite
              ? 'border-amber-300 bg-amber-50 text-amber-800'
              : 'border-neutral-200 bg-white text-neutral-600 hover:text-neutral-900'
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
          className="inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-xl border border-neutral-200 bg-white p-2 text-neutral-600 transition hover:text-neutral-900 active:scale-[0.98] cursor-pointer md:min-h-0 md:min-w-0"
          title="Copia link diretto"
        >
          <Share2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
