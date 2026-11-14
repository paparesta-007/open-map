import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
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
  MediaPhoto,
  RouteStopInfo,
  StopSelection,
  VehicleRecord,
  VehicleRouteDetails,
} from '../types';
import { formatCardinalDirection } from '../utils/interpolation';
import {
  formatClockTime,
  formatDelayStatus,
} from '../utils/routeFormatting';
import { OperatorBadge, resolveOperatorLogo, resolveRailServiceLabel } from '../utils/operatorLogos';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';

interface TelemetryCardProps {
  vehicle: VehicleRecord;
  route: VehicleRouteDetails | null;
  routeLoading: boolean;
  followSelected: boolean;
  onToggleFollow: () => void;
  onFitRoute: () => void;
  onSelectStop?: (stop: StopSelection) => void;
  onSelectAirport?: (code: string) => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onShare?: () => void;
  onOpenLineTimetable?: (feedId: string, line: string) => void;
  onClose: () => void;
}

function StopScheduleTime({
  stop,
  mode,
  isCancelled,
  routeDelaySec,
}: {
  stop: RouteStopInfo;
  mode: 'passed' | 'upcoming';
  isCancelled?: boolean;
  routeDelaySec?: number;
}) {
  const scheduledStr = formatClockTime(stop.scheduledTimeMs ?? stop.arrivalTimeMs ?? stop.realTimeMs);
  const actualStr = formatClockTime(stop.realTimeMs ?? stop.arrivalTimeMs ?? stop.scheduledTimeMs);
  const isDelayed =
    Boolean(isCancelled) ||
    (stop.delaySec ?? 0) > 45 ||
    (stop.realTimeMs != null &&
      stop.scheduledTimeMs != null &&
      stop.realTimeMs - stop.scheduledTimeMs > 45_000) ||
    (stop.realTimeMs == null &&
      stop.scheduledTimeMs == null &&
      (routeDelaySec ?? 0) > 45);

  return (
    <span className="shrink-0 flex items-center gap-1.5 font-mono text-[11px]">
      {isDelayed && scheduledStr && actualStr && scheduledStr !== actualStr ? (
        <>
          <span className="line-through text-neutral-400">{scheduledStr}</span>
          <span className="font-bold text-[#DC2626]">{actualStr}</span>
        </>
      ) : isDelayed ? (
        <span className="font-bold text-[#DC2626]">{actualStr ?? scheduledStr ?? '--:--'}</span>
      ) : (
        <span
          className={
            mode === 'upcoming' ? 'font-medium text-neutral-800' : 'text-neutral-500'
          }
        >
          {scheduledStr ?? '--:--'}
        </span>
      )}
    </span>
  );
}

