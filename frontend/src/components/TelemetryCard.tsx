import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Info,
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
import { PlatformBadge } from './PlatformBadge';
import {
  FloatingGlassToolbar,
  FloatingUtilityButtons,
  useScrollCompact,
} from './FloatingGlassToolbar';
import { ResponsiveSheet, useMobileSheet } from './ResponsiveSheet';

function BackActionButton({
  onClick,
  label,
}: {
  onClick: () => void;
  label: string;
}) {
  const { isMobile } = useMobileSheet();
  if (isMobile) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-black/[0.08] bg-black/[0.04] px-2.5 text-xs font-semibold text-[#1D1D1F] transition hover:bg-black/[0.08] cursor-pointer"
      >
        <ChevronLeft className="h-4 w-4" />
        <span>Indietro</span>
      </button>
    );
  }
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-black/[0.04] px-3 py-1 text-xs font-semibold text-[#1D1D1F] transition hover:bg-black/[0.08] cursor-pointer"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
        <span>{label}</span>
      </button>
    </div>
  );
}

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
  onBackToStop?: () => void;
  sourceStopName?: string;
  onBackToTrip?: () => void;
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
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
  if (diffSec < 60) return `${diffSec}s fa`;
  const mins = Math.floor(diffSec / 60);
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
  const { scheduledStr, actualStr, isDelayed, isEarly, showStruckScheduled } = computeStopTiming(
    stop,
    isCancelled,
    routeDelaySec,
  );
  const arrSchedStr = formatClockTime(stop.scheduledArrivalMs);
  const arrRealStr = formatClockTime(stop.realArrivalMs);
  const depSchedStr = formatClockTime(stop.scheduledDepartureMs);
  const depRealStr = formatClockTime(stop.realDepartureMs);
  const hasSeparateArrDep =
    Boolean(arrSchedStr || depSchedStr) &&
    Boolean(arrSchedStr && depSchedStr && arrSchedStr !== depSchedStr);

  if (hasSeparateArrDep) {
    const arrDisplay = arrRealStr ?? arrSchedStr ?? '--:--';
    const depDisplay = depRealStr ?? depSchedStr ?? '--:--';
    const arrChanged = Boolean(arrSchedStr && arrRealStr && arrSchedStr !== arrRealStr);
    const depChanged = Boolean(depSchedStr && depRealStr && depSchedStr !== depRealStr);
    const activeColor =
      isDelayed && mode === 'upcoming'
        ? 'font-bold text-[#DC2626]'
        : isEarly && mode === 'upcoming'
          ? 'font-bold text-[#1959ee]'
          : mode === 'upcoming'
            ? 'font-semibold text-[#1D1D1F]'
            : 'font-medium text-[#8E8E93]';

    return (
      <div className="pointer-events-none absolute -left-[58px] top-1/2 -translate-y-1/2 w-[48px] flex flex-col items-end font-mono tabular-nums leading-[1.12]">
        <span className={`text-[10.5px] ${activeColor}`}>
          {arrChanged && arrSchedStr && (
            <span className="mr-0.5 text-[9px] line-through text-[#8E8E93]/80">{arrSchedStr}</span>
          )}
          {arrDisplay}
        </span>
        <span className="text-[9.5px] text-[#64748b] font-semibold">
          {depChanged && depSchedStr && (
            <span className="mr-0.5 text-[8.5px] line-through text-[#8E8E93]/80">{depSchedStr}</span>
          )}
          P {depDisplay}
        </span>
      </div>
    );
  }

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
  followSelected: _followSelected,
  onToggleFollow: _onToggleFollow,
  onFitRoute,
  onSelectStop,
  onSelectAirport,
  isFavorite: _isFavorite,
  onToggleFavorite: _onToggleFavorite,
  onShare,
  onOpenLineTimetable,
  onBackToStop,
  sourceStopName,
  onBackToTrip,
  onClose,
}: TelemetryCardProps) {
  const feedId = vehicle.meta?.source || vehicle.id.split(':')[0] || undefined;
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const compactActions = useScrollCompact(scrollBodyRef);
  const [infoPopoverOpen, setInfoPopoverOpen] = useState(false);
  const viaggiatrenoUrl = route?.viaggiatrenoUrl ?? vehicle.meta?.viaggiatrenoUrl;
  const unifiedNotices = (() => {
    const list: Array<{
      source: string;
      title?: string;
      text: string;
      url?: string;
      timestampMs?: number;
      priority?: 'high' | 'normal';
    }> = [];
    const seen = new Set<string>();
    for (const sc of route?.smartCaringNotices ?? vehicle.meta?.smartCaringNotices ?? []) {
      const k = sc.text.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      list.push({
        source: 'Smart Caring',
        text: sc.text,
        timestampMs: sc.timestampMs,
        priority: 'high',
      });
    }
    for (const al of route?.serviceAlerts ?? []) {
      const k = `${al.title}|${al.text}`.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      list.push({
        source: al.source,
        title: al.title,
        text: al.text,
        url: al.url,
        timestampMs: al.timestampMs,
        priority: al.priority,
      });
    }
    const officialNotice = (route?.officialNotice ?? vehicle.meta?.officialNotice)?.trim();
    const anomalyType = (route?.anomalyType ?? vehicle.meta?.anomalyType)?.trim();
    const isCancelled = Boolean(route?.isCancelled);
    if (officialNotice || anomalyType || isCancelled) {
      const fallbackText =
        officialNotice ||
        (isCancelled ? 'Treno cancellato.' : anomalyType || '');
      const k = fallbackText.trim().toLowerCase();
      if (k && !seen.has(k)) {
        seen.add(k);
        list.push({
          source: 'ViaggiaTreno',
          title: anomalyType || (isCancelled ? 'Cancellazione' : undefined),
          text: fallbackText,
          priority: 'high',
        });
      }
    }
    return list;
  })();

  useEffect(() => {
    setInfoPopoverOpen(false);
  }, [vehicle.id]);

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
    ? formatDelayStatus(route?.delaySec, route?.isCancelled, {
        isScheduled: !hasRealTime,
        hasLivePosition: hasRealTime,
      })
    : null;

  const isCurrentRoute = Boolean(route && route.vehicleId === vehicle.id);
  const previousStops = isCurrentRoute ? (route?.previousStops ?? []) : [];
  const upcomingPreview = isCurrentRoute ? (route?.upcomingStops ?? []) : [];
  const [showAllPrevious, setShowAllPrevious] = useState(false);
  const [nowClockMs, setNowClockMs] = useState(() => Date.now());

  useEffect(() => {
    setNowClockMs(Date.now());
    const id = window.setInterval(() => setNowClockMs(Date.now()), 1_000);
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
        : delayStatus.tone === 'scheduled' || delayStatus.tone === 'unknown'
          ? 'text-[#636366]'
          : 'text-[#15803D]';

  const canFitRoute = Boolean(
    route && (route.shape.length >= 2 || route.trail.length >= 2),
  );

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Dettagli mezzo live">
      {/* Pinned Drawer Header */}
      <div
        data-sheet-header
        className="shrink-0 border-b border-black/[0.07] px-3.5 pt-1.5 pb-2 sm:px-5 sm:py-3 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        {(onBackToTrip || onBackToStop) && (
          <div className="hidden md:block">
            <BackActionButton
              onClick={onBackToTrip ?? onBackToStop!}
              label={onBackToTrip ? 'Torna al percorso' : `Torna a ${sourceStopName || 'stazione'}`}
            />
          </div>
        )}
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            {(onBackToTrip || onBackToStop) && (
              <div className="md:hidden shrink-0">
                <BackActionButton
                  onClick={onBackToTrip ?? onBackToStop!}
                  label={onBackToTrip ? 'Torna al percorso' : `Torna a ${sourceStopName || 'stazione'}`}
                />
              </div>
            )}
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
              {(railServiceLabel || delayStatus || isCompletedTrip || (hasRealTime && !(isSurfaceTransit && (route?.destination || route?.routeLongName)))) && (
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
                  {hasRealTime && !(isSurfaceTransit && (route?.destination || route?.routeLongName)) && (
                    <>
                      {(railServiceLabel || delayStatus || isCompletedTrip) && (
                        <span className="text-neutral-300">·</span>
                      )}
                      <span className="text-[11.5px] font-medium text-[#8E8E93] tnum">
                        Ultimo agg. {formatUpdatedAgo(vehicle.updatedAt, nowClockMs)}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
            aria-label="Chiudi scheda mezzo"
          >
            <X className="h-4 w-4" />
          </button>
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

      {/* Scrollable Body — Stops glide smoothly under floating Liquid Glass actions */}
      <div className="relative flex flex-1 min-h-0 flex-col">
        <div
          ref={scrollBodyRef}
          className="flex-1 overflow-y-auto drawer-scroll px-3.5 pt-2.5 pb-20 sm:px-5 sm:pt-3.5 sm:pb-20 space-y-2.5 sm:space-y-4"
        >
        {/* Transit Route, Destination, Previous Stops (ETA/RTA) & Upcoming Stops (ETA/RTA) */}
        {isSurfaceTransit && (
          <div className="space-y-3.5">
            {routeLoading && !isCurrentRoute ? (
              <div className="space-y-2.5 py-1 animate-pulse" aria-busy="true">
                <div className="h-3 w-28 rounded bg-black/[0.08]" />
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="h-3 w-10 rounded bg-black/[0.07]" />
                    <div className="h-2.5 w-2.5 rounded-full bg-black/[0.12]" />
                    <div
                      className="h-7 flex-1 rounded-xl bg-black/[0.055]"
                      style={{ maxWidth: i % 2 === 0 ? '78%' : '62%' }}
                    />
                  </div>
                ))}
              </div>
            ) : isCurrentRoute && route && (route.destination || route.nextStop || route.routeLongName || previousStops.length > 0 || upcomingPreview.length > 0) ? (
              <div className="space-y-4">
                {/* Final Destination / Capolinea */}
                {(route.destination || route.routeLongName) && (
                  <div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                      <span>Direzione</span>
                      {hasRealTime && (
                        <span className="normal-case font-medium tracking-normal text-[#8E8E93] tnum">
                          Ultimo agg. {formatUpdatedAgo(vehicle.updatedAt, nowClockMs)}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[15px] font-semibold leading-snug text-[#1D1D1F]">
                      <ArrowRight className="h-4 w-4 shrink-0" style={{ color: roadmapColor.hex }} />
                      <span className="break-words">
                        {route.destination || route.routeLongName}
                      </span>
                    </div>

                    {/* Clean 1-line status/location metadata row */}
                    {(() => {
                      const anomalyType = route.anomalyType ?? vehicle.meta?.anomalyType;
                      const rawOfficialNotice = route.officialNotice ?? vehicle.meta?.officialNotice;
                      const isRedundantDelayNotice = Boolean(
                        rawOfficialNotice &&
                          /^(?:in orario|ritardo|anticipo|in ritardo|in anticipo)\b/i.test(
                            rawOfficialNotice.trim(),
                          ),
                      );
                      const officialNotice = isRedundantDelayNotice ? undefined : rawOfficialNotice;
                      const lastDetectedStopName =
                        route.lastDetectedStopName ?? vehicle.meta?.lastDetectedStopName;
                      const lastDetectedTimeMs =
                        route.lastDetectedTimeMs ?? vehicle.meta?.lastDetectedTimeMs;
                      const hasMetaLine = Boolean(
                        anomalyType ||
                          (lastDetectedStopName && !isCompletedTrip) ||
                          (officialNotice && !anomalyType),
                      );
                      if (!hasMetaLine) return null;

                      return (
                        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-tight">
                          {anomalyType && (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#B91C1C]">
                              <span className="h-1.5 w-1.5 rounded-full bg-[#DC2626]" />
                              {anomalyType}
                            </span>
                          )}
                          {anomalyType && lastDetectedStopName && !isCompletedTrip && (
                            <span className="text-neutral-300">·</span>
                          )}
                          {lastDetectedStopName && !isCompletedTrip && (
                            <span
                              className="inline-flex items-center gap-1 text-[#636366]"
                              title={
                                lastDetectedTimeMs
                                  ? `Rilevato alle ${formatClockTime(lastDetectedTimeMs)}`
                                  : undefined
                              }
                            >
                              <span>Ultima boa:</span>
                              <span className="font-semibold text-[#1D1D1F]">
                                {lastDetectedStopName}
                              </span>
                              {lastDetectedTimeMs && (
                                <span className="tnum text-[#8E8E93]">
                                  ({formatClockTime(lastDetectedTimeMs)})
                                </span>
                              )}
                            </span>
                          )}
                          {officialNotice && !anomalyType && (
                            <span className="font-medium text-amber-800">{officialNotice}</span>
                          )}
                        </div>
                      );
                    })()}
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
                              <div className="opacity-65">
                                <StopLeftClock
                                  stop={stop}
                                  mode="passed"
                                  isCancelled={route.isCancelled}
                                  routeDelaySec={route.delaySec}
                                />
                              </div>
                              <span
                                className="absolute -left-[6px] top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 bg-white"
                                style={{ borderColor: `${roadmapColor.hex}75` }}
                              />
                              <button
                                type="button"
                                onClick={() => handleStopClick(stop)}
                                className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-1.5 text-left opacity-55 transition hover:bg-white/70 hover:opacity-95 cursor-pointer"
                                title="Clicca per vedere tutti i mezzi e le rotte"
                              >
                                <span className="truncate text-[13px] font-medium leading-snug text-[#636366]">
                                  {stop.name}
                                  {(stop.platformLabel || stop.confirmedPlatform || stop.scheduledPlatform) && (
                                    <PlatformBadge
                                      platformLabel={stop.platformLabel}
                                      scheduledPlatform={stop.scheduledPlatform}
                                      confirmedPlatform={stop.confirmedPlatform}
                                      isPlatformConfirmed={stop.isPlatformConfirmed}
                                      compact
                                      className="ml-2"
                                    />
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

                      {/* Live Vehicle SVG Marker directly on the vertical roadmap rail */}
                      <div
                        className="relative border-l-[3px] py-1.5"
                        style={{
                          borderColor: isCompletedTrip ? '#9CA3AF' : roadmapColor.hex,
                        }}
                      >
                        {route.isCancelled ? (
                          <>
                            <span className="absolute -left-[7.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-white bg-[#DC2626] shadow-xs" />
                            <div className="ml-4 inline-flex items-center rounded-full bg-red-50 px-2.5 py-1 text-[11.5px] font-semibold text-[#B91C1C]">
                              Corsa annullata
                            </div>
                          </>
                        ) : isCompletedTrip ? (
                          <>
                            <span className="absolute -left-[7.5px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-white bg-[#6B7280] shadow-xs" />
                            <div className="ml-4 inline-flex items-center rounded-full bg-black/[0.06] px-2.5 py-1 text-[11.5px] font-semibold text-[#3A3A3C]">
                              Arrivato al capolinea
                            </div>
                          </>
                        ) : (
                          <div className="relative min-h-[28px] py-1">
                            <span
                              className="absolute -left-[15.5px] top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#1D1D1F] bg-white text-[#1D1D1F] shadow-sm"
                              title="Posizione attuale del mezzo"
                              aria-label="Posizione attuale del mezzo"
                            >
                              <VehicleGlyph
                                type={vehicle.type}
                                isHelicopter={vehicle.meta?.isHelicopter}
                                className="h-3.5 w-3.5"
                              />
                            </span>
                          </div>
                        )}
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
                                className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition hover:bg-white/75 cursor-pointer"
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
                                  {(stop.platformLabel || stop.confirmedPlatform || stop.scheduledPlatform) && (
                                    <PlatformBadge
                                      platformLabel={stop.platformLabel}
                                      scheduledPlatform={stop.scheduledPlatform}
                                      confirmedPlatform={stop.confirmedPlatform}
                                      isPlatformConfirmed={stop.isPlatformConfirmed}
                                      compact
                                      className="ml-2"
                                    />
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

        {/* Floating Liquid Glass Info & Infomobility Popover anchored above bottom toolbar */}
        {infoPopoverOpen && (unifiedNotices.length > 0 || viaggiatrenoUrl) && (
          <div className="pointer-events-auto absolute inset-x-3 bottom-[64px] z-30 max-h-[min(380px,calc(100%-78px))] overflow-y-auto rounded-2xl border border-black/[0.08] bg-white/95 backdrop-blur-2xl p-3.5 text-[12px] text-[#1D1D1F] shadow-[0_12px_36px_rgba(15,23,42,0.16)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#1D1D1F]">
                <Bell className="h-3.5 w-3.5 text-[#B91C1C]" />
                Infomobilità e avvisi
                {unifiedNotices.length > 0 && (
                  <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-[#B91C1C] tnum">
                    {unifiedNotices.length}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setInfoPopoverOpen(false)}
                aria-label="Chiudi avvisi"
                className="flex h-6 w-6 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.12] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {unifiedNotices.length > 0 ? (
              <div className="space-y-1.5">
                {unifiedNotices.map((n, idx) => (
                  <div
                    key={`${n.source}-${n.timestampMs ?? idx}-${idx}`}
                    className={`rounded-xl px-2.5 py-2 leading-snug ring-1 ${
                      n.priority === 'high'
                        ? 'bg-rose-50/75 ring-rose-200/70'
                        : 'bg-black/[0.03] ring-black/[0.05]'
                    }`}
                  >
                    <div className="mb-0.5 flex items-center justify-between gap-2 text-[10.5px] font-semibold">
                      <span
                        className={
                          n.priority === 'high' ? 'text-[#B91C1C]' : 'text-[#636366]'
                        }
                      >
                        {n.source}
                      </span>
                      {n.timestampMs && (
                        <span className="text-[#8E8E93] tnum">
                          {new Date(n.timestampMs).toLocaleTimeString('it-IT', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      )}
                    </div>
                    {n.title && n.title !== n.text && (
                      <div className="font-semibold text-[#1D1D1F]">{n.title}</div>
                    )}
                    <p className="text-[#3A3A3C]">{n.text}</p>
                    {n.url && (
                      <a
                        href={n.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#007AFF] hover:underline"
                      >
                        Dettagli <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl bg-black/[0.03] px-3 py-2.5 leading-snug text-[#636366] ring-1 ring-black/[0.05]">
                Nessun avviso di infomobilità disponibile al momento per questo treno.
              </div>
            )}

            {viaggiatrenoUrl && (
              <a
                href={viaggiatrenoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-black/[0.08] bg-black/[0.03] px-3 py-2 text-[12px] font-semibold text-[#1D1D1F] transition hover:bg-black/[0.06]"
              >
                <span>Apri scheda ufficiale su ViaggiaTreno</span>
                <ExternalLink className="h-3.5 w-3.5 text-[#B91C1C]" />
              </a>
            )}
          </div>
        )}

        {/* Apple iOS 26 Floating Liquid Glass Action Bar */}
        <FloatingGlassToolbar
          compact={compactActions}
          leading={
            canFitRoute ? (
              <button
                type="button"
                onClick={onFitRoute}
                title="Inquadra linea"
                aria-label="Inquadra linea"
                className="liquid-glass-floating inline-flex h-11 items-center gap-2 rounded-full px-3.5 text-[13px] font-semibold text-[#1D1D1F] transition hover:bg-white active:scale-95 cursor-pointer md:h-10 md:text-[12.5px]"
              >
                <Maximize2 className="h-4 w-4 shrink-0 text-[#007AFF]" />
                <span
                  className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    compactActions ? 'max-w-0 opacity-0 -ml-1.5' : 'max-w-[120px] opacity-100'
                  }`}
                >
                  Inquadra
                </span>
              </button>
            ) : undefined
          }
          trailing={
            <>
              {(unifiedNotices.length > 0 || viaggiatrenoUrl) && (
                <button
                  type="button"
                  onClick={() => setInfoPopoverOpen((o) => !o)}
                  aria-expanded={infoPopoverOpen}
                  title={
                    unifiedNotices.length > 0
                      ? `Avvisi e infomobilità (${unifiedNotices.length})`
                      : 'Infomobilità e avvisi'
                  }
                  aria-label={
                    unifiedNotices.length > 0
                      ? `Avvisi e infomobilità (${unifiedNotices.length})`
                      : 'Infomobilità e avvisi'
                  }
                  className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 cursor-pointer ${
                    infoPopoverOpen
                      ? 'bg-[#B91C1C] text-white shadow-xs'
                      : unifiedNotices.length > 0 ||
                          route?.isCancelled ||
                          route?.anomalyType ||
                          vehicle.meta?.anomalyType
                        ? 'text-[#B91C1C] hover:bg-rose-500/12'
                        : 'text-[#15803D] hover:bg-emerald-500/12'
                  }`}
                >
                  <Info className="h-4 w-4" />
                  {unifiedNotices.length > 0 && (
                    <span
                      className={`absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none tnum shadow-xs ${
                        infoPopoverOpen
                          ? 'bg-white text-[#B91C1C]'
                          : 'bg-[#DC2626] text-white'
                      }`}
                    >
                      {unifiedNotices.length > 9 ? '9+' : unifiedNotices.length}
                    </span>
                  )}
                </button>
              )}
              <FloatingUtilityButtons
                onShare={onShare}
                coords={{ lat: vehicle.lat, lon: vehicle.lon }}
              />
            </>
          }
        />
      </div>
    </ResponsiveSheet>
  );
}
