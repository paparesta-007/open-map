import { useEffect, useMemo, useState } from 'react';
import { Bell, CalendarClock, ChevronDown, ChevronUp, MapPin, X } from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type { StopArrivalsResponse, StopSelection } from '../types';
import { formatClockTime, formatCompactMinutes, formatDelayStatus } from '../utils/routeFormatting';
import {
  MetroLineBadge,
  resolveMetroLineVisual,
  type MetroLineVisual,
} from '../utils/metroIcons';
import { OperatorBadge, resolveOperatorLogo, resolveRoadmapColor } from '../utils/operatorLogos';
import { VehicleGlyph } from '../utils/vehicleIcons';
import type { TripSelectionFallback } from '../App';
import { CardActionBar } from './CardActionBar';
import { ResponsiveSheet } from './ResponsiveSheet';

interface StopArrivalsCardProps {
  stop: StopSelection;
  data: StopArrivalsResponse | null;
  loading: boolean;
  selectedLine: string | null;
  onSelectLine: (line: string | null, feedId?: string) => void;
  onSelectStop?: (stop: StopSelection) => void;
  onSelectVehicle: (vehicleId: string | null, tripFallback?: TripSelectionFallback) => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onAddReminder?: (line: string, stopName: string, targetTimeMs: number) => void;
  onOpenLineTimetable?: (feedId: string, line: string) => void;
  onClose: () => void;
}

const STOP_ARRIVALS_CHUNK = 10;

