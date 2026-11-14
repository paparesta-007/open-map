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
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {onPlanTo && (
        <button
          type="button"
          onClick={onPlanTo}
          className="inline-flex items-center gap-1 rounded-full border border-neutral-900 bg-neutral-900 px-2.5 py-0.5 text-[10px] font-semibold text-white transition hover:bg-neutral-800 cursor-pointer"
          title="Calcola percorso A→B fino a questo punto"
        >
          <Navigation className="h-2.5 w-2.5" />
          Indicazioni → B
        </button>
      )}
      {onPlanFrom && (
        <button
          type="button"
          onClick={onPlanFrom}
          className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-0.5 text-[10px] font-semibold text-neutral-700 transition hover:border-neutral-400 hover:bg-white cursor-pointer"
          title="Usa questo punto come partenza (A)"
        >
          Parti da A
        </button>
      )}
      {onToggleFavorite && (
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
            isFavorite
              ? 'border-amber-400 bg-amber-50 text-amber-800'
              : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:text-neutral-900'
          }`}
          title={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
        >
          <Star className={`h-2.5 w-2.5 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
          {isFavorite ? 'Salvato' : 'Salva'}
        </button>
      )}
      {onShare && (
        <button
          type="button"
          onClick={onShare}
          className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition hover:border-neutral-300 hover:text-neutral-900 cursor-pointer"
          title="Copia link diretto"
        >
          <Share2 className="h-2.5 w-2.5" />
          Condividi
        </button>
      )}
    </div>
  );
}
