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
import {
  OperatorBadge,
  resolveOperatorLogo,
  resolveRailServiceLabel,
  resolveRoadmapColor,
} from '../utils/operatorLogos';
import { MetroLineBadge, resolveMetroLineVisual } from '../utils/metroIcons';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';
import { ResponsiveSheet } from './ResponsiveSheet';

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

function computeStopTiming(
  stop: RouteStopInfo,
  isCancelled?: boolean,
  routeDelaySec?: number,
) {
  const scheduledStr = formatClockTime(stop.scheduledTimeMs ?? stop.arrivalTimeMs ?? stop.realTimeMs);
  const actualStr = formatClockTime(stop.realTimeMs ?? stop.arrivalTimeMs ?? stop.scheduledTimeMs);
  const rawDelaySec =
    stop.delaySec ??
    (stop.realTimeMs != null && stop.scheduledTimeMs != null
      ? Math.round((stop.realTimeMs - stop.scheduledTimeMs) / 1000)
      : stop.realTimeMs == null && stop.scheduledTimeMs == null
        ? routeDelaySec
        : undefined);
  const delayMin =
    rawDelaySec !== undefined && Math.abs(rawDelaySec) >= 45
      ? Math.round(rawDelaySec / 60)
      : 0;
  const isDelayed = Boolean(isCancelled) || delayMin > 0;
  const isEarly = !isCancelled && delayMin < 0;
  const showStruckScheduled =
    (isDelayed || isEarly) &&
    Boolean(scheduledStr && actualStr && scheduledStr !== actualStr);
  return { scheduledStr, actualStr, delayMin, isDelayed, isEarly, showStruckScheduled };
}

function formatUpdatedAgo(updatedAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round((nowMs - updatedAtMs) / 1000));
  if (diffSec < 45) return 'ora';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins} min fa`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m fa` : `${hrs}h fa`;
}