export function StopArrivalsCard({
  stop,
  data,
  loading,
  selectedLine,
  onSelectLine,
  onSelectStop,
  onSelectVehicle,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onAddReminder,
  onOpenLineTimetable,
  onClose,
}: StopArrivalsCardProps) {
  const [movementTab, setMovementTab] = useState<'departure' | 'arrival'>('departure');
  const [passedShownCount, setPassedShownCount] = useState(0);
  const [upcomingLimit, setUpcomingLimit] = useState(STOP_ARRIVALS_CHUNK);

  useEffect(() => {
    setMovementTab('departure');
    setPassedShownCount(0);
    setUpcomingLimit(STOP_ARRIVALS_CHUNK);
  }, [stop.stopId]);

  useEffect(() => {
    setPassedShownCount(0);
    setUpcomingLimit(STOP_ARRIVALS_CHUNK);
  }, [selectedLine, movementTab]);

  const allArrivals = data?.arrivals ?? [];
  const { departureCount, arrivalCount } = useMemo(() => {
    let dep = 0;
    let arr = 0;
    for (const item of allArrivals) {
      if (item.movement === 'arrival') arr++;
      else dep++;
    }
    return { departureCount: dep, arrivalCount: arr };
  }, [allArrivals]);

  const hasMovementTabs = arrivalCount > 0;
  const effectiveMovementTab: 'departure' | 'arrival' = !hasMovementTabs
    ? 'departure'
    : movementTab === 'arrival'
      ? 'arrival'
      : departureCount > 0
        ? 'departure'
        : 'arrival';

  const movementScopedArrivals = useMemo(
    () =>
      hasMovementTabs
        ? allArrivals.filter((a) =>
            effectiveMovementTab === 'arrival'
              ? a.movement === 'arrival'
              : a.movement !== 'arrival',
          )
        : allArrivals,
    [allArrivals, effectiveMovementTab, hasMovementTabs],
  );

  const lineFiltered = useMemo(
    () =>
      selectedLine
        ? movementScopedArrivals.filter(
            (a) => a.line.toUpperCase() === selectedLine.toUpperCase(),
          )
        : movementScopedArrivals,
    [movementScopedArrivals, selectedLine],
  );
  const { passedArrivals, upcomingArrivals } = useMemo(() => {
    const passed: typeof lineFiltered = [];
    const upcoming: typeof lineFiltered = [];
    for (const a of lineFiltered) {
      if (a.isPassed) passed.push(a);
      else upcoming.push(a);
    }
    const byTimeAsc = (
      a: (typeof lineFiltered)[number],
      b: (typeof lineFiltered)[number],
    ) =>
      (a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER) -
      (b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER);
    passed.sort(byTimeAsc);
    upcoming.sort(byTimeAsc);
    return { passedArrivals: passed, upcomingArrivals: upcoming };
  }, [lineFiltered]);

  const effectivePassedCount =
    upcomingArrivals.length === 0
      ? Math.max(passedShownCount, Math.min(STOP_ARRIVALS_CHUNK, passedArrivals.length))
      : passedShownCount;
  const visiblePassed = useMemo(
    () => (effectivePassedCount > 0 ? passedArrivals.slice(-effectivePassedCount) : []),
    [effectivePassedCount, passedArrivals],
  );
  const visibleUpcoming = useMemo(
    () => upcomingArrivals.slice(0, upcomingLimit),
    [upcomingArrivals, upcomingLimit],
  );
  const arrivals = useMemo(
    () => [...visiblePassed, ...visibleUpcoming],
    [visiblePassed, visibleUpcoming],
  );

  const hasMorePassed = effectivePassedCount < passedArrivals.length;
  const hasMoreUpcoming = upcomingLimit < upcomingArrivals.length;
  const canShowLessUpcoming = upcomingLimit > STOP_ARRIVALS_CHUNK;
  const todayDateKey = new Date().toDateString();

  const title = data?.stopName || stop.stopName;
  const rawCode = data?.stopCode || stop.stopCode || stop.stopId;
  const cleanCode =
    rawCode
      .replace(/^(?:StopArea|StopPoint):OCE(?:[^-]+-)?/i, '')
      .replace(/:(?:station|platform:.*|p:.*)$/i, '')
      .trim() || rawCode;
  const rawLines = data?.lines ?? [];
  const lines = useMemo(() => {
    if (!hasMovementTabs) return rawLines;
    const present = new Set(movementScopedArrivals.map((a) => a.line.toUpperCase()));
    const filtered = rawLines.filter((l) => present.has(l.toUpperCase()));
    if (filtered.length > 0) return filtered;
    return Array.from(new Set(movementScopedArrivals.map((a) => a.line)));
  }, [hasMovementTabs, movementScopedArrivals, rawLines]);
  const stationLat = data?.lat ?? stop.lat;
  const stationLon = data?.lon ?? stop.lon;
  const stationFeedId = data?.feedId || stop.feedId;

  const { metroVisualByLine, stationMetroVisuals } = useMemo(() => {
    const lineMeta = new Map<
      string,
      { vehicleType?: (typeof allArrivals)[number]['vehicleType']; operator?: string; source?: string }
    >();
    for (const ls of data?.lineShapes ?? []) {
      const key = ls.line.toUpperCase();
      const prev = lineMeta.get(key);
      if (!prev || ls.vehicleType === 'metro') {
        lineMeta.set(key, { vehicleType: ls.vehicleType });
      }
    }
    for (const arr of allArrivals) {
      const key = arr.line.toUpperCase();
      const prev = lineMeta.get(key);
      if (!prev || arr.vehicleType === 'metro') {
        lineMeta.set(key, {
          vehicleType: arr.vehicleType,
          operator: arr.operator,
          source: arr.source,
        });
      }
    }

    const byLine = new Map<string, MetroLineVisual>();
    const deduped: Array<{ line: string; visual: MetroLineVisual }> = [];
    const seenIcons = new Set<string>();

    const candidates = lines.length > 0 ? lines : Array.from(lineMeta.keys());
    for (const line of candidates) {
      const meta = lineMeta.get(line.toUpperCase());
      const vis = resolveMetroLineVisual({
        line,
        vehicleType: meta?.vehicleType,
        operator: meta?.operator,
        source: meta?.source,
        feedId: stationFeedId,
        lat: stationLat,
        lon: stationLon,
      });
      if (vis) {
        byLine.set(line.toUpperCase(), vis);
        if (!seenIcons.has(vis.iconUrl)) {
          seenIcons.add(vis.iconUrl);
          deduped.push({ line, visual: vis });
        }
      }
    }
    return { metroVisualByLine: byLine, stationMetroVisuals: deduped };
  }, [allArrivals, data?.lineShapes, lines, stationFeedId, stationLat, stationLon]);

  const visibleSiblings = useMemo(
    () =>
      (data?.siblingStops ?? [])
        .filter((s) => Boolean(s.directionLabel) || !/:platform:/i.test(s.stopCode || s.stopId))
        .slice(0, 3),
    [data?.siblingStops],
  );

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Orari fermata">
      {/* Header */}
      <div className="border-b border-black/[0.06] px-4 pt-3 pb-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
              <span className="inline-flex items-center gap-1 font-medium text-neutral-700">
                <MapPin className="h-3.5 w-3.5 text-neutral-400" />
                #{cleanCode}
              </span>
              {data?.directionLabel && (
                <span>· {data.directionLabel.replace(/^Dir\.\s*/i, '')}</span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 min-w-0">
              <h3 className="truncate text-base font-semibold text-neutral-900">{title}</h3>
              {stationMetroVisuals.length > 0 && (
                <div className="flex shrink-0 items-center gap-1" aria-label="Linee metro servite">
                  {stationMetroVisuals.map(({ line, visual }) => {
                    const isFocused = selectedLine?.toUpperCase() === line.toUpperCase();
                    return (
                      <button
                        key={visual.iconUrl}
                        type="button"
                        onClick={() => onSelectLine(isFocused ? null : line, stationFeedId)}
                        title={`Filtra linea ${visual.code}`}
                        className={`rounded-lg transition cursor-pointer ${
                          isFocused
                            ? 'ring-2 ring-neutral-900 ring-offset-1 scale-105'
                            : 'hover:scale-105'
                        }`}
                      >
                        <MetroLineBadge visual={visual} size="sm" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
            />
            {onSelectStop && visibleSiblings.length > 0 && (
              <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {visibleSiblings.map((sib) => {
                  const sibCode = (sib.stopCode || sib.stopId).replace(/:platform:.*$/i, '');
                  const label = sib.directionLabel
                    ? sib.directionLabel.replace(/^Dir\.\s*/i, '')
                    : `#${sibCode}`;
                  return (
                    <button
                      key={`${sib.feedId}:${sib.stopId}`}
                      type="button"
                      onClick={() =>
                        onSelectStop({
                          stopId: sib.stopId,
                          stopName: sib.stopName,
                          stopCode: sib.stopCode,
                          feedId: sib.feedId,
                          lat: sib.lat,
                          lon: sib.lon,
                        })
                      }
                      title={`${sib.stopName}${sib.lines.length ? ` (${sib.lines.slice(0, 4).join(', ')})` : ''}`}
                      className="shrink-0 rounded-full border border-black/[0.08] bg-white/65 px-2.5 py-1 text-xs font-medium text-neutral-700 transition hover:bg-white hover:text-neutral-900 cursor-pointer"
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.05] text-neutral-500 transition hover:bg-black/[0.09] hover:text-neutral-900 cursor-pointer"
            aria-label="Chiudi fermata"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Departures / Arrivals Switcher (shown on stations/capolinea with terminating arrivals) */}
        {hasMovementTabs && (
          <div className="mt-2.5 flex items-center gap-1 rounded-full bg-black/[0.05] p-0.5">
            <button
              type="button"
              onClick={() => setMovementTab('departure')}
              className={`flex-1 rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                effectiveMovementTab === 'departure'
                  ? 'bg-neutral-900 text-white shadow-sm'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              Partenze ({departureCount})
            </button>
            <button
              type="button"
              onClick={() => setMovementTab('arrival')}
              className={`flex-1 rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                effectiveMovementTab === 'arrival'
                  ? 'bg-neutral-900 text-white shadow-sm'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              Arrivi ({arrivalCount})
            </button>
          </div>
        )}

        {/* Line Filter Chips */}
        {lines.length > 0 && (
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => onSelectLine(null, data?.feedId || stop.feedId)}
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition cursor-pointer ${
                selectedLine === null
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-black/[0.08] bg-white/65 text-neutral-700 hover:bg-white'
              }`}
            >
              Tutte ({movementScopedArrivals.length})
            </button>
            {lines.map((line) => {
              const active = selectedLine?.toUpperCase() === line.toUpperCase();
              const metroVis = metroVisualByLine.get(line.toUpperCase());
              return (
                <button
                  key={line}
                  type="button"
                  onClick={() =>
                    onSelectLine(active ? null : line, data?.feedId || stop.feedId)
                  }
                  style={
                    metroVis
                      ? {
                          backgroundColor: metroVis.hex,
                          color: metroVis.fgHex,
                          borderColor: active ? '#111827' : 'rgba(0,0,0,0.12)',
                        }
                      : undefined
                  }
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold transition cursor-pointer ${
                    metroVis
                      ? active
                        ? 'ring-2 ring-neutral-900 ring-offset-1 shadow-xs'
                        : selectedLine !== null
                          ? 'opacity-70 hover:opacity-100'
                          : 'hover:brightness-95'
                      : active
                        ? 'border-neutral-900 bg-neutral-900 text-white'
                        : 'border-black/[0.08] bg-white/65 text-neutral-800 hover:bg-white'
                  }`}
                >
                  <span>{metroVis ? metroVis.code : line}</span>
                </button>
              );
            })}
            {onOpenLineTimetable && (data?.feedId || stop.feedId) && (selectedLine || lines[0]) && (
              <button
                type="button"
                onClick={() =>
                  onOpenLineTimetable(
                    (data?.feedId || stop.feedId)!,
                    selectedLine || lines[0],
                  )
                }
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-indigo-200/90 bg-indigo-50/85 px-2.5 py-0.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 cursor-pointer"
                title="Apri tabella oraria completa della linea"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                Orari {selectedLine || lines[0]}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Arrivals list */}
      <div className="flex-1 overflow-y-auto divide-y divide-black/[0.06]">
        {loading && arrivals.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-500 animate-pulse">
            Caricamento mezzi in arrivo...
          </div>
        ) : arrivals.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-500">
            {selectedLine
              ? `Nessun passaggio imminente per la linea ${selectedLine}.`
              : 'Nessun passaggio live rilevato per questa fermata al momento.'}
          </div>
        ) : (
          <>
            {(hasMorePassed || (effectivePassedCount > 0 && upcomingArrivals.length > 0)) && (
              <div className="flex items-center justify-between gap-2 bg-black/[0.02] px-4 py-1.5">
                {hasMorePassed ? (
                  <button
                    type="button"
                    onClick={() =>
                      setPassedShownCount((c) => c + STOP_ARRIVALS_CHUNK)
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white/75 px-2.5 py-0.5 text-xs font-medium text-neutral-700 transition hover:bg-white hover:text-neutral-900 cursor-pointer"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                    Mostra prima (+{Math.min(STOP_ARRIVALS_CHUNK, passedArrivals.length - effectivePassedCount)})
                  </button>
                ) : (
                  <span />
                )}
                {effectivePassedCount > 0 && upcomingArrivals.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPassedShownCount(0)}
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium text-neutral-500 transition hover:bg-black/[0.05] hover:text-neutral-800 cursor-pointer"
                  >
                    Nascondi prima
                  </button>
                )}
              </div>
            )}

            {arrivals.map((arr, idx) => {
              const prevArr = idx > 0 ? arrivals[idx - 1] : null;
              const arrMs = arr.realTimeMs ?? arr.scheduledTimeMs;
              const prevMs = prevArr ? prevArr.realTimeMs ?? prevArr.scheduledTimeMs : undefined;
              const arrDayKey = typeof arrMs === 'number' ? new Date(arrMs).toDateString() : null;
              const prevDayKey = typeof prevMs === 'number' ? new Date(prevMs).toDateString() : null;
              const showTomorrowBanner = Boolean(
                arrDayKey &&
                  arrDayKey !== todayDateKey &&
                  arrDayKey !== prevDayKey,
              );

              const theme = CATEGORY_THEMES[arr.vehicleType];
              const rta = formatClockTime(arr.realTimeMs);
              const eta = formatClockTime(arr.scheduledTimeMs);
              const countdown = formatCompactMinutes(arr.realTimeMs ?? arr.scheduledTimeMs);
              const delay = formatDelayStatus(arr.delaySec, arr.isCancelled);
              const isDelayedRta =
                delay.tone === 'late' ||
                delay.tone === 'cancelled' ||
                (arr.realTimeMs != null &&
                  arr.scheduledTimeMs != null &&
                  arr.realTimeMs - arr.scheduledTimeMs > 45_000);
              const isEarlyRta =
                !isDelayedRta &&
                (delay.tone === 'early' ||
                  (arr.realTimeMs != null &&
                    arr.scheduledTimeMs != null &&
                    arr.scheduledTimeMs - arr.realTimeMs > 45_000));
              const hasClockShift = Boolean(eta && rta && eta !== rta && (isDelayedRta || isEarlyRta));
              const isGenericTrain =
                arr.vehicleType === 'train' && arr.line.trim().toLowerCase() === 'treno';
              const metroVis =
                metroVisualByLine.get(arr.line.toUpperCase()) ??
                (arr.vehicleType === 'metro'
                  ? resolveMetroLineVisual({
                      line: arr.line,
                      vehicleType: 'metro',
                      operator: arr.operator,
                      source: arr.source || arr.vehicleId?.split(':')[0],
                      feedId: stationFeedId,
                      lat: stationLat,
                      lon: stationLon,
                    })
                  : null);
              const arrSource = arr.source || arr.vehicleId?.split(':')[0];
              const opLogo =
                arr.vehicleType === 'train' || arr.vehicleType === 'bus' || arr.vehicleType === 'tram'
                  ? resolveOperatorLogo({
                      vehicleType: arr.vehicleType,
                      operator: arr.operator,
                      line: arr.line,
                      feedId: stationFeedId,
                      source: arrSource,
                    })
                  : null;
              const showOpLogo = Boolean(opLogo?.iconUrl);
              const opPillColor = resolveRoadmapColor({
                vehicleType: arr.vehicleType,
                operator: arr.operator,
                line: arr.line,
                feedId: stationFeedId,
                source: arrSource,
                lat: stationLat,
                lon: stationLon,
              });
              const fallbackFeedId = arr.source || stationFeedId;
              const canOpenTripStatus = Boolean(
                arr.vehicleId || (fallbackFeedId && arr.tripId),
              );
              const canOpenTimetable = Boolean(onOpenLineTimetable && fallbackFeedId && arr.line);
              const clickable = canOpenTripStatus || canOpenTimetable;
              const handleRowActivate = () => {
                const tripFallback: TripSelectionFallback | undefined =
                  fallbackFeedId && arr.tripId
                    ? {
                        feedId: fallbackFeedId,
                        tripId: arr.tripId,
                        stopId: arr.stopId || stop.stopId,
                        line: arr.line,
                        destination: arr.destination,
                        scheduledTimeMs: arr.scheduledTimeMs,
                        realTimeMs: arr.realTimeMs,
                        delaySec: arr.delaySec,
                        isCancelled: arr.isCancelled,
                        isPassed: arr.isPassed,
                        platformLabel: arr.platformLabel,
                      }
                    : undefined;
                if (canOpenTripStatus) {
                  onSelectVehicle(arr.vehicleId ?? null, tripFallback);
                } else if (onOpenLineTimetable && fallbackFeedId) {
                  onOpenLineTimetable(fallbackFeedId, arr.line);
                }
              };

              const targetMs = arr.realTimeMs ?? arr.scheduledTimeMs;
              const canRemind =
                Boolean(onAddReminder) &&
                !arr.isPassed &&
                typeof targetMs === 'number' &&
                targetMs > Date.now() + 60_000;

              return (
                <div key={`${arr.tripId || arr.line}-${arr.stopId || idx}-${arrMs ?? idx}`}>
                  {showTomorrowBanner && (
                    <div className="border-b border-black/[0.05] bg-black/[0.03] px-4 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                      Domani
                    </div>
                  )}
                  <div
                    role={clickable ? 'button' : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    onClick={() => clickable && handleRowActivate()}
                    onKeyDown={(e) => {
                      if (clickable && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        handleRowActivate();
                      }
                    }}
                    className={`w-full px-4 py-2.5 text-left transition ${
                      clickable
                        ? 'hover:bg-white/45 cursor-pointer'
                        : 'cursor-default'
                    } ${arr.isPassed ? 'opacity-55 hover:opacity-85 bg-black/[0.015]' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {showOpLogo && opLogo && <OperatorBadge info={opLogo} size="xs" />}
                        {metroVis ? (
                          <MetroLineBadge visual={metroVis} size="sm" />
                        ) : (
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-bold ${
                              opPillColor ? '' : theme.badgeClass
                            }`}
                            style={
                              opPillColor
                                ? {
                                    backgroundColor: opPillColor.hex,
                                    color: opPillColor.fgHex,
                                  }
                                : undefined
                            }
                            title={isGenericTrain ? 'Treno' : arr.line}
                          >
                            {arr.vehicleType !== 'train' && (
                              <VehicleGlyph
                                type={arr.vehicleType}
                                inverted={!opPillColor || opPillColor.fgHex === '#FFFFFF'}
                                className="h-3.5 w-3.5"
                              />
                            )}
                            <span>{isGenericTrain ? 'TRENO' : arr.line}</span>
                          </span>
                        )}
                        <span className="min-w-0 truncate text-[13.5px] font-medium text-neutral-900">
                          {arr.movement === 'arrival' ? (
                            arr.origin ? (
                              <>
                                <span className="font-normal text-neutral-500">da </span>
                                {arr.origin}
                              </>
                            ) : (
                              'Arrivo capolinea'
                            )
                          ) : (
                            arr.destination || 'In servizio'
                          )}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {arr.isLive && (
                          <span
                            className="h-2 w-2 rounded-full bg-[#15803D]"
                            title="Posizione in tempo reale"
                          />
                        )}
                        {countdown && (
                          <span
                            className={`tnum text-[14px] font-semibold ${
                              isDelayedRta ? 'text-[#DC2626]' : 'text-neutral-900'
                            }`}
                          >
                            {countdown}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-1 flex items-center justify-between gap-2 text-[12.5px] text-neutral-500">
                      <div className="flex items-center gap-2 tnum">
                        {hasClockShift ? (
                          <>
                            <span className="line-through text-neutral-400">{eta}</span>
                            <span
                              className={`font-semibold ${
                                isDelayedRta ? 'text-[#DC2626]' : 'text-[#7C3AED]'
                              }`}
                            >
                              {rta}
                            </span>
                          </>
                        ) : (
                          <span className={isDelayedRta ? 'font-semibold text-[#DC2626]' : 'text-neutral-700'}>
                            {rta ?? eta ?? '--:--'}
                          </span>
                        )}
                        {arr.platformLabel && (
                          <span className="rounded-md border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700">
                            {arr.platformLabel}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {arr.isPassed ? (
                          <span className="text-xs font-medium text-neutral-500">
                            {delay.tone === 'cancelled'
                              ? 'Annullato'
                              : delay.tone === 'late' || delay.tone === 'early'
                                ? `Passato · ${delay.label}`
                                : 'Passato'}
                          </span>
                        ) : (
                          delay.tone !== 'ontime' && (
                            <span
                              className={`text-xs font-semibold ${
                                delay.tone === 'cancelled' || delay.tone === 'late'
                                  ? 'text-[#DC2626]'
                                  : 'text-[#7C3AED]'
                              }`}
                            >
                              {delay.label}
                            </span>
                          )
                        )}
                        {canRemind && targetMs && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddReminder?.(arr.line, title, targetMs);
                            }}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
                            title="Avvisami 3 minuti prima della partenza"
                          >
                            <Bell className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

            {(hasMoreUpcoming || canShowLessUpcoming) && (
              <div className="flex items-center justify-center gap-2 bg-black/[0.02] px-4 py-2">
                {hasMoreUpcoming && (
                  <button
                    type="button"
                    onClick={() =>
                      setUpcomingLimit((l) => l + STOP_ARRIVALS_CHUNK)
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white/80 px-3 py-1 text-xs font-semibold text-neutral-800 transition hover:bg-white cursor-pointer"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                    Mostra dopo (+{Math.min(STOP_ARRIVALS_CHUNK, upcomingArrivals.length - upcomingLimit)})
                  </button>
                )}
                {canShowLessUpcoming && (
                  <button
                    type="button"
                    onClick={() =>
                      setUpcomingLimit((l) => Math.max(STOP_ARRIVALS_CHUNK, l - STOP_ARRIVALS_CHUNK))
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white/60 px-2.5 py-1 text-xs font-medium text-neutral-600 transition hover:bg-white hover:text-neutral-900 cursor-pointer"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                    Mostra meno
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </ResponsiveSheet>
  );
}
