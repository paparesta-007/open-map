import { useEffect, useState } from 'react';
import { ChevronRight, Compass, MapPin, Navigation, X } from 'lucide-react';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { MapStopPin, NearbyHubResponse, PlaceSearchResult, StopSelection } from '../types';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';

interface PlaceDetailCardProps {
  place: PlaceSearchResult;
  resolving?: boolean;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onSelectStop?: (stop: StopSelection) => void;
  onClose: () => void;
}

const KIND_LABELS: Record<PlaceSearchResult['kind'], string> = {
  address: 'Via / Indirizzo',
  city: 'Città / Località',
  poi: 'Luogo',
  coordinate: 'Coordinate',
  point: 'Posizione sulla mappa',
  station: 'Stazione',
  airport: 'Aeroporto',
  parking: 'Parcheggio',
};

export function PlaceDetailCard({
  place,
  resolving = false,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onSelectStop,
  onClose,
}: PlaceDetailCardProps) {
  const [nearbyStops, setNearbyStops] = useState<Array<MapStopPin & { distanceMeters: number }>>([]);
  const [loadingNearby, setLoadingNearby] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingNearby(true);
    fetch(
      `${API_HTTP_BASE}/api/nearby?lat=${place.lat.toFixed(6)}&lon=${place.lon.toFixed(6)}&radius=550`,
      { signal: controller.signal },
    )
      .then((res) => (res.ok ? (res.json() as Promise<NearbyHubResponse>) : null))
      .then((data) => {
        if (!controller.signal.aborted && data?.stops) {
          setNearbyStops(data.stops.slice(0, 5));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setNearbyStops([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingNearby(false);
      });
    return () => controller.abort();
  }, [place.lat, place.lon]);

  const kindLabel = KIND_LABELS[place.kind] ?? 'Posizione';

  return (
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[416px] max-w-[100vw] flex-col border-l border-neutral-200/80 bg-white/95 text-[#1D1D1F] shadow-xl backdrop-blur-md">
      {/* Header */}
      <div className="border-b border-neutral-100 px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1D4ED8]">
                <MapPin className="h-3.5 w-3.5" />
                {kindLabel}
              </span>
              <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-medium tabular-nums text-[#6E6E73]">
                {place.lat.toFixed(5)}, {place.lon.toFixed(5)}
              </span>
            </div>

            <h2 className="mt-2.5 text-[18px] font-semibold tracking-tight text-[#1D1D1F] break-words">
              {place.name}
            </h2>
            {place.subtitle ? (
              <p className="mt-0.5 text-[13px] text-[#6E6E73] break-words">{place.subtitle}</p>
            ) : resolving ? (
              <p className="mt-0.5 text-[12.5px] text-[#6E6E73] animate-pulse">
                Ricerca indirizzo in corso...
              </p>
            ) : null}

            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
            />
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi posizione"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#6E6E73] transition hover:bg-neutral-100 hover:text-[#1D1D1F] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Direct Route CTA Callout */}
        {onPlanTo && (
          <button
            type="button"
            onClick={onPlanTo}
            className="flex w-full items-center justify-between gap-3 rounded-2xl border border-blue-200/80 bg-blue-50/70 px-4 py-3 text-left transition hover:bg-blue-50 cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#007AFF] text-white shadow-xs">
                <Navigation className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-[#1D1D1F]">
                  Calcola indicazioni fino a qui
                </div>
                <div className="truncate text-[12px] text-[#6E6E73]">
                  Percorsi con camminata, mezzi live, treni, auto e bici
                </div>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#007AFF]" />
          </button>
        )}

        {/* Nearby Stops */}
        <section>
          <div className="mb-2 flex items-center justify-between text-[12.5px] font-medium text-[#6E6E73]">
            <span className="inline-flex items-center gap-1.5">
              <Compass className="h-3.5 w-3.5" />
              Fermate vicine (a piedi)
            </span>
          </div>

          {loadingNearby ? (
            <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/70 px-4 py-4 text-center text-[12.5px] text-[#6E6E73] animate-pulse">
              Ricerca fermate nelle vicinanze...
            </div>
          ) : nearbyStops.length === 0 ? (
            <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/70 px-4 py-4 text-center text-[12.5px] text-[#6E6E73]">
              Nessuna fermata di trasporto entro 550 m da questo punto.
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
              {nearbyStops.map((st) => {
                const walkMin = Math.max(1, Math.round(st.distanceMeters / 75));
                return (
                  <button
                    key={`${st.feedId}-${st.stopId}`}
                    type="button"
                    onClick={() =>
                      onSelectStop?.({
                        stopId: st.stopId,
                        stopCode: st.stopCode,
                        stopName: st.stopName,
                        feedId: st.feedId,
                        lat: st.lat,
                        lon: st.lon,
                      })
                    }
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-neutral-50 cursor-pointer"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-[#1D1D1F]">
                        <VehicleGlyph type={st.vehicleType} className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium text-[#1D1D1F]">
                          {st.stopName}
                        </div>
                        <div className="text-[12px] text-[#6E6E73] tabular-nums">
                          {Math.round(st.distanceMeters)} m · ~{walkMin} min a piedi
                        </div>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-neutral-300" />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