function StopLeftClock({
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
  const { scheduledStr, actualStr, isDelayed, showStruckScheduled } = computeStopTiming(
    stop,
    isCancelled,
    routeDelaySec,
  );
  const primaryTime = actualStr ?? scheduledStr ?? '--:--';

  return (
    <div className="pointer-events-none absolute -left-[54px] top-1/2 -translate-y-1/2 w-[42px] flex flex-col items-end font-mono tabular-nums leading-tight">
      <span
        className={`text-[11.5px] ${
          isDelayed && mode === 'upcoming'
            ? 'font-bold text-[#DC2626]'
            : mode === 'upcoming'
              ? 'font-semibold text-[#1D1D1F]'
              : 'font-medium text-[#8E8E93]'
        }`}
      >
        {primaryTime}
      </span>
      {showStruckScheduled && (
        <span className="text-[10px] line-through text-[#8E8E93]/80">
          {scheduledStr}
        </span>
      )}
    </div>
  );
}

function StopDelayBadge({
  stop,
  isCancelled,
  routeDelaySec,
}: {
  stop: RouteStopInfo;
  isCancelled?: boolean;
  routeDelaySec?: number;
}) {
  const { delayMin, isDelayed, isEarly } = computeStopTiming(stop, isCancelled, routeDelaySec);
  if (!isDelayed && !isEarly) return null;
  if (isCancelled) {
    return (
      <span className="shrink-0 rounded-md border border-[#DC2626]/25 bg-[#DC2626]/10 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[#DC2626]">
        Sopp.
      </span>
    );
  }
  return (
    <span
      className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${
        isDelayed
          ? 'border-[#DC2626]/25 bg-[#DC2626]/10 text-[#DC2626]'
          : 'border-[#7C3AED]/25 bg-[#7C3AED]/10 text-[#7C3AED]'
      }`}
    >
      {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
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
  const metroVisual =
    vehicle.type === 'metro'
      ? resolveMetroLineVisual({
          line: route?.routeShortName || vehicle.meta?.routeId || vehicle.callsign,
          vehicleType: vehicle.type,
          operator: vehicle.meta?.operator,
          source: vehicle.meta?.source,
          feedId: feedId,
          city: vehicle.meta?.city,
          lat: vehicle.lat,
          lon: vehicle.lon,
        })
      : null;
  const roadmapColor = resolveRoadmapColor({
    vehicleType: vehicle.type,
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: route?.routeShortName || vehicle.meta?.routeId,
    routeId: vehicle.meta?.rawRouteId,
    source: vehicle.meta?.source,
    feedId,
    city: vehicle.meta?.city,
    lat: vehicle.lat,
    lon: vehicle.lon,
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

  const hasRealTime = isSurfaceTransit
    ? (!vehicle.meta?.isScheduled && vehicle.meta?.tripStatus !== 'scheduled') ||
      typeof route?.delaySec === 'number' ||
      Boolean(route?.isCancelled)
    : true;

  const cardinal = formatCardinalDirection(vehicle.heading);
  const delayStatus = isSurfaceTransit
    ? formatDelayStatus(route?.delaySec, route?.isCancelled, { isScheduled: !hasRealTime })
    : null;

  const previousStops = route?.previousStops ?? [];
  const upcomingPreview = route?.upcomingStops ?? [];
  const [showAllPrevious, setShowAllPrevious] = useState(false);
  const [nowClockMs, setNowClockMs] = useState(() => Date.now());

  useEffect(() => {
    setNowClockMs(Date.now());
    const id = window.setInterval(() => setNowClockMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [vehicle.id, vehicle.updatedAt]);

  useEffect(() => {
    setShowAllPrevious(false);
  }, [vehicle.id]);

  const hiddenPreviousCount = previousStops.length > 1 ? previousStops.length - 1 : 0;
  const visiblePreviousStops =
    hiddenPreviousCount > 0 && !showAllPrevious ? previousStops.slice(-1) : previousStops;

  const tripStatus = vehicle.meta?.tripStatus;
  const isCompletedTrip =
    tripStatus === 'completed' ||
    (Boolean(vehicle.meta?.isScheduled) && upcomingPreview.length === 0 && previousStops.length > 0);
  const statusTextClasses = !delayStatus
    ? ''
    : delayStatus.tone === 'cancelled' || delayStatus.tone === 'late'
      ? 'text-[#DC2626]'
      : delayStatus.tone === 'early'
        ? 'text-[#0284C7]'
        : delayStatus.tone === 'scheduled'
          ? 'text-[#636366]'
          : 'text-[#15803D]';

  const canFitRoute = Boolean(
    route && (route.shape.length >= 2 || route.trail.length >= 2),
  );

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Dettagli mezzo live">
      {/* Pinned Drawer Header */}
      <div className="shrink-0 border-b border-black/[0.07] px-5 pt-3.5 pb-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {metroVisual ? (
              <MetroLineBadge visual={metroVisual} size="lg" />
            ) : opLogo?.iconUrl ? (
              <OperatorBadge info={opLogo} size="circle" />
            ) : (
              <span
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-black/10"
                style={{
                  backgroundColor: roadmapColor.hex,
                  color: roadmapColor.fgHex,
                }}
              >
                <VehicleGlyph
                  type={vehicle.type}
                  isHelicopter={vehicle.meta?.isHelicopter}
                  inverted={roadmapColor.fgHex === '#FFFFFF'}
                  className="h-5 w-5"
                />
              </span>
            )}

            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="truncate text-[18px] font-semibold leading-snug tracking-tight text-[#1D1D1F]">
                  {vehicle.callsign}
                </h2>
                <span
                  title={
                    hasRealTime
                      ? 'Dati in tempo reale attivi'
                      : 'Solo orario programmato (nessun dato in tempo reale)'
                  }
                  aria-label={hasRealTime ? 'Tempo reale attivo' : 'Solo orario programmato'}
                  className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
                    hasRealTime
                      ? 'bg-[#16A34A] ring-2 ring-[#16A34A]/20'
                      : 'bg-[#8E8E93]'
                  }`}
                />
              </div>
              {(railServiceLabel || delayStatus || isCompletedTrip) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] font-medium leading-snug">
                  {railServiceLabel && (
                    <span className="text-[#636366]">{railServiceLabel}</span>
                  )}
                  {railServiceLabel && (delayStatus || isCompletedTrip) && (
                    <span className="text-neutral-300">·</span>
                  )}
                  {isCompletedTrip && (
                    <span className="text-[#636366]">Corsa conclusa</span>
                  )}
                  {isCompletedTrip && delayStatus && (
                    <span className="text-neutral-300">·</span>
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
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-[#636366] transition hover:bg-black/[0.09] hover:text-[#1D1D1F] cursor-pointer"
            aria-label="Chiudi scheda"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

      <div className='flex gap-4'>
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
              className="mt-2.5 inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[#007AFF]/12 px-3.5 py-1.5 text-[12.5px] font-medium text-[#007AFF] transition hover:bg-[#007AFF]/18 cursor-pointer"
              title="Visualizza tabella oraria completa e fermate della linea"
            >
              <CalendarClock className="h-3.5 w-3.5 shrink-0" />
              <span>Orari linea {route?.routeShortName || vehicle.meta?.routeId}</span>
            </button>
          )}
      </div>

        {/* Aviation / Marine Primary Telemetry (Speed placed in secondary importance below) */}
        {!isSurfaceTransit && (
          <div className="mt-3 grid grid-cols-2 gap-2.5 text-center">
            <div className="liquid-glass-card rounded-2xl px-3 py-2">
              <div className="text-[11px] font-medium text-[#636366]">
                Rotta
              </div>
              <div className="mt-0.5 truncate tnum text-[13.5px] font-semibold text-[#1D1D1F]">
                {Math.round(vehicle.heading)}° {cardinal}
              </div>
            </div>

            <div className="liquid-glass-card rounded-2xl px-3 py-2">
              <div className="text-[11px] font-medium text-[#636366]">
                {vehicle.type === 'aircraft' ? 'Quota' : 'MMSI'}
              </div>
              <div className="mt-0.5 truncate tnum text-[13.5px] font-semibold text-[#1D1D1F]">
                {vehicle.type === 'aircraft'
                  ? `${Math.round(vehicle.altitude).toLocaleString('it-IT')} m`
                  : vehicle.meta?.mmsi || vehicle.id.split(':').pop()}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Body — Unified Uniform Surface */}
      <div className="flex-1 overflow-y-auto drawer-scroll px-5 py-4 space-y-4">
        {/* Transit Route, Destination, Previous Stops (ETA/RTA) & Upcoming Stops (ETA/RTA) */}
        {isSurfaceTransit && (
          <div className="space-y-3.5">
            {routeLoading && !route ? (
              <div className="flex items-center gap-2.5 py-2 text-[13px] text-[#636366] animate-pulse">
                <span className="h-2 w-2 rounded-full bg-neutral-400" />
                Caricamento percorso e fermate...
              </div>
            ) : route && (route.destination || route.nextStop || route.routeLongName || previousStops.length > 0 || upcomingPreview.length > 0) ? (
              <div className="space-y-4">
                {/* Final Destination / Capolinea */}
                {(route.destination || route.routeLongName) && (
                  <div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                      <span>Direzione</span>
                      <span className="normal-case font-medium tracking-normal text-[#8E8E93] tnum">
                        Ultimo agg. {formatUpdatedAgo(vehicle.updatedAt, nowClockMs)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[15px] font-semibold leading-snug text-[#1D1D1F]">
                      <ArrowRight className="h-4 w-4 shrink-0" style={{ color: roadmapColor.hex }} />
                      <span className="break-words">
                        {route.destination || route.routeLongName}
                      </span>
                    </div>
                  </div>
                )}

                {/* Unified Roadmap: Passed Stops -> Live Position Row -> Upcoming Stops */}
                {(previousStops.length > 0 || upcomingPreview.length > 0) ? (
                  <div className="border-t border-black/[0.07] pt-3.5">
                    <div className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                      <span>Percorso e fermate ({previousStops.length + upcomingPreview.length})</span>
                    </div>

                    <div className="relative ml-[52px]">
                      {hiddenPreviousCount > 0 && (
                        <div className="mb-2.5 pl-3.5">
                          <button
                            type="button"
                            onClick={() => setShowAllPrevious((v) => !v)}
                            aria-expanded={showAllPrevious}
                            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/75 px-3 py-1 text-[12px] font-medium text-[#1D1D1F] transition hover:bg-white cursor-pointer"
                          >
                            {showAllPrevious ? (
                              <>
                                <ChevronUp className="h-3.5 w-3.5 text-[#636366]" />
                                Nascondi {hiddenPreviousCount}{' '}
                                {hiddenPreviousCount === 1
                                  ? 'fermata precedente'
                                  : 'fermate precedenti'}
                              </>
                            ) : (
                              <>
                                <ChevronDown className="h-3.5 w-3.5 text-[#636366]" />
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
                          className="border-l-[3px] space-y-1.5 pb-2.5"
                          style={{ borderColor: `${roadmapColor.hex}4D` }}
                        >
                          {visiblePreviousStops.map((stop, idx) => (
                            <li key={`prev-${stop.id}-${idx}`} className="pl-3.5 relative">
                              <StopLeftClock
                                stop={stop}
                                mode="passed"
                                isCancelled={route.isCancelled}
                                routeDelaySec={route.delaySec}
                              />
                              <span
                                className="absolute -left-[6px] top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 bg-white"
                                style={{ borderColor: `${roadmapColor.hex}75` }}
                              />
                              <button
                                type="button"
                                onClick={() => handleStopClick(stop)}
                                className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-1.5 text-left opacity-75 transition hover:bg-white/70 hover:opacity-100 cursor-pointer"
                                title="Clicca per vedere tutti i mezzi e le rotte"
                              >
                                <span className="truncate text-[13px] font-medium leading-snug text-[#636366]">
                                  {stop.name}
                                  {stop.platformLabel && (
                                    <span className="ml-2 rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[#3A3A3C]">
                                      {stop.platformLabel}
                                    </span>
                                  )}
                                </span>
                                <StopDelayBadge
                                  stop={stop}
                                  isCancelled={route.isCancelled}
                                  routeDelaySec={route.delaySec}
                                />
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}

                      {/* Unified Position or Trip Completion Row */}
                      <div
                        className="relative border-l-[3px] pl-3.5 py-1.5"
                        style={{
                          borderColor: isCompletedTrip ? '#9CA3AF' : roadmapColor.hex,
                        }}
                      >
                        <span
                          className={`absolute -left-[7.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-white shadow-xs ${
                            isCompletedTrip ? '' : 'animate-pulse'
                          }`}
                          style={{
                            backgroundColor: isCompletedTrip ? '#6B7280' : roadmapColor.hex,
                          }}
                        />
                        <div
                          className="flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-[12px] font-semibold shadow-xs"
                          style={
                            isCompletedTrip
                              ? { backgroundColor: '#F3F4F6', color: '#1F2937' }
                              : {
                                  backgroundColor: roadmapColor.hex,
                                  color: roadmapColor.fgHex,
                                }
                          }
                        >
                          <span className="truncate">
                            {route.isCancelled
                              ? 'Corsa annullata / soppressa'
                              : isCompletedTrip
                                ? 'Corsa conclusa · Arrivato al capolinea'
                                : tripStatus === 'passed_stop'
                                  ? vehicle.meta?.lastDetectedStopName
                                    ? `Ultimo rilevamento: ${vehicle.meta.lastDetectedStopName}`
                                    : 'Corsa in viaggio (dato da orario)'
                                  : 'Posizione attuale'}
                          </span>
                        </div>
                      </div>

                      {/* Upcoming segment with thick vivid vertical bar */}
                      {upcomingPreview.length > 0 && (
                        <ol
                          className="border-l-[3px] space-y-1.5 pt-2"
                          style={{ borderColor: roadmapColor.hex }}
                        >
                          {upcomingPreview.map((stop, idx) => (
                            <li key={`next-${stop.id}-${idx}`} className="pl-3.5 relative">
                              <StopLeftClock
                                stop={stop}
                                mode="upcoming"
                                isCancelled={route.isCancelled}
                                routeDelaySec={route.delaySec}
                              />
                              <span
                                className={`absolute -left-[6px] top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 ${
                                  idx === 0 ? 'ring-2 ring-black/10' : 'bg-white'
                                }`}
                                style={{
                                  borderColor: roadmapColor.hex,
                                  backgroundColor: idx === 0 ? roadmapColor.hex : '#ffffff',
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => handleStopClick(stop)}
                                className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-white/75 cursor-pointer ${
                                  idx === 0 ? 'bg-white/80 shadow-2xs ring-1 ring-black/[0.07]' : ''
                                }`}
                                title="Clicca per vedere tutti i mezzi e le rotte"
                              >
                                <span
                                  className={`truncate text-[13px] leading-snug ${
                                    idx === 0
                                      ? 'font-semibold text-[#1D1D1F]'
                                      : 'font-medium text-[#3A3A3C] hover:text-[#1D1D1F]'
                                  }`}
                                >
                                  {stop.name}
                                  {stop.platformLabel && (
                                    <span className="ml-2 rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[#3A3A3C]">
                                      {stop.platformLabel}
                                    </span>
                                  )}
                                </span>
                                <StopDelayBadge
                                  stop={stop}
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
                    <div className="text-[13px] leading-snug text-[#636366] break-words">
                      {route.routeLongName}
                    </div>
                  )
                )}
              </div>
            ) : (
              <div className="text-[13px] leading-snug text-[#636366]">
                {vehicle.meta?.routeId
                  ? `Linea ${vehicle.meta.routeId} in servizio attivo`
                  : 'Mezzo in servizio attivo'}
              </div>
            )}

            {/* Secondary Telemetry (2nd importance): Speed & Heading (omitted for concluded static snapshots) */}
            {!isCompletedTrip && (
              <div className="flex items-center justify-between border-t border-black/[0.06] pt-3 text-[12px] text-[#636366]">
                <span>Velocità attuale</span>
                <span className="tnum font-medium text-[#3A3A3C]">
                  {speedPrimary} · dir. {cardinal}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Enriched Aviation Card: Photo, Origin -> Destination, Progress & Airframe */}
        {vehicle.type === 'aircraft' && (
          <div className="space-y-3.5">
            {routeLoading && !route?.flightInfo ? (
              <div className="flex items-center gap-2.5 py-2 text-[13px] text-[#636366] animate-pulse">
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
                    <div className="liquid-glass-card rounded-2xl p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const code =
                              route.flightInfo?.originAirport?.iata ||
                              route.flightInfo?.originAirport?.icao;
                            if (code) onSelectAirport?.(code);
                          }}
                          className="min-w-0 rounded-xl px-2 py-1 text-left transition hover:bg-white/75 cursor-pointer"
                          title="Apri tabellone Partenze / Arrivi aeroportuale"
                        >
                          <div className="flex items-center gap-1 text-[10.5px] font-medium uppercase text-[#636366]">
                            <PlaneTakeoff className="h-3 w-3" />
                            <span>Partenza</span>
                          </div>
                          <div className="font-mono text-lg font-bold text-[#1D1D1F] underline decoration-black/15 underline-offset-2">
                            {route.flightInfo.originAirport.iata ||
                              route.flightInfo.originAirport.icao}
                          </div>
                          <div className="truncate text-[11.5px] text-[#636366]">
                            {route.flightInfo.originAirport.city ||
                              route.flightInfo.originAirport.name}
                          </div>
                        </button>

                        <div className="flex flex-col items-center px-1 text-[#636366]">
                          <ArrowRight className="h-4 w-4" style={{ color: theme.hex }} />
                          {route.flightInfo.totalDistanceKm !== undefined && (
                            <span className="mt-0.5 font-mono text-[10.5px]">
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
                          className="min-w-0 rounded-xl px-2 py-1 text-right transition hover:bg-white/75 cursor-pointer"
                          title="Apri tabellone Partenze / Arrivi aeroportuale"
                        >
                          <div className="flex items-center justify-end gap-1 text-[10.5px] font-medium uppercase text-[#636366]">
                            <span>Arrivo</span>
                            <PlaneLanding className="h-3 w-3" />
                          </div>
                          <div className="font-mono text-lg font-bold text-[#1D1D1F] underline decoration-black/15 underline-offset-2">
                            {route.flightInfo.destinationAirport.iata ||
                              route.flightInfo.destinationAirport.icao}
                          </div>
                          <div className="truncate text-[11.5px] text-[#636366]">
                            {route.flightInfo.destinationAirport.city ||
                              route.flightInfo.destinationAirport.name}
                          </div>
                        </button>
                      </div>

                      {route.flightInfo.progressPct !== undefined && (
                        <div className="mt-3">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.08]">
                            <div
                              className="h-full rounded-full bg-[#E11D48] transition-all"
                              style={{ width: `${route.flightInfo.progressPct}%` }}
                            />
                          </div>
                          <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-[#636366]">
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

                  <div className="liquid-glass-card rounded-2xl px-4 py-3 text-[12.5px] text-[#3A3A3C] space-y-2">
                    {route.flightInfo.airline && (
                      <div className="flex justify-between gap-3">
                        <span className="text-[#636366]">Compagnia</span>
                        <span className="truncate font-medium text-[#1D1D1F]">
                          {route.flightInfo.airline}
                        </span>
                      </div>
                    )}
                    {(route.flightInfo.aircraftModel || vehicle.meta?.aircraftType) && (
                      <div className="flex justify-between gap-3">
                        <span className="text-[#636366]">Aeromobile</span>
                        <span className="truncate font-mono font-medium text-[#1D1D1F]">
                          {route.flightInfo.aircraftModel || vehicle.meta?.aircraftType}
                        </span>
                      </div>
                    )}
                    {(route.flightInfo.registration || vehicle.meta?.registration) && (
                      <div className="flex justify-between gap-3">
                        <span className="text-[#636366]">Registrazione</span>
                        <span className="font-mono font-medium text-[#1D1D1F]">
                          {route.flightInfo.registration || vehicle.meta?.registration}
                        </span>
                      </div>
                    )}
                    {route.flightInfo.country && (
                      <div className="flex justify-between gap-3">
                        <span className="text-[#636366]">Paese</span>
                        <span className="truncate text-[#1D1D1F]">{route.flightInfo.country}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-3 border-t border-black/[0.06] pt-2 text-[12px] text-[#636366]">
                      <span>Velocità</span>
                      <span className="tnum font-medium text-[#3A3A3C]">{speedPrimary}</span>
                    </div>
                  </div>
                </>
              )
            )}
            {!routeLoading && !route?.flightInfo && (
              <div className="flex items-center justify-between border-t border-black/[0.06] pt-3 text-[12px] text-[#636366]">
                <span>Velocità attuale</span>
                <span className="tnum font-medium text-[#3A3A3C]">{speedPrimary}</span>
              </div>
            )}
          </div>
        )}

        {/* Marine vessel photo + technical AIS telemetry card */}
        {vehicle.type === 'ship' && (
          <div className="space-y-3.5">
            {routeLoading && !route?.shipInfo && (
              <div className="flex items-center gap-2.5 py-2 text-[13px] text-[#636366] animate-pulse">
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
              <div className="liquid-glass-card rounded-2xl px-4 py-3 space-y-2 text-[12.5px] text-[#636366]">
                {(route?.shipInfo?.destination || vehicle.meta?.destination) && (
                  <div className="flex items-center justify-between gap-3">
                    <span>Destinazione AIS</span>
                    <strong className="truncate font-medium text-[#1D1D1F]">
                      {route?.shipInfo?.destination || vehicle.meta?.destination}
                    </strong>
                  </div>
                )}
                {route?.shipInfo?.eta && (
                  <div className="flex items-center justify-between gap-3">
                    <span>ETA porto</span>
                    <span className="font-mono text-[#1D1D1F]">{route.shipInfo.eta}</span>
                  </div>
                )}
                {route?.shipInfo?.shipTypeName && (
                  <div className="flex items-center justify-between gap-3">
                    <span>Tipologia</span>
                    <span className="font-medium text-[#1D1D1F]">
                      {route.shipInfo.shipTypeName}
                    </span>
                  </div>
                )}
                {(route?.shipInfo?.lengthM || route?.shipInfo?.beamM) && (
                  <div className="flex items-center justify-between gap-3">
                    <span>Dimensioni</span>
                    <span className="font-mono text-[#1D1D1F]">
                      {route.shipInfo.lengthM ?? '?'} × {route.shipInfo.beamM ?? '?'} m
                      {route.shipInfo.draughtM ? ` · pesc. ${route.shipInfo.draughtM} m` : ''}
                    </span>
                  </div>
                )}
                {(route?.shipInfo?.flag || route?.shipInfo?.callsign) && (
                  <div className="flex items-center justify-between gap-3">
                    <span>Bandiera / Callsign</span>
                    <span className="font-mono text-[#1D1D1F]">
                      {[route.shipInfo.flag, route.shipInfo.callsign].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                )}
                {(route?.shipInfo?.mmsi || vehicle.meta?.mmsi || route?.shipInfo?.imo) && (
                  <div className="flex items-center justify-between gap-3">
                    <span>Identificativo</span>
                    <strong className="font-mono text-[#1D1D1F]">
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
                <div className="flex items-center justify-between gap-3 border-t border-black/[0.06] pt-2 text-[12px]">
                  <span>Velocità</span>
                  <span className="tnum font-medium text-[#3A3A3C]">{speedPrimary}</span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pinned Bottom Action Bar */}
      <div className="shrink-0 border-t border-black/[0.07] px-5 py-3.5 flex items-center gap-2.5">
        {canFitRoute && (
          <button
            type="button"
            onClick={onFitRoute}
            className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-2xl border border-black/[0.09] bg-white/75 px-3.5 py-2 text-[13px] font-medium text-[#1D1D1F] transition hover:bg-white active:scale-[0.98] cursor-pointer md:min-h-[36px] md:text-xs"
          >
            <Maximize2 className="h-3.5 w-3.5 text-[#636366]" />
            Inquadra linea
          </button>
        )}

        <button
          type="button"
          onClick={onToggleFollow}
          className={`flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-2xl border px-3.5 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[36px] md:text-xs ${
            followSelected
              ? 'border-[#007AFF] bg-[#007AFF] text-white shadow-xs'
              : 'border-black/[0.09] bg-white/75 text-[#1D1D1F] hover:bg-white'
          }`}
        >
          <Crosshair className="h-3.5 w-3.5" />
          {followSelected ? 'Seguendo' : 'Segui mezzo'}
        </button>
      </div>
    </ResponsiveSheet>
  );
}
