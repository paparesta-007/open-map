import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarClock, ChevronDown, ChevronUp, Maximize2, Navigation, X } from 'lucide-react';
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
import {
  FloatingGlassToolbar,
  FloatingUtilityButtons,
  useScrollCompact,
} from './FloatingGlassToolbar';
import { PlatformBadge } from './PlatformBadge';
import { ResponsiveSheet, useMobileSheet } from './ResponsiveSheet';

function MobileStopExpandButton({ totalCount }: { totalCount: number }) {
  const { isMobile, snap, requestSnap } = useMobileSheet();
  if (!isMobile || snap === 'full' || totalCount <= 3) return null;
  return (
    <div className="px-4 py-2">
      <button
        type="button"
        onClick={() => requestSnap('full')}
        className="flex w-full items-center justify-center gap-1.5 rounded-full border border-black/[0.08] bg-black/[0.04] px-3 py-1.5 text-[12px] font-semibold text-[#1D1D1F] transition hover:bg-black/[0.08] cursor-pointer"
      >
        <Maximize2 className="h-3.5 w-3.5 text-[#636366]" />
        <span>Mostra tutti gli orari ({totalCount})</span>
      </button>
    </div>
  );
}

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
  const [ledToggle, setLedToggle] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const compactActions = useScrollCompact(scrollRef);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setLedToggle((prev) => !prev);
    }, 650);
    return () => window.clearInterval(timer);
  }, []);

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

  const lineFiltered = useMemo(() => {
    if (!selectedLine) return movementScopedArrivals;
    const sel = selectedLine.trim().toUpperCase();
    return movementScopedArrivals.filter((a) => {
      const raw = a.line.trim().toUpperCase();
      if (raw === sel) return true;
      const prefix = raw.match(/^([A-ZÀ-ÿ]+)\s+\d+/)?.[1];
      return Boolean(prefix && prefix === sel);
    });
  }, [movementScopedArrivals, selectedLine]);
  const { passedArrivals, upcomingArrivals } = useMemo(() => {
    const passed: typeof lineFiltered = [];
    const upcoming: typeof lineFiltered = [];
    const nowMs = Date.now();
    for (const a of lineFiltered) {
      const tMs = a.realTimeMs ?? a.scheduledTimeMs;
      const isEffectivelyPassed =
        a.isPassed || (typeof tMs === 'number' && tMs < nowMs - 90_000);
      if (isEffectivelyPassed) passed.push({ ...a, isPassed: true });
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
  const rawLines = (data?.lines ?? []).filter((l) => l && l.trim() !== '?');
  const lines = useMemo(() => {
    if (!hasMovementTabs) return rawLines;
    const present = new Set(movementScopedArrivals.map((a) => a.line.toUpperCase()));
    const filtered = rawLines.filter((l) => present.has(l.toUpperCase()));
    if (filtered.length > 0) return filtered;
    return Array.from(new Set(movementScopedArrivals.map((a) => a.line)));
  }, [hasMovementTabs, movementScopedArrivals, rawLines]);
  const filterChipLines = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      // Hide raw internal hash IDs like "620083_f4a4781b0f83ab1e"
      if (/^\d+_[0-9a-f]{6,}$/i.test(trimmed)) continue;
      const upper = trimmed.toUpperCase();
      // Collapse train codes with numbers ("FR 9308", "RV 2147", "SFM 26934", "ITALO 9958") to category only
      const prefix = upper.match(/^([A-ZÀ-Ÿ]{1,6})\s+\d+[A-Z0-9]*$/)?.[1] ?? trimmed;
      const key = prefix.toUpperCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(prefix);
      }
    }
    return out;
  }, [lines]);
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

  const isTrainStop = useMemo(
    () =>
      Boolean(data?.arrivals.some((a) => a.vehicleType === 'train')) ||
      Boolean(data?.lineShapes?.some((ls) => ls.vehicleType === 'train')) ||
      /:(station|platform:|p:)/i.test(stop.stopId) ||
      /train|rail|ferrovie|trenitalia|italo|sncf|rfi/i.test(stop.feedId || data?.feedId || '') ||
      hasMovementTabs ||
      /^(?:STAZIONE\s+|STAZ\.\s+|TORINO\s+PORTA|MILANO\s+CENTRALE|ROMA\s+TERMINI|FIRENZE\s+S\.M)/i.test(title.trim()),
    [data?.arrivals, data?.feedId, data?.lineShapes, hasMovementTabs, stop.feedId, stop.stopId, title],
  );

  const visibleSiblings = useMemo(
    () =>
      isTrainStop
        ? []
        : (data?.siblingStops ?? [])
            .filter(
              (s) =>
                typeof s.directionLabel === 'string' &&
                !s.directionLabel.includes('StopPoint') &&
                !/:platform:/i.test(s.stopCode || s.stopId),
            )
            .slice(0, 3),
    [data?.siblingStops, isTrainStop],
  );

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Orari fermata">
      {/* Header */}
      <div
        data-sheet-header
        className="border-b border-black/[0.06] px-3.5 pt-2 pb-1.5 sm:px-4 sm:pt-2.5 sm:pb-2 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {!isTrainStop && data?.directionLabel && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
                <span>{data.directionLabel.replace(/^Dir\.\s*/i, '')}</span>
              </div>
            )}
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
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenLineTimetable && (data?.feedId || stop.feedId) && (selectedLine || lines[0]) && (
              <button
                type="button"
                onClick={() =>
                  onOpenLineTimetable(
                    (data?.feedId || stop.feedId)!,
                    selectedLine || lines[0],
                  )
                }
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#3A3A3C] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
                title={`Orari completi ${selectedLine || lines[0]}`}
                aria-label={`Apri orari linea ${selectedLine || lines[0]}`}
              >
                <CalendarClock className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
              aria-label="Chiudi fermata"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {!isTrainStop && onSelectStop && visibleSiblings.length > 0 && (
          <div className="mt-1.5 flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar">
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
                  className="shrink-0 rounded-full border border-black/[0.08] bg-white/80 px-2.5 py-1 text-[11.5px] font-medium text-neutral-700 transition hover:bg-white hover:text-neutral-900 cursor-pointer"
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {/* Departures / Arrivals Switcher (shown on stations/capolinea with terminating arrivals) */}
        {hasMovementTabs && (
          <div className="mt-2.5 flex items-center gap-1 rounded-full bg-black/[0.05] p-0.5">
            <button
              type="button"
              onClick={() => setMovementTab('departure')}
              className={`flex-1 rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                effectiveMovementTab === 'departure'
                  ? 'bg-white text-neutral-900 shadow-xs'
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
                  ? 'bg-white text-neutral-900 shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              Arrivi ({arrivalCount})
            </button>
          </div>
        )}

      </div>

      {/* Arrivals list with floating Liquid Glass controls */}
      <div className="relative flex flex-1 min-h-0 flex-col">
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto pb-20 divide-y divide-black/[0.06]"
        >
        {/* Line Filter Chips (minimal, borderless inactive chips for clear focus) */}
        {filterChipLines.length > 0 && (
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar px-4 py-2">
            <button
              type="button"
              onClick={() => onSelectLine(null, data?.feedId || stop.feedId)}
              aria-pressed={selectedLine === null}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                selectedLine === null
                  ? 'bg-[#1D1D1F] text-white'
                  : 'bg-black/[0.055] text-[#48484A] hover:bg-black/[0.1]'
              }`}
            >
              Tutte
            </button>
            {filterChipLines.map((line) => {
              const active = selectedLine?.toUpperCase() === line.toUpperCase();
              const metroVis = metroVisualByLine.get(line.toUpperCase());
              return (
                <button
                  key={line}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    onSelectLine(active ? null : line, data?.feedId || stop.feedId)
                  }
                  style={
                    metroVis
                      ? {
                          backgroundColor: metroVis.hex,
                          color: metroVis.fgHex,
                        }
                      : undefined
                  }
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                    metroVis
                      ? active
                        ? 'ring-2 ring-[#1D1D1F] ring-offset-1'
                        : selectedLine !== null
                          ? 'opacity-50 hover:opacity-100'
                          : 'hover:brightness-95'
                      : active
                        ? 'bg-[#1D1D1F] text-white'
                        : selectedLine !== null
                          ? 'bg-black/[0.04] text-[#8E8E93] hover:bg-black/[0.08] hover:text-[#1D1D1F]'
                          : 'bg-black/[0.055] text-[#1D1D1F] hover:bg-black/[0.1]'
                  }`}
                >
                  <span>{metroVis ? metroVis.code : line}</span>
                </button>
              );
            })}
          </div>
        )}
        {loading && arrivals.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-500 animate-pulse">
            Caricamento mezzi in arrivo...
          </div>
        ) : arrivals.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-500">
            {selectedLine
              ? `Nessun passaggio imminente per la linea ${selectedLine}.`
              : 'Nessun passaggio live o programmato trovato per questa fermata al momento.'}
          </div>
        ) : (
          <>
            {(hasMorePassed || (effectivePassedCount > 0 && upcomingArrivals.length > 0)) && (
              <div className="flex items-center justify-between gap-2 px-4 py-1.5">
                {hasMorePassed ? (
                  <button
                    type="button"
                    onClick={() =>
                      setPassedShownCount((c) => c + STOP_ARRIVALS_CHUNK)
                    }
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-[#636366] transition hover:text-[#1D1D1F] cursor-pointer"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                    Precedenti (+{Math.min(STOP_ARRIVALS_CHUNK, passedArrivals.length - effectivePassedCount)})
                  </button>
                ) : (
                  <span />
                )}
                {effectivePassedCount > 0 && upcomingArrivals.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPassedShownCount(0)}
                    className="text-[12px] font-medium text-[#8E8E93] transition hover:text-[#1D1D1F] cursor-pointer"
                  >
                    Nascondi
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
              let dayBannerLabel: string | null = null;
              if (
                arrDayKey &&
                arrDayKey !== todayDateKey &&
                arrDayKey !== prevDayKey &&
                typeof arrMs === 'number'
              ) {
                const startOfToday = new Date();
                startOfToday.setHours(0, 0, 0, 0);
                const startOfTomorrow = startOfToday.getTime() + 86400000;
                const startOfDayAfter = startOfTomorrow + 86400000;
                if (arrMs < startOfToday.getTime()) {
                  dayBannerLabel = 'Ieri';
                } else if (arrMs >= startOfTomorrow && arrMs < startOfDayAfter) {
                  dayBannerLabel = 'Domani';
                } else if (arrMs >= startOfDayAfter) {
                  dayBannerLabel = new Date(arrMs).toLocaleDateString('it-IT', {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  });
                }
              }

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
                arr.vehicleType === 'train' &&
                (arr.line.trim().toLowerCase() === 'treno' || arr.line.trim() === '?');
              const cleanLineLabel =
                arr.line && arr.line.trim() !== '?'
                  ? arr.line
                  : arr.vehicleType === 'train'
                    ? 'TRENO'
                    : arr.vehicleType === 'metro'
                      ? 'M'
                      : arr.vehicleType === 'tram'
                        ? 'TRAM'
                        : 'BUS';
              // Always show the train number for rail arrivals even when opened directly
              // from a station (where arr.line can contain only "SFM", "TGV", "FR", "REG", etc.)
              let badgeDisplayLabel = isGenericTrain ? 'TRENO' : cleanLineLabel;
              if (arr.vehicleType === 'train' && !/\d/.test(cleanLineLabel)) {
                const tripStr = (arr.tripId || '').trim();
                const destStr = (arr.destination || '').trim();
                const numFromTrip = tripStr.match(
                  /(?:^|[:_\-\s])(?:IT|FR|FA|FB|ICN?|EC|EN|RV|REG|SFM|TGV|SNCF)?\s*(\d{3,5})(?=$|[:_\-\s])/i,
                )?.[1];
                const numFromDest = /^\d{3,5}$/.test(destStr) ? destStr : undefined;
                const extractedNum = numFromTrip || numFromDest;
                if (extractedNum) {
                  badgeDisplayLabel = isGenericTrain
                    ? extractedNum
                    : `${cleanLineLabel} ${extractedNum}`;
                }
              }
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
                !arr.isCancelled &&
                typeof targetMs === 'number' &&
                targetMs > Date.now() + 60_000;

              return (
                <div key={`${arr.tripId || arr.line}-${arr.stopId || idx}-${arrMs ?? idx}`}>
                  {dayBannerLabel && (
                    <div className="border-b border-black/[0.05] bg-black/[0.03] px-4 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                      {dayBannerLabel}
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
                    } ${
                      arr.isCancelled
                        ? 'opacity-50 bg-red-50/40 hover:opacity-75'
                        : arr.isPassed
                          ? 'opacity-55 hover:opacity-85 bg-black/[0.015]'
                          : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {showOpLogo && opLogo && <OperatorBadge info={opLogo} size="xs" />}
                        {metroVis ? (
                          <MetroLineBadge visual={metroVis} size="sm" />
                        ) : (
                          <span
                            className={`inline-flex h-[22px] shrink-0 items-center justify-center gap-1 rounded px-1.5 text-[11px] font-bold leading-none ${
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
                                className="h-3 w-3"
                              />
                            )}
                            <span>{badgeDisplayLabel}</span>
                          </span>
                        )}
                        <span className="min-w-0 truncate text-[13px] font-medium text-neutral-900">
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

                      <div className="flex shrink-0 items-center gap-1.5">
                        {arr.isCancelled ? (
                          <span className="inline-flex items-center rounded-md bg-red-100/90 px-1.5 py-0.5 text-[11px] font-bold text-[#DC2626]">
                            Soppresso
                          </span>
                        ) : !arr.isPassed && arr.atPlatform ? (
                          <span
                            className="inline-flex items-center gap-1 px-1 py-0.5"
                            title="Treno al binario in stazione"
                          >
                            <span
                              className={`h-2.5 w-2.5 rounded-full transition-opacity duration-150 bg-[#15803D]  ${
                                ledToggle ? 'opacity-100' : 'opacity-0'
                              }`}
                            />
                            <span
                              className={`h-2.5 w-2.5 rounded-full transition-opacity duration-150 bg-[#15803D] ${
                                !ledToggle ? 'opacity-100' : 'opacity-0'
                              }`}
                            />
                          </span>
                        ) : countdown === 'Ora' ? (
                          <span className="tnum text-[13.5px] font-semibold text-[#059669]">
                            Ora
                          </span>
                        ) : (
                          <>
                            {arr.isLive && (
                              <span
                                className="h-2 w-2 rounded-full bg-[#15803D]"
                                title="Posizione in tempo reale"
                              />
                            )}
                            {countdown && (
                              <span
                                className={`tnum text-[13.5px] font-semibold ${
                                  isDelayedRta ? 'text-[#DC2626]' : 'text-neutral-900'
                                }`}
                              >
                                <span>{countdown}</span>
                                {typeof arr.delaySec === 'number' &&
                                  Math.abs(arr.delaySec) >= 60 && (
                                    <span
                                      className={`ml-1 text-[12px] font-medium ${
                                        isDelayedRta ? 'text-[#DC2626]' : 'text-[#7C3AED]'
                                      }`}
                                    >
                                      ({arr.delaySec > 0 ? `+${Math.round(arr.delaySec / 60)}` : Math.round(arr.delaySec / 60)})
                                    </span>
                                  )}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-neutral-500">
                      <div className="flex items-center gap-2 tnum">
                        {(arr.platformLabel || arr.confirmedPlatform || arr.scheduledPlatform) && (
                          <PlatformBadge
                            platformLabel={arr.platformLabel}
                            scheduledPlatform={arr.scheduledPlatform}
                            confirmedPlatform={arr.confirmedPlatform}
                            isPlatformConfirmed={arr.isPlatformConfirmed}
                            compact
                          />
                        )}
                       
                      </div>
                      <div className="flex items-center gap-2 tnum">
                        {arr.isCancelled ? (
                          <span className="line-through text-neutral-400">
                            {eta ?? rta ?? '--:--'}
                          </span>
                        ) : hasClockShift ? (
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
            <MobileStopExpandButton totalCount={arrivals.length} />
          </>
        )}
        </div>

        <FloatingGlassToolbar
          compact={compactActions}
          leading={
            onPlanTo ? (
              <button
                type="button"
                onClick={onPlanTo}
                title="Calcola percorso fino a questa fermata"
                aria-label="Vai a questa fermata"
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[#007AFF] px-4 text-[13.5px] font-semibold text-white shadow-[0_10px_24px_rgba(0,122,255,0.34)] transition hover:bg-[#0066D6] active:scale-95 cursor-pointer md:h-10 md:text-[13px]"
              >
                <Navigation className="h-4 w-4 shrink-0" />
                <span
                  className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    compactActions ? 'max-w-0 opacity-0 -ml-1.5' : 'max-w-[100px] opacity-100'
                  }`}
                >
                  Vai
                </span>
              </button>
            ) : undefined
          }
          trailing={
            <FloatingUtilityButtons
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onShare={onShare}
              coords={
                stop.lat !== undefined && stop.lon !== undefined
                  ? { lat: stop.lat, lon: stop.lon }
                  : undefined
              }
            />
          }
        />
      </div>
    </ResponsiveSheet>
  );
}
