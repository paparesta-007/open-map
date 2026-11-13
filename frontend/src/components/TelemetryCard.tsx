import { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Crosshair,
  ExternalLink,
  Maximize2,
  PlaneLanding,
  PlaneTakeoff,
  X,
} from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type {
  RouteStopInfo,
  StopSelection,
  VehicleRecord,
  VehicleRouteDetails,
} from '../types';
import { formatCardinalDirection } from '../utils/interpolation';
import {
  formatClockTime,
  formatDelayStatus,
  formatEtaLabel,
} from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';

interface TelemetryCardProps {
  vehicle: VehicleRecord;
  route: VehicleRouteDetails | null;
  routeLoading: boolean;
  followSelected: boolean;
  onToggleFollow: () => void;
  onFitRoute: () => void;
  onSelectStop?: (stop: StopSelection) => void;
  onClose: () => void;
}

function StopTimesRow({
  stop,
  mode,
}: {
  stop: RouteStopInfo;
  mode: 'passed' | 'upcoming';
}) {
  const etaStr = formatClockTime(stop.scheduledTimeMs);
  const rtaStr = formatClockTime(stop.realTimeMs ?? stop.arrivalTimeMs);
  const countdown = mode === 'upcoming' ? formatEtaLabel(stop.realTimeMs ?? stop.arrivalTimeMs) : null;

  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-mono text-slate-400">
      {etaStr && (
        <span>
          ETA <span className="text-slate-500">{etaStr}</span>
        </span>
      )}
      {rtaStr && (
        <span>
          {mode === 'upcoming' ? 'RTA' : 'RTA'}{' '}
          <span className={mode === 'upcoming' ? 'font-medium text-slate-700' : 'text-slate-500'}>
            {rtaStr}
          </span>
        </span>
      )}
      {countdown && (
        <span className="ml-auto font-sans text-[10px] font-medium text-slate-500">
          {countdown}
        </span>
      )}
    </div>
  );
}

