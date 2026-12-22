import { useEffect, useRef, useState } from 'react';
import { ChevronRight, CloudSun, Compass, MapPin, Navigation, Wind, X } from 'lucide-react';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  EnvironmentPointSummary,
  MapStopPin,
  NearbyHubResponse,
  PlaceSearchResult,
  StopSelection,
} from '../types';
import { VehicleGlyph } from '../utils/vehicleIcons';
import {
  FloatingGlassToolbar,
  FloatingUtilityButtons,
  useScrollCompact,
} from './FloatingGlassToolbar';
import { ResponsiveSheet } from './ResponsiveSheet';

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
  const [envSummary, setEnvSummary] = useState<EnvironmentPointSummary | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const compactActions = useScrollCompact(scrollRef);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingNearby(true);
    setEnvSummary(null);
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

    fetch(
      `${API_HTTP_BASE}/api/environment/point?lat=${place.lat.toFixed(4)}&lon=${place.lon.toFixed(4)}`,
      { signal: controller.signal },
    )
      .then((res) => (res.ok ? (res.json() as Promise<EnvironmentPointSummary>) : null))
      .then((data) => {
        if (!controller.signal.aborted && data) setEnvSummary(data);
      })
      .catch(() => {
        // Ignore transient environment fetch errors
      });
    return () => controller.abort();
  }, [place.lat, place.lon]);

  const kindLabel = KIND_LABELS[place.kind] ?? 'Posizione';

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Dettagli posizione">
      {/* Header */}
      <div
        data-sheet-header
        className="border-b border-neutral-100 px-3.5 py-2.5 sm:px-5 sm:py-4 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1D4ED8]">
                <MapPin className="h-3.5 w-3.5" />
                {kindLabel}
              </span>
              <span className="font-mono text-[11px] font-medium tabular-nums text-[#8E8E93]">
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
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi posizione"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="relative flex flex-1 min-h-0 flex-col">
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pt-3.5 pb-20 sm:px-5 space-y-4">

        {/* Weather, Air Quality, Pollen & Anti-Smog */}
        {envSummary && (envSummary.weather || envSummary.airQuality || envSummary.antiSmog) && (
          <section className="rounded-2xl border border-sky-200/70 bg-gradient-to-br from-sky-50/80 to-white p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-sky-900">
                <CloudSun className="h-4 w-4 text-sky-600" />
                Meteo, Aria & Pollini
              </span>
              {envSummary.antiSmog && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase ${
                    envSummary.antiSmog.color === 'rosso'
                      ? 'bg-red-100 text-red-700'
                      : envSummary.antiSmog.color === 'arancio'
                        ? 'bg-orange-100 text-orange-700'
                        : envSummary.antiSmog.color === 'giallo'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  Smog {envSummary.antiSmog.city}: {envSummary.antiSmog.color}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-[12px]">
              {envSummary.weather && (
                <div className="rounded-xl bg-white/90 px-2.5 py-2 border border-sky-100">
                  <div className="text-[10.5px] text-[#6E6E73]">Meteo ora</div>
                  <div className="font-semibold text-[#1D1D1F] tabular-nums">
                    {envSummary.weather.tempC !== null ? `${Math.round(envSummary.weather.tempC)}°C` : '—'} · {envSummary.weather.label}
                  </div>
                  <div className="text-[10.5px] text-[#6E6E73] tabular-nums">
                    Min/Max {envSummary.weather.forecastMinC ?? '—'}°/{envSummary.weather.forecastMaxC ?? '—'}° · Vento {envSummary.weather.windKmh ?? '—'} km/h
                  </div>
                </div>
              )}
              {envSummary.airQuality && (
                <div className="rounded-xl bg-white/90 px-2.5 py-2 border border-sky-100">
                  <div className="flex items-center gap-1 text-[10.5px] text-[#6E6E73]">
                    <Wind className="h-3 w-3 text-sky-600" />
                    Qualità Aria (AQI {envSummary.airQuality.europeanAqi ?? '—'})
                  </div>
                  <div className="font-semibold text-[#1D1D1F]">
                    {envSummary.airQuality.aqiLabel}
                  </div>
                  <div className="text-[10.5px] text-[#6E6E73] tabular-nums">
                    PM2.5 {envSummary.airQuality.pm25 ?? '—'} · PM10 {envSummary.airQuality.pm10 ?? '—'}
                    {envSummary.pollen ? ` · Pollini: ${envSummary.pollen.summaryLabel}` : ''}
                  </div>
                </div>
              )}
            </div>
          </section>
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

        <FloatingGlassToolbar
          compact={compactActions}
          leading={
            <>
              {onPlanTo && (
                <button
                  type="button"
                  onClick={onPlanTo}
                  className="inline-flex h-11 items-center gap-2 rounded-full bg-[#007AFF] px-4 text-[13.5px] font-semibold text-white shadow-[0_10px_24px_rgba(0,122,255,0.34)] transition hover:bg-[#0066D6] active:scale-95 cursor-pointer md:h-10 md:text-[13px]"
                >
                  <Navigation className="h-4 w-4 shrink-0" />
                  <span
                    className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      compactActions ? 'max-w-0 opacity-0 -ml-1.5' : 'max-w-[90px] opacity-100'
                    }`}
                  >
                    Vai qui
                  </span>
                </button>
              )}
              {onPlanFrom && (
                <button
                  type="button"
                  onClick={onPlanFrom}
                  title="Parti da qui"
                  aria-label="Parti da qui"
                  className="liquid-glass-floating inline-flex h-11 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold text-[#1D1D1F] transition hover:bg-white active:scale-95 cursor-pointer md:h-10 md:text-[12.5px]"
                >
                  <Compass className="h-4 w-4 shrink-0 text-[#007AFF]" />
                  <span
                    className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      compactActions ? 'max-w-0 opacity-0 -ml-1' : 'max-w-[80px] opacity-100'
                    }`}
                  >
                    Da qui
                  </span>
                </button>
              )}
            </>
          }
          trailing={
            <FloatingUtilityButtons
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onShare={onShare}
              coords={{ lat: place.lat, lon: place.lon }}
            />
          }
        />
      </div>
    </ResponsiveSheet>
  );
}