function PhotoCarousel({
  photos,
  alt,
  fallbackAuthor,
  resetKey,
}: {
  photos: MediaPhoto[];
  alt: string;
  fallbackAuthor: string;
  resetKey: string;
}) {
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [resetKey]);

  if (photos.length === 0) return null;
  const safeIdx = Math.min(idx, photos.length - 1);
  const current = photos[safeIdx];

  return (
    <div className="relative overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100 group">
      <img
        src={current.url || current.thumbUrl}
        alt={`${alt} (${safeIdx + 1}/${photos.length})`}
        className="h-44 w-full object-cover transition-opacity"
        loading="lazy"
      />

      {photos.length > 1 && (
        <>
          <button
            type="button"
            onClick={() => setIdx((safeIdx - 1 + photos.length) % photos.length)}
            className="absolute left-2 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-xs transition hover:bg-black/85 cursor-pointer"
            aria-label="Foto precedente"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setIdx((safeIdx + 1) % photos.length)}
            className="absolute right-2 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-xs transition hover:bg-black/85 cursor-pointer"
            aria-label="Foto successiva"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <div className="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-mono text-white backdrop-blur-xs">
            <span>
              {safeIdx + 1}/{photos.length}
            </span>
          </div>
        </>
      )}

      {(current.author || current.link || fallbackAuthor) && (
        <div className="absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-0.5 text-[10px] text-white backdrop-blur-xs max-w-[65%]">
          <span className="truncate">{current.author || fallbackAuthor}</span>
          {current.link && (
            <a
              href={current.link}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 hover:text-sky-300"
              aria-label="Apri foto originale"
            >
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          )}
        </div>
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
  onSelectAirport,
  isFavorite,
  onToggleFavorite,
  onShare,
  onOpenLineTimetable,
  onClose,
}: TelemetryCardProps) {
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
  const opLogo = resolveOperatorLogo({
    vehicleType: vehicle.type,
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: vehicle.meta?.routeId,
    routeId: vehicle.meta?.rawRouteId,
    source: vehicle.meta?.source,
  });
  const railServiceLabel = resolveRailServiceLabel({
    vehicleType: vehicle.type,
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: route?.routeShortName || vehicle.meta?.routeId,
    routeId: vehicle.meta?.rawRouteId,
    source: vehicle.meta?.source,
  });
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
  const delayStatus = isSurfaceTransit
    ? formatDelayStatus(route?.delaySec, route?.isCancelled)
    : null;

  const previousStops = route?.previousStops ?? [];
  const upcomingPreview = route?.upcomingStops ?? [];
  const [showAllPrevious, setShowAllPrevious] = useState(false);

  useEffect(() => {
    setShowAllPrevious(false);
  }, [vehicle.id]);

  const hiddenPreviousCount = previousStops.length > 1 ? previousStops.length - 1 : 0;
  const visiblePreviousStops =
    hiddenPreviousCount > 0 && !showAllPrevious ? previousStops.slice(-1) : previousStops;
  const nextStopInfo = upcomingPreview[0] ?? null;

  const statusTextClasses = !delayStatus
    ? ''
    : delayStatus.tone === 'cancelled' || delayStatus.tone === 'late'
      ? 'text-[#DC2626]'
      : delayStatus.tone === 'early'
        ? 'text-[#0284C7]'
        : 'text-[#15803D]';

  const canFitRoute = Boolean(
    route && (route.shape.length >= 2 || route.trail.length >= 2),
  );

  return (
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[376px] max-w-[100vw] flex-col border-l border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-2xl shadow-black/10">
      {/* Pinned Drawer Header */}
      <div className="shrink-0 border-b border-neutral-200 bg-[#ffffff] px-5 pt-4 pb-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {opLogo ? (
              <OperatorBadge info={opLogo} size="circle" />
            ) : (
              <span
                className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border ${theme.badgeClass}`}
              >
                <VehicleGlyph
                  type={vehicle.type}
                  isHelicopter={vehicle.meta?.isHelicopter}
                  inverted
                  className="h-5 w-5"
                />
              </span>
            )}

            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold leading-tight tracking-tight text-neutral-900">
                {vehicle.callsign}
              </h2>
              {(railServiceLabel || delayStatus) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                  {railServiceLabel && (
                    <span className="text-neutral-600">{railServiceLabel}</span>
                  )}
                  {railServiceLabel && delayStatus && (
                    <span className="text-neutral-400">·</span>
                  )}
                  {delayStatus && (
                    <span className={statusTextClasses}>{delayStatus.label}</span>
                  )}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full p-1.5 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            aria-label="Chiudi scheda"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <CardActionBar
          isFavorite={isFavorite}
          onToggleFavorite={onToggleFavorite}
          onShare={onShare}
        />

        {isSurfaceTransit &&
          onOpenLineTimetable &&
          feedId &&
          (route?.routeShortName || vehicle.meta?.routeId) && (
            <button
              type="button"
              onClick={() =>
                onOpenLineTimetable(feedId, route?.routeShortName || vehicle.meta!.routeId!)
              }
              className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100 cursor-pointer"
              title="Visualizza tabella oraria completa e fermate della linea"
            >
              <CalendarClock className="h-3.5 w-3.5 shrink-0" />
              <span>Orari completi linea {route?.routeShortName || vehicle.meta?.routeId}</span>
            </button>
          )}

        {/* Minimal Metrics Strip */}
        {isSurfaceTransit ? (
          <div className="mt-3.5 grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-center">
              <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Velocità
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-neutral-900">
                {speedPrimary}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-center">
              <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                {nextStopInfo ? 'Prossima' : 'Servizio'}
              </div>
              <div className="mt-0.5 truncate text-xs font-semibold text-neutral-900">
                {nextStopInfo?.name ||
                  (typeof route?.nextStop === 'string' ? route.nextStop : route?.nextStop?.name) ||
                  route?.destination ||
                  'Attivo'}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-3.5 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-2 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Velocità
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-neutral-900">
                {speedPrimary}
              </div>
            </div>

            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-2 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Rotta
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold text-neutral-900">
                {Math.round(vehicle.heading)}° {cardinal}
              </div>
            </div>

            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-2 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                {vehicle.type === 'aircraft' ? 'Quota' : 'MMSI'}
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold text-neutral-900">
                {vehicle.type === 'aircraft'
                  ? `${Math.round(vehicle.altitude).toLocaleString('it-IT')} m`
                  : vehicle.meta?.mmsi || vehicle.id.split(':').pop()}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto bg-[#ffffff] px-5 py-4 space-y-4">
        {/* Transit Route, Destination, Previous Stops (ETA/RTA) & Upcoming Stops (ETA/RTA) */}
        {isSurfaceTransit && (
          <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5">
            {routeLoading && !route ? (
              <div className="flex items-center gap-2 text-xs text-neutral-500 animate-pulse">
                <span className="h-2 w-2 rounded-full bg-neutral-400" />
                Caricamento percorso e fermate...
              </div>
            ) : route && (route.destination || route.nextStop || route.routeLongName || previousStops.length > 0 || upcomingPreview.length > 0) ? (
              <div className="space-y-3">
                {/* Final Destination / Capolinea */}
                {(route.destination || route.routeLongName) && (
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                      Direzione
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
                      <ArrowRight className="h-4 w-4 shrink-0" style={{ color: theme.hex }} />
                      <span className="truncate">
                        {route.destination || route.routeLongName}
                      </span>
                    </div>
                  </div>
                )}

                {/* Unified Roadmap: Passed Stops -> Live Position Row -> Upcoming Stops */}
                {(previousStops.length > 0 || upcomingPreview.length > 0) ? (
                  <div className="border-t border-neutral-200 pt-2.5">
                    <div className="mb-2.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-neutral-600">
                      <span>Percorso e fermate ({previousStops.length + upcomingPreview.length})</span>
                    </div>

                    <div className="relative ml-2">
                      {hiddenPreviousCount > 0 && (
                        <div className="mb-2 pl-3.5">
                          <button
                            type="button"
                            onClick={() => setShowAllPrevious((v) => !v)}
                            aria-expanded={showAllPrevious}
                            className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:border-neutral-300 hover:bg-neutral-50 cursor-pointer"
                          >
                            {showAllPrevious ? (
                              <>
                                <ChevronUp className="h-3.5 w-3.5 text-neutral-500" />
                                Nascondi {hiddenPreviousCount}{' '}
                                {hiddenPreviousCount === 1
                                  ? 'fermata precedente'
                                  : 'fermate precedenti'}
                              </>
                            ) : (
                              <>
                                <ChevronDown className="h-3.5 w-3.5 text-neutral-500" />
                                Mostra altre {hiddenPreviousCount}{' '}
                                {hiddenPreviousCount === 1
                                  ? 'fermata precedente'
                                  : 'fermate precedenti'}
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {/* Passed segment with thick lightened vertical bar */}
                      {visiblePreviousStops.length > 0 && (
                        <ol
                          className="border-l-[3px] space-y-1 pb-2"
                          style={{ borderColor: `${theme.hex}4D` }}
                        >
                          {visiblePreviousStops.map((stop, idx) => (
                            <li key={`prev-${stop.id}-${idx}`} className="pl-3.5 relative">
                              <span
                                className="absolute -left-[6px] top-2.5 h-2.5 w-2.5 rounded-full border-2 bg-white"
                                style={{ borderColor: `${theme.hex}75` }}
                              />
                              <button
                                type="button"
                                onClick={() => handleStopClick(stop)}
                                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left opacity-75 transition hover:bg-white hover:opacity-100 cursor-pointer"
                                title="Clicca per vedere tutti i mezzi e le rotte"
                              >
                                <span className="truncate text-xs font-medium text-neutral-600">
                                  {stop.name}
                                </span>
                                <StopScheduleTime
                                  stop={stop}
                                  mode="passed"
                                  isCancelled={route.isCancelled}
                                  routeDelaySec={route.delaySec}
                                />
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}

                      {/* Single unified inline row showing exact current position of the vehicle */}
                      <div
                        className="relative border-l-[3px] pl-3.5 py-1.5"
                        style={{ borderColor: theme.hex }}
                      >
                        <span
                          className="absolute -left-[7.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-white shadow-xs animate-pulse"
                          style={{ backgroundColor: theme.hex }}
                        />
                        <div
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-2xs"
                          style={{ backgroundColor: theme.hex }}
                        >
                          <span className="truncate">Posizione attuale</span>
                          <span className="shrink-0 font-mono text-[10px]">
                            {Math.round(vehicle.speed * 3.6)} km/h
                          </span>
                        </div>
                      </div>

                      {/* Upcoming segment with thick vivid vertical bar */}
                      {upcomingPreview.length > 0 && (
                        <ol
                          className="border-l-[3px] space-y-1.5 pt-1.5"
                          style={{ borderColor: theme.hex }}
                        >
                          {upcomingPreview.map((stop, idx) => (
                            <li key={`next-${stop.id}-${idx}`} className="pl-3.5 relative">
                              <span
                                className={`absolute -left-[6px] top-2.5 h-2.5 w-2.5 rounded-full border-2 ${
                                  idx === 0 ? 'ring-2 ring-neutral-200' : 'bg-white'
                                }`}
                                style={{
                                  borderColor: theme.hex,
                                  backgroundColor: idx === 0 ? theme.hex : '#ffffff',
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => handleStopClick(stop)}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-white cursor-pointer ${
                                  idx === 0 ? 'bg-white shadow-2xs ring-1 ring-neutral-200' : ''
                                }`}
                                title="Clicca per vedere tutti i mezzi e le rotte"
                              >
                                <span
                                  className={`truncate text-xs ${
                                    idx === 0
                                      ? 'font-bold text-neutral-950'
                                      : 'font-medium text-neutral-800 hover:text-black'
                                  }`}
                                >
                                  {stop.name}
                                  {(() => {
                                    const plat = /:(?:platform|p):([A-Za-z0-9]+)/i.exec(stop.id)?.[1];
                                    return plat ? (
                                      <span className="ml-1.5 rounded bg-neutral-100 px-1 py-0.2 font-mono text-[10px] font-semibold text-neutral-700">
                                        Bin. {plat}
                                      </span>
                                    ) : null;
                                  })()}
                                </span>
                                <StopScheduleTime
                                  stop={stop}
                                  mode="upcoming"
                                  isCancelled={route.isCancelled}
                                  routeDelaySec={route.delaySec}
                                />
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  </div>
                ) : (
                  route.routeLongName &&
                  route.destination &&
                  route.routeLongName !== route.destination && (
                    <div className="text-xs text-neutral-600 truncate">
                      {route.routeLongName}
                    </div>
                  )
                )}
              </div>
            ) : (
              <div className="text-xs text-neutral-600">
                {vehicle.meta?.routeId
                  ? `Linea ${vehicle.meta.routeId} in servizio attivo`
                  : 'Mezzo in servizio attivo'}
              </div>
            )}
          </div>
        )}

        {/* Enriched Aviation Card: Photo, Origin -> Destination, Progress & Airframe */}
        {vehicle.type === 'aircraft' && (
          <div className="space-y-3">
            {routeLoading && !route?.flightInfo ? (
              <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3.5 flex items-center gap-2 text-xs text-neutral-500 animate-pulse">
                <span className="h-2 w-2 rounded-full bg-neutral-400" />
                Caricamento rotta e dettagli aeromobile...
              </div>
            ) : (
              route?.flightInfo && (
                <>
                  {(() => {
                    const fi = route.flightInfo;
                    const photos: MediaPhoto[] =
                      fi.photos && fi.photos.length > 0
                        ? fi.photos
                        : fi.photoUrl || fi.photoThumbUrl
                          ? [
                              {
                                url: (fi.photoUrl || fi.photoThumbUrl)!,
                                thumbUrl: fi.photoThumbUrl,
                                author: fi.photoAuthor,
                                link: fi.photoLink,
                              },
                            ]
                          : [];
                    return (
                      <PhotoCarousel
                        photos={photos}
                        alt={vehicle.callsign}
                        fallbackAuthor="Planespotters"
                        resetKey={vehicle.id}
                      />
                    );
                  })()}

                  {route.flightInfo.originAirport && route.flightInfo.destinationAirport && (
                    <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const code =
                              route.flightInfo?.originAirport?.iata ||
                              route.flightInfo?.originAirport?.icao;
                            if (code) onSelectAirport?.(code);
                          }}
                          className="min-w-0 rounded-lg px-1.5 py-1 text-left transition hover:bg-white cursor-pointer"
                          title="Apri tabellone Partenze / Arrivi aeroportuale"
                        >
                          <div className="flex items-center gap-1 text-[10px] font-medium uppercase text-neutral-500">
                            <PlaneTakeoff className="h-3 w-3" />
                            <span>Partenza</span>
                          </div>
                          <div className="font-mono text-lg font-bold text-neutral-900 underline decoration-neutral-300 underline-offset-2">
                            {route.flightInfo.originAirport.iata ||
                              route.flightInfo.originAirport.icao}
                          </div>
                          <div className="truncate text-[11px] text-neutral-600">
                            {route.flightInfo.originAirport.city ||
                              route.flightInfo.originAirport.name}
                          </div>
                        </button>

                        <div className="flex flex-col items-center px-1 text-neutral-500">
                          <ArrowRight className="h-4 w-4" style={{ color: theme.hex }} />
                          {route.flightInfo.totalDistanceKm !== undefined && (
                            <span className="mt-0.5 font-mono text-[10px]">
                              {route.flightInfo.totalDistanceKm.toLocaleString('it-IT')} km
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            const code =
                              route.flightInfo?.destinationAirport?.iata ||
                              route.flightInfo?.destinationAirport?.icao;
                            if (code) onSelectAirport?.(code);
                          }}
                          className="min-w-0 rounded-lg px-1.5 py-1 text-right transition hover:bg-white cursor-pointer"
                          title="Apri tabellone Partenze / Arrivi aeroportuale"
                        >
                          <div className="flex items-center justify-end gap-1 text-[10px] font-medium uppercase text-neutral-500">
                            <span>Arrivo</span>
                            <PlaneLanding className="h-3 w-3" />
                          </div>
                          <div className="font-mono text-lg font-bold text-neutral-900 underline decoration-neutral-300 underline-offset-2">
                            {route.flightInfo.destinationAirport.iata ||
                              route.flightInfo.destinationAirport.icao}
                          </div>
                          <div className="truncate text-[11px] text-neutral-600">
                            {route.flightInfo.destinationAirport.city ||
                              route.flightInfo.destinationAirport.name}
                          </div>
                        </button>
                      </div>

                      {route.flightInfo.progressPct !== undefined && (
                        <div className="mt-3">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200">
                            <div
                              className="h-full rounded-full bg-[#E11D48] transition-all"
                              style={{ width: `${route.flightInfo.progressPct}%` }}
                            />
                          </div>
                          <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-neutral-600">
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

                  <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-xs text-neutral-700 space-y-1.5">
                    {route.flightInfo.airline && (
                      <div className="flex justify-between gap-2">
                        <span className="text-neutral-500">Compagnia</span>
                        <span className="truncate font-medium text-neutral-900">
                          {route.flightInfo.airline}
                        </span>
                      </div>
                    )}
                    {(route.flightInfo.aircraftModel || vehicle.meta?.aircraftType) && (
                      <div className="flex justify-between gap-2">
                        <span className="text-neutral-500">Aeromobile</span>
                        <span className="truncate font-mono font-medium text-neutral-900">
                          {route.flightInfo.aircraftModel || vehicle.meta?.aircraftType}
                        </span>
                      </div>
                    )}
                    {(route.flightInfo.registration || vehicle.meta?.registration) && (
                      <div className="flex justify-between gap-2">
                        <span className="text-neutral-500">Registrazione</span>
                        <span className="font-mono font-medium text-neutral-900">
                          {route.flightInfo.registration || vehicle.meta?.registration}
                        </span>
                      </div>
                    )}
                    {route.flightInfo.country && (
                      <div className="flex justify-between gap-2">
                        <span className="text-neutral-500">Paese</span>
                        <span className="truncate text-neutral-800">{route.flightInfo.country}</span>
                      </div>
                    )}
                  </div>
                </>
              )
            )}
          </div>
        )}

        {/* Marine vessel photo + technical AIS telemetry card */}
        {vehicle.type === 'ship' && (
          <div className="space-y-3">
            {routeLoading && !route?.shipInfo && (
              <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3.5 flex items-center gap-2 text-xs text-neutral-500 animate-pulse">
                <span className="h-2 w-2 rounded-full bg-neutral-400" />
                Caricamento foto e dati AIS nave...
              </div>
            )}

            {(() => {
              const si = route?.shipInfo;
              if (!si) return null;
              const photos: MediaPhoto[] =
                si.photos && si.photos.length > 0
                  ? si.photos
                  : si.photoUrl || si.photoThumbUrl
                    ? [
                        {
                          url: (si.photoUrl || si.photoThumbUrl)!,
                          thumbUrl: si.photoThumbUrl,
                          author: si.photoAuthor,
                          link: si.photoLink,
                        },
                      ]
                    : [];
              return (
                <PhotoCarousel
                  photos={photos}
                  alt={vehicle.callsign}
                  fallbackAuthor="Wikimedia Commons"
                  resetKey={vehicle.id}
                />
              );
            })()}

            {(vehicle.meta?.mmsi ||
              vehicle.meta?.destination ||
              route?.shipInfo?.imo ||
              route?.shipInfo?.shipTypeName ||
              route?.shipInfo?.lengthM) && (
              <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 space-y-1.5 text-xs text-neutral-600">
                {(route?.shipInfo?.destination || vehicle.meta?.destination) && (
                  <div className="flex items-center justify-between gap-2">
                    <span>Destinazione AIS</span>
                    <strong className="truncate font-medium text-neutral-900">
                      {route?.shipInfo?.destination || vehicle.meta?.destination}
                    </strong>
                  </div>
                )}
                {route?.shipInfo?.eta && (
                  <div className="flex items-center justify-between gap-2">
                    <span>ETA porto</span>
                    <span className="font-mono text-neutral-900">{route.shipInfo.eta}</span>
                  </div>
                )}
                {route?.shipInfo?.shipTypeName && (
                  <div className="flex items-center justify-between gap-2">
                    <span>Tipologia</span>
                    <span className="font-medium text-neutral-900">
                      {route.shipInfo.shipTypeName}
                    </span>
                  </div>
                )}
                {(route?.shipInfo?.lengthM || route?.shipInfo?.beamM) && (
                  <div className="flex items-center justify-between gap-2">
                    <span>Dimensioni</span>
                    <span className="font-mono text-neutral-900">
                      {route.shipInfo.lengthM ?? '?'} × {route.shipInfo.beamM ?? '?'} m
                      {route.shipInfo.draughtM ? ` · pesc. ${route.shipInfo.draughtM} m` : ''}
                    </span>
                  </div>
                )}
                {(route?.shipInfo?.flag || route?.shipInfo?.callsign) && (
                  <div className="flex items-center justify-between gap-2">
                    <span>Bandiera / Callsign</span>
                    <span className="font-mono text-neutral-900">
                      {[route.shipInfo.flag, route.shipInfo.callsign].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                )}
                {(route?.shipInfo?.mmsi || vehicle.meta?.mmsi || route?.shipInfo?.imo) && (
                  <div className="flex items-center justify-between gap-2">
                    <span>Identificativo</span>
                    <strong className="font-mono text-neutral-900">
                      {[
                        (route?.shipInfo?.mmsi || vehicle.meta?.mmsi) &&
                          `MMSI ${route?.shipInfo?.mmsi || vehicle.meta?.mmsi}`,
                        route?.shipInfo?.imo && `IMO ${route.shipInfo.imo}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </strong>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pinned Bottom Action Bar */}
      <div className="shrink-0 border-t border-neutral-200 bg-[#ffffff] px-5 py-3.5 flex items-center gap-2.5">
        {canFitRoute && (
          <button
            type="button"
            onClick={onFitRoute}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-neutral-300 bg-[#ffffff] px-3 py-2 text-xs font-medium text-neutral-800 transition hover:bg-neutral-50 hover:text-neutral-950 cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5 text-neutral-500" />
            Inquadra linea
          </button>
        )}

        <button
          type="button"
          onClick={onToggleFollow}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition cursor-pointer ${
            followSelected
              ? 'border-neutral-900 bg-neutral-900 text-white'
              : 'border-neutral-300 bg-neutral-100 text-neutral-800 hover:bg-neutral-200/80 hover:text-neutral-950'
          }`}
        >
          <Crosshair className="h-3.5 w-3.5" />
          {followSelected ? 'Seguendo' : 'Segui mezzo'}
        </button>
      </div>
    </aside>
  );
}