export function TelemetryCard({
  vehicle,
  route,
  routeLoading,
  followSelected,
  onToggleFollow,
  onFitRoute,
  onSelectStop,
  onClose,
}: TelemetryCardProps) {
  const [showPrevious, setShowPrevious] = useState(true);
  const feedId = vehicle.meta?.source || vehicle.id.split(':')[0] || undefined;

  const handleStopClick = (stop: RouteStopInfo) => {
    onSelectStop?.({
      stopId: stop.id,
      stopCode: stop.code,
      stopName: stop.name,
      feedId,
      lat: stop.lat,
      lon: stop.lon,
    });
  };

  const theme = CATEGORY_THEMES[vehicle.type];
  const isAviationOrMarine = vehicle.type === 'aircraft' || vehicle.type === 'ship';
  const isSurfaceTransit =
    vehicle.type === 'bus' ||
    vehicle.type === 'tram' ||
    vehicle.type === 'metro' ||
    vehicle.type === 'train';

  const speedPrimary = isAviationOrMarine
    ? `${Math.round(vehicle.speed * 1.94384)} kts`
    : `${Math.round(vehicle.speed * 3.6)} km/h`;

  const cardinal = formatCardinalDirection(vehicle.heading);
  const delayStatus = isSurfaceTransit ? formatDelayStatus(route?.delaySec) : null;

  const previousStops = route?.previousStops ?? [];
  const upcomingPreview = route?.upcomingStops.slice(0, 6) ?? [];

  const canFitRoute = Boolean(
    route && (route.shape.length >= 2 || route.trail.length >= 2),
  );

  return (
    <div className="pointer-events-auto fixed top-4 right-4 z-20 w-[336px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-5.5rem)] overflow-y-auto rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-lg shadow-slate-900/5 backdrop-blur-md">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${theme.badgeClass}`}
            >
              <VehicleGlyph
                type={vehicle.type}
                isHelicopter={vehicle.meta?.isHelicopter}
                className="h-3 w-3"
              />
              {vehicle.meta?.isHelicopter ? 'Elicottero' : theme.singularLabel}
            </span>

            {delayStatus && (
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                  delayStatus.tone === 'ontime'
                    ? 'bg-emerald-50 text-emerald-700'
                    : delayStatus.tone === 'late'
                      ? 'bg-amber-50 text-amber-700'
                      : delayStatus.tone === 'early'
                        ? 'bg-sky-50 text-sky-700'
                        : 'bg-slate-100 text-slate-500'
                }`}
              >
                {delayStatus.label}
              </span>
            )}
          </div>

          <h2 className="mt-1.5 truncate text-base font-semibold tracking-tight text-slate-900">
            {vehicle.callsign}
          </h2>
          <p className="truncate text-[11px] text-slate-500">
            {vehicle.meta?.operator || 'Live'}
            {vehicle.meta?.city ? ` · ${vehicle.meta.city}` : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          aria-label="Chiudi scheda"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Transit Route, Destination, Previous Stops (ETA/RTA) & Upcoming Stops (ETA/RTA) */}
      {isSurfaceTransit && (
        <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3">
          {routeLoading && !route ? (
            <div className="flex items-center gap-2 text-xs text-slate-400 animate-pulse">
              <span className="h-2 w-2 rounded-full bg-slate-300" />
              Caricamento percorso e fermate...
            </div>
          ) : route && (route.destination || route.nextStop || route.routeLongName || previousStops.length > 0) ? (
            <div className="space-y-2.5">
              {/* Final Destination / Capolinea */}
              {(route.destination || route.routeLongName) && (
                <div>
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                    Direzione
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="truncate">
                      {route.destination || route.routeLongName}
                    </span>
                  </div>
                </div>
              )}

              {/* Previous / Passed Stops with ETA & RTA */}
              {previousStops.length > 0 && (
                <div className="pt-1.5 border-t border-slate-200/70">
                  <button
                    type="button"
                    onClick={() => setShowPrevious((v) => !v)}
                    className="flex w-full items-center justify-between text-[10px] font-medium uppercase tracking-wider text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <span>Fermate precedenti ({previousStops.length})</span>
                    {showPrevious ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>

                  {showPrevious && (
                    <ol className="mt-1.5 relative ml-1.5 border-l border-slate-200/80 space-y-1 max-h-40 overflow-y-auto pr-1">
                      {previousStops.map((stop, idx) => (
                        <li key={`prev-${stop.id}-${idx}`} className="pl-2.5 relative">
                          <span className="absolute -left-[4px] top-2 h-1.5 w-1.5 rounded-full bg-slate-300" />
                          <button
                            type="button"
                            onClick={() => handleStopClick(stop)}
                            className="w-full rounded-lg px-1.5 py-0.5 text-left transition hover:bg-white hover:shadow-2xs cursor-pointer"
                            title="Clicca per vedere tutti i mezzi a questa fermata"
                          >
                            <div className="truncate text-[11px] font-medium text-slate-600 hover:text-slate-900">
                              {stop.name}
                            </div>
                            <StopTimesRow stop={stop} mode="passed" />
                          </button>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}

              {/* Upcoming Stops Timeline with ETA & Real-Time Arrive (RTA) */}
              {upcomingPreview.length > 0 ? (
                <div className="pt-1.5 border-t border-slate-200/70">
                  <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-slate-400">
                    <span>Prossime fermate</span>
                    <span className="font-normal normal-case text-slate-400">ETA · Real-Time</span>
                  </div>
                  <ol className="relative ml-1.5 border-l border-slate-200 space-y-1">
                    {upcomingPreview.map((stop, idx) => (
                      <li key={`next-${stop.id}-${idx}`} className="pl-2.5 relative">
                        <span
                          className={`absolute -left-[4.5px] top-2 h-2 w-2 rounded-full border ${
                            idx === 0
                              ? `${theme.dotClass} border-white ring-2 ring-slate-200`
                              : 'bg-white border-slate-300'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => handleStopClick(stop)}
                          className="w-full rounded-lg px-1.5 py-1 text-left transition hover:bg-white hover:shadow-2xs cursor-pointer"
                          title="Clicca per vedere tutti i mezzi a questa fermata"
                        >
                          <div
                            className={`truncate text-xs ${
                              idx === 0
                                ? 'font-semibold text-slate-900'
                                : 'text-slate-700 hover:text-slate-950'
                            }`}
                          >
                            {stop.name}
                          </div>
                          <StopTimesRow stop={stop} mode="upcoming" />
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : (
                route.routeLongName &&
                route.destination &&
                route.routeLongName !== route.destination && (
                  <div className="text-[11px] text-slate-500 truncate">
                    {route.routeLongName}
                  </div>
                )
              )}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">
              {vehicle.meta?.routeId
                ? `Linea ${vehicle.meta.routeId} in servizio attivo`
                : 'Mezzo in servizio attivo'}
            </div>
          )}
        </div>
      )}

      {/* Minimal Metrics Strip */}
      <div className="mt-3 grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded-xl bg-slate-50/80 px-2 py-2 border border-slate-100">
          <div className="text-[10px] text-slate-400">Velocita</div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-slate-800">
            {speedPrimary}
          </div>
        </div>

        <div className="rounded-xl bg-slate-50/80 px-2 py-2 border border-slate-100">
          <div className="text-[10px] text-slate-400">Rotta</div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-slate-800">
            {Math.round(vehicle.heading)}° {cardinal}
          </div>
        </div>

        <div className="rounded-xl bg-slate-50/80 px-2 py-2 border border-slate-100">
          <div className="text-[10px] text-slate-400">
            {vehicle.type === 'aircraft' ? 'Quota' : 'Dettaglio'}
          </div>
          <div className="mt-0.5 truncate font-mono text-xs font-semibold text-slate-800">
            {vehicle.type === 'aircraft'
              ? `${Math.round(vehicle.altitude).toLocaleString('it-IT')} m`
              : vehicle.meta?.routeId ||
                vehicle.meta?.mmsi ||
                vehicle.id.split(':').pop()}
          </div>
        </div>
      </div>

      {/* Enriched Aviation Card: Photo, Origin -> Destination, Progress & Airframe */}
      {vehicle.type === 'aircraft' && (
        <div className="mt-3 space-y-2.5">
          {routeLoading && !route?.flightInfo ? (
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 flex items-center gap-2 text-xs text-slate-400 animate-pulse">
              <span className="h-2 w-2 rounded-full bg-slate-300" />
              Caricamento rotta e dettagli aeromobile...
            </div>
          ) : (
            route?.flightInfo && (
              <>
                {(route.flightInfo.photoUrl || route.flightInfo.photoThumbUrl) && (
                  <div className="relative overflow-hidden rounded-xl border border-slate-200/80 bg-slate-100">
                    <img
                      src={route.flightInfo.photoUrl || route.flightInfo.photoThumbUrl}
                      alt={vehicle.callsign}
                      className="h-36 w-full object-cover"
                      loading="lazy"
                    />
                    {(route.flightInfo.photoAuthor || route.flightInfo.photoLink) && (
                      <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded-full bg-slate-900/70 px-2 py-0.5 text-[9px] text-white backdrop-blur-xs">
                        <span>{route.flightInfo.photoAuthor || 'Planespotters'}</span>
                        {route.flightInfo.photoLink && (
                          <a
                            href={route.flightInfo.photoLink}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:text-sky-300"
                            aria-label="Apri foto originale"
                          >
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {route.flightInfo.originAirport && route.flightInfo.destinationAirport && (
                  <div className="rounded-xl border border-slate-100 bg-slate-50/85 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 text-[10px] text-slate-400">
                          <PlaneTakeoff className="h-3 w-3" />
                          <span>Partenza</span>
                        </div>
                        <div className="font-mono text-base font-bold text-slate-900">
                          {route.flightInfo.originAirport.iata ||
                            route.flightInfo.originAirport.icao}
                        </div>
                        <div className="truncate text-[10px] text-slate-500">
                          {route.flightInfo.originAirport.city ||
                            route.flightInfo.originAirport.name}
                        </div>
                      </div>

                      <div className="flex flex-col items-center px-1 text-slate-400">
                        <ArrowRight className="h-4 w-4" />
                        {route.flightInfo.totalDistanceKm !== undefined && (
                          <span className="mt-0.5 font-mono text-[9px]">
                            {route.flightInfo.totalDistanceKm.toLocaleString('it-IT')} km
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 text-right">
                        <div className="flex items-center justify-end gap-1 text-[10px] text-slate-400">
                          <span>Arrivo</span>
                          <PlaneLanding className="h-3 w-3" />
                        </div>
                        <div className="font-mono text-base font-bold text-slate-900">
                          {route.flightInfo.destinationAirport.iata ||
                            route.flightInfo.destinationAirport.icao}
                        </div>
                        <div className="truncate text-[10px] text-slate-500">
                          {route.flightInfo.destinationAirport.city ||
                            route.flightInfo.destinationAirport.name}
                        </div>
                      </div>
                    </div>

                    {route.flightInfo.progressPct !== undefined && (
                      <div className="mt-2.5">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full rounded-full bg-[#3b7197] transition-all"
                            style={{ width: `${route.flightInfo.progressPct}%` }}
                          />
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[10px] font-mono text-slate-500">
                          <span>{route.flightInfo.flownDistanceKm} km percorsi</span>
                          {route.flightInfo.estimatedArrivalMs && (
                            <span>
                              ETA {formatClockTime(route.flightInfo.estimatedArrivalMs)}
                            </span>
                          )}
                          <span>-{route.flightInfo.remainingDistanceKm} km</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600 space-y-1">
                  {route.flightInfo.airline && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Compagnia</span>
                      <span className="truncate font-medium text-slate-800">
                        {route.flightInfo.airline}
                      </span>
                    </div>
                  )}
                  {(route.flightInfo.aircraftModel || vehicle.meta?.aircraftType) && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Aeromobile</span>
                      <span className="truncate font-mono font-medium text-slate-800">
                        {route.flightInfo.aircraftModel || vehicle.meta?.aircraftType}
                      </span>
                    </div>
                  )}
                  {(route.flightInfo.registration || vehicle.meta?.registration) && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Registrazione</span>
                      <span className="font-mono font-medium text-slate-800">
                        {route.flightInfo.registration || vehicle.meta?.registration}
                      </span>
                    </div>
                  )}
                  {route.flightInfo.country && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Paese</span>
                      <span className="truncate text-slate-700">{route.flightInfo.country}</span>
                    </div>
                  )}
                </div>
              </>
            )
          )}
        </div>
      )}

      {/* Marine compact metadata line */}
      {vehicle.type === 'ship' && vehicle.meta?.mmsi && (
        <div className="mt-2.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
          <span>
            MMSI <strong className="font-mono text-slate-700">{vehicle.meta.mmsi}</strong>
          </span>
        </div>
      )}

      {/* Action Buttons */}
      <div className="mt-3 flex items-center gap-2">
        {canFitRoute && (
          <button
            type="button"
            onClick={onFitRoute}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5 text-slate-400" />
            Inquadra linea
          </button>
        )}

        <button
          type="button"
          onClick={onToggleFollow}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium transition cursor-pointer ${
            followSelected
              ? 'border-slate-800 bg-slate-800 text-white'
              : 'border-slate-200 bg-slate-100/90 text-slate-700 hover:bg-slate-200/70 hover:text-slate-900'
          }`}
        >
          <Crosshair className="h-3.5 w-3.5" />
          {followSelected ? 'Seguendo' : 'Segui mezzo'}
        </button>
      </div>
    </div>
  );
}
