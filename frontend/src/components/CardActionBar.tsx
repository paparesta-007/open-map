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
          className="inline-flex items-center gap-1 rounded-lg bg-[#1D4ED8] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[#1E40AF] cursor-pointer"
          title="Calcola percorso fino a questo punto"
        >
          <Navigation className="h-3 w-3" />
          Indicazioni
        </button>
      )}
      {onPlanFrom && (
        <button
          type="button"
          onClick={onPlanFrom}
          className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA] px-2.5 py-1 text-[11px] font-medium text-[#14171C] transition hover:bg-white cursor-pointer"
          title="Imposta come partenza"
        >
          Parti da qui
        </button>
      )}
      {onToggleFavorite && (
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
            isFavorite
              ? 'border-amber-300 bg-amber-50 text-amber-800'
              : 'border-[#E5E7EB] bg-white text-[#5C6573] hover:text-[#14171C]'
          }`}
          title={isFavorite ? 'Rimuovi dai preferiti' : 'Salva nei preferiti'}
        >
          <Star className={`h-3 w-3 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
          {isFavorite ? 'Salvato' : 'Salva'}
        </button>
      )}
      {onShare && (
        <button
          type="button"
          onClick={onShare}
          className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-white px-2 py-1 text-[11px] font-medium text-[#5C6573] transition hover:text-[#14171C] cursor-pointer"
          title="Copia link diretto"
        >
          <Share2 className="h-3 w-3" />
          Condividi
        </button>
      )}
    </div>
  );
}
