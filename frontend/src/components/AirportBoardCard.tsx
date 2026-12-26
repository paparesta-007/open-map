import { useState } from 'react';
import { Plane, PlaneLanding, PlaneTakeoff, X } from 'lucide-react';
import type { AirportBoardFlight, AirportBoardResponse } from '../types';
import { formatClockTime } from '../utils/routeFormatting';
import { CardActionBar } from './CardActionBar';
import { ResponsiveSheet } from './ResponsiveSheet';

interface AirportBoardCardProps {
  airportCode: string;
  board: AirportBoardResponse | null;
  loading: boolean;
  onSelectFlight: (vehicleId: string) => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onClose: () => void;
}

const STATUS_BADGES: Record<AirportBoardFlight['status'], { label: string; cls: string }> = {
  in_approach: { label: 'In avvicinamento', cls: 'bg-orange-50 text-orange-700' },
  departing: { label: 'Decollato', cls: 'bg-emerald-50 text-emerald-700' },
  en_route: { label: 'In volo', cls: 'bg-neutral-100 text-neutral-700' },
  landed: { label: 'Atterrato', cls: 'bg-purple-50 text-purple-700' },
};

export function AirportBoardCard({
  airportCode,
  board,
  loading,
  onSelectFlight,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onClose,
}: AirportBoardCardProps) {
  const [tab, setTab] = useState<'arrivals' | 'departures'>('arrivals');

  const flights =
    tab === 'arrivals' ? (board?.arrivals ?? []) : (board?.departures ?? []);
  const ap = board?.airport;

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Tabellone aeroporto">
      {/* Header */}
      <div
        data-sheet-header
        className="shrink-0 border-b border-neutral-100 px-3.5 pt-2.5 pb-2 sm:px-5 sm:pt-4 sm:pb-3.5 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[12px] font-semibold text-rose-700">
                <Plane className="h-3.5 w-3.5" />
                {ap?.iata || airportCode.toUpperCase()}
              </span>
              {ap?.icao && (
                <span className="tabular-nums text-[12px] font-medium text-[#6E6E73]">
                  {ap.icao}
                </span>
              )}
            </div>
            <h2 className="mt-2 truncate text-[18px] font-semibold tracking-tight text-[#1D1D1F]">
              {ap?.name || `Aeroporto ${airportCode.toUpperCase()}`}
            </h2>
            {(ap?.city || ap?.country) && (
              <p className="mt-0.5 truncate text-[13px] text-[#6E6E73]">
                {[ap.city, ap.country].filter(Boolean).join(' · ')}
              </p>
            )}
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
              coords={
                board?.airport
                  ? { lat: board.airport.lat, lon: board.airport.lon }
                  : undefined
              }
            />
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
            aria-label="Chiudi tabellone aeroporto"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Arrivi / Partenze Segmented Control */}
        <div className="mt-3.5 grid grid-cols-2 gap-1 rounded-xl bg-neutral-100 p-1">
          <button
            type="button"
            onClick={() => setTab('arrivals')}
            className={`flex items-center justify-center gap-1.5 rounded-[10px] py-1.5 text-[12.5px] font-medium transition cursor-pointer ${
              tab === 'arrivals'
                ? 'bg-white text-[#1D1D1F] shadow-xs font-semibold'
                : 'text-[#6E6E73] hover:text-[#1D1D1F]'
            }`}
          >
            <PlaneLanding className="h-3.5 w-3.5 text-[#E11D48]" />
            Arrivi ({board?.arrivals.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('departures')}
            className={`flex items-center justify-center gap-1.5 rounded-[10px] py-1.5 text-[12.5px] font-medium transition cursor-pointer ${
              tab === 'departures'
                ? 'bg-white text-[#1D1D1F] shadow-xs font-semibold'
                : 'text-[#6E6E73] hover:text-[#1D1D1F]'
            }`}
          >
            <PlaneTakeoff className="h-3.5 w-3.5 text-[#EA580C]" />
            Partenze ({board?.departures.length ?? 0})
          </button>
        </div>
      </div>

      {/* Live Flight List */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {loading && !board ? (
          <div className="flex items-center gap-2 py-8 text-[13px] text-[#6E6E73] animate-pulse">
            <span className="h-2 w-2 rounded-full bg-neutral-400" />
            Caricamento tabellone voli live...
          </div>
        ) : flights.length === 0 ? (
          <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50 p-5 text-center text-[13px] text-[#6E6E73]">
            Nessun volo live rilevato in questa fascia oraria. Zooma intorno all&apos;aeroporto per attivare la scansione ADS-B locale.
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
            {flights.map((flight) => {
              const st = STATUS_BADGES[flight.status];
              const etaText = flight.etaMs ? formatClockTime(flight.etaMs) : null;
              return (
                <button
                  key={`${tab}-${flight.vehicleId}`}
                  type="button"
                  onClick={() => onSelectFlight(flight.vehicleId)}
                  className="w-full px-4 py-3 text-left transition hover:bg-neutral-50 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[15px] font-semibold tabular-nums text-[#1D1D1F]">
                        {flight.callsign}
                      </span>
                      {flight.aircraftModel && (
                        <span className="rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11.5px] font-medium text-[#6E6E73]">
                          {flight.aircraftModel}
                        </span>
                      )}
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${st.cls}`}>
                      {st.label}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 text-[13px] text-[#1D1D1F]">
                    <span className="truncate font-medium">
                      {flight.remoteCity || flight.remoteName || flight.remoteIata
                        ? `${tab === 'arrivals' ? 'Da ' : 'Per '}${
                            flight.remoteCity || flight.remoteName || flight.remoteIata
                          }${flight.remoteIata ? ` (${flight.remoteIata})` : ''}`
                        : flight.airline || 'Volo attivo'}
                    </span>
                    {etaText && (
                      <span className="shrink-0 tabular-nums text-[13px] font-semibold text-[#1D1D1F]">
                        {etaText}
                      </span>
                    )}
                  </div>

                  <div className="mt-1 flex items-center gap-3 text-[12px] tabular-nums text-[#6E6E73]">
                    <span>{flight.distanceKm} km</span>
                    <span>{flight.speedKts} kts</span>
                    <span>{flight.altitudeM.toLocaleString('it-IT')} m</span>
                    {flight.airline && (
                      <span className="ml-auto truncate text-[#6E6E73]">
                        {flight.airline}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </ResponsiveSheet>
  );
}
