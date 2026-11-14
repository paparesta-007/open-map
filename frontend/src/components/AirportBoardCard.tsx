import { useState } from 'react';
import { Plane, PlaneLanding, PlaneTakeoff, X } from 'lucide-react';
import type { AirportBoardFlight, AirportBoardResponse } from '../types';
import { formatClockTime } from '../utils/routeFormatting';
import { CardActionBar } from './CardActionBar';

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
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[388px] max-w-[100vw] flex-col border-l border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-2xl shadow-black/10">
      {/* Header */}
      <div className="shrink-0 border-b border-neutral-200 bg-[#ffffff] px-5 pt-4 pb-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700">
                <Plane className="h-3 w-3" />
                {ap?.iata || airportCode.toUpperCase()}
              </span>
              {ap?.icao && (
                <span className="font-mono text-[11px] text-neutral-500">{ap.icao}</span>
              )}
            </div>
            <h2 className="mt-2 truncate text-base font-semibold tracking-tight text-neutral-900">
              {ap?.name || `Aeroporto ${airportCode.toUpperCase()}`}
            </h2>
            {(ap?.city || ap?.country) && (
              <p className="truncate text-xs text-neutral-600">
                {[ap.city, ap.country].filter(Boolean).join(' · ')}
              </p>
            )}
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
            className="rounded-full p-1.5 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            aria-label="Chiudi tabellone aeroporto"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Arrivi / Partenze Toggle Tabs */}
        <div className="mt-3.5 grid grid-cols-2 gap-1.5 rounded-xl bg-neutral-100 p-1">
          <button
            type="button"
            onClick={() => setTab('arrivals')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
              tab === 'arrivals'
                ? 'bg-[#ffffff] text-neutral-900 shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            <PlaneLanding className="h-3.5 w-3.5 text-[#E11D48]" />
            Arrivi ({board?.arrivals.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('departures')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
              tab === 'departures'
                ? 'bg-[#ffffff] text-neutral-900 shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            <PlaneTakeoff className="h-3.5 w-3.5 text-[#EA580C]" />
            Partenze ({board?.departures.length ?? 0})
          </button>
        </div>
      </div>

      {/* Live Flight List */}
      <div className="flex-1 overflow-y-auto bg-[#ffffff] px-4 py-3 space-y-2">
        {loading && !board ? (
          <div className="flex items-center gap-2 p-2 text-xs text-neutral-500 animate-pulse">
            <span className="h-2 w-2 rounded-full bg-neutral-400" />
            Caricamento tabellone voli live...
          </div>
        ) : flights.length === 0 ? (
          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-center text-xs text-neutral-600">
            Nessun volo live rilevato in questa fascia oraria. Zooma intorno all&apos;aeroporto per attivare la scansione ADS-B locale.
          </div>
        ) : (
          flights.map((flight) => {
            const st = STATUS_BADGES[flight.status];
            const etaText = flight.etaMs ? formatClockTime(flight.etaMs) : null;
            return (
              <button
                key={`${tab}-${flight.vehicleId}`}
                type="button"
                onClick={() => onSelectFlight(flight.vehicleId)}
                className="w-full rounded-xl border border-neutral-200 bg-neutral-50/70 p-3 text-left transition hover:border-neutral-300 hover:bg-[#ffffff] hover:shadow-xs cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-sm font-bold text-neutral-900">
                      {flight.callsign}
                    </span>
                    {flight.aircraftModel && (
                      <span className="rounded bg-neutral-200/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-700">
                        {flight.aircraftModel}
                      </span>
                    )}
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${st.cls}`}>
                    {st.label}
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between gap-2 text-xs text-neutral-600">
                  <span className="truncate">
                    {flight.remoteCity || flight.remoteName || flight.remoteIata
                      ? `${tab === 'arrivals' ? 'Da ' : 'Per '}${
                          flight.remoteCity || flight.remoteName || flight.remoteIata
                        }${flight.remoteIata ? ` (${flight.remoteIata})` : ''}`
                      : flight.airline || 'Volo attivo'}
                  </span>
                  {etaText && (
                    <span className="shrink-0 font-mono text-[11px] font-semibold text-neutral-900">
                      ETA {etaText}
                    </span>
                  )}
                </div>

                <div className="mt-1.5 flex items-center gap-3 font-mono text-[10px] text-neutral-500">
                  <span>{flight.distanceKm} km</span>
                  <span>{flight.speedKts} kts</span>
                  <span>{flight.altitudeM.toLocaleString('it-IT')} m</span>
                  {flight.airline && (
                    <span className="ml-auto truncate font-sans text-neutral-500">
                      {flight.airline}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
