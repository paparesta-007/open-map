import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  ChevronRight,
  MapPin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  DepartureReminder,
  LineSearchResult,
  LineTimetableResponse,
  StopSelection,
  VehicleType,
} from '../types';
import { OperatorBadge, resolveOperatorLogo } from '../utils/operatorLogos';
import {
  formatClockTime,
  formatCompactMinutes,
  formatDelayBadge,
} from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { ResponsiveSheet, type SheetSnap } from './ResponsiveSheet';

export interface TimetableTarget {
  feedId: string;
  line: string;
  label?: string;
}

interface LineTimetablePanelProps {
  target: TimetableTarget | null;
  viewportCenter: { lat: number; lon: number };
  onSelectTarget: (target: TimetableTarget | null) => void;
  onHighlightShape?: (shape: Array<[number, number]>, fit?: boolean) => void;
  onSelectStop?: (stop: StopSelection) => void;
  onSelectVehicle: (vehicleId: string) => void;
  onAddReminder: (rem: DepartureReminder) => void;
  onClose: () => void;
}

type DirectoryTypeFilter = 'all' | 'bus' | 'tram' | 'metro' | 'train' | 'ship';

export function LineTimetablePanel({
  target,
  viewportCenter,
  onSelectTarget,
  onHighlightShape,
  onSelectStop,
  onSelectVehicle,
  onAddReminder,
  onClose,
}: LineTimetablePanelProps) {
  const [areaLines, setAreaLines] = useState<LineSearchResult[]>([]);
  const [areaLoading, setAreaLoading] = useState(false);
  const [dirTypeFilter, setDirTypeFilter] = useState<DirectoryTypeFilter>('all');
  const [dirSearch, setDirSearch] = useState('');

  const [timetable, setTimetable] = useState<LineTimetableResponse | null>(null);
  const [ttLoading, setTtLoading] = useState(false);
  const [ttError, setTtError] = useState<string | null>(null);
  const [dirIdx, setDirIdx] = useState(0);
  const [showFullDay, setShowFullDay] = useState(false);
  const [stopFilterIdx, setStopFilterIdx] = useState<number | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('half');

  // Load lines operating around the current map center when browsing Directory
  useEffect(() => {
    if (target) return;
    const controller = new AbortController();
    setAreaLoading(true);

    const params = new URLSearchParams({
      minLat: String(viewportCenter.lat - 0.14),
      maxLat: String(viewportCenter.lat + 0.14),
      minLon: String(viewportCenter.lon - 0.2),
      maxLon: String(viewportCenter.lon + 0.2),
      limit: '120',
    });

    fetch(`${API_HTTP_BASE}/api/lines/area?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : { lines: [] }))
      .then((json: { lines?: LineSearchResult[] }) => {
        if (!controller.signal.aborted) {
          setAreaLines(Array.isArray(json.lines) ? json.lines : []);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setAreaLines([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setAreaLoading(false);
      });

    return () => controller.abort();
  }, [target, viewportCenter.lat, viewportCenter.lon, refreshNonce]);

  // Load selected line's full daily + live timetable (auto-refresh every 20s)
  useEffect(() => {
    if (!target) {
      setTimetable(null);
      return;
    }
    setDirIdx(0);
    setStopFilterIdx(null);
    setTtError(null);

    let active = true;
    const controller = new AbortController();

    const fetchTimetable = async (silent = false) => {
      if (!silent) setTtLoading(true);
      try {
        const params = new URLSearchParams({
          feedId: target.feedId,
          line: target.line,
        });
        const res = await fetch(`${API_HTTP_BASE}/api/lines/timetable?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!active || controller.signal.aborted) return;
        if (res.ok) {
          const json = (await res.json()) as LineTimetableResponse;
          setTimetable(json);
          setTtError(null);
          const firstDir = json.directions[0];
          if (firstDir && firstDir.shape.length >= 2 && !silent) {
            onHighlightShape?.(firstDir.shape, true);
          }
        } else {
          if (!silent) {
            setTimetable(null);
            setTtError('Orario dettagliato non disponibile per questa linea.');
          }
        }
      } catch {
        if (active && !controller.signal.aborted && !silent) {
          setTtError('Errore nel caricamento orari.');
        }
      } finally {
        if (active && !controller.signal.aborted && !silent) setTtLoading(false);
      }
    };

    void fetchTimetable(false);
    const interval = window.setInterval(() => {
      void fetchTimetable(true);
    }, 20_000);

    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.feedId, target?.line, refreshNonce]);

  const activeDir = timetable?.directions[dirIdx] ?? timetable?.directions[0] ?? null;

  useEffect(() => {
    if (activeDir && activeDir.shape.length >= 2) {
      onHighlightShape?.(activeDir.shape, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirIdx]);

  const filteredDirectory = useMemo(() => {
    const q = dirSearch.trim().toLowerCase();
    return areaLines.filter((item) => {
      if (dirTypeFilter !== 'all' && item.vehicleType !== dirTypeFilter) return false;
      if (!q) return true;
      return (
        item.line.toLowerCase().includes(q) ||
        (item.longName?.toLowerCase().includes(q) ?? false) ||
        item.operator.toLowerCase().includes(q) ||
        item.city.toLowerCase().includes(q)
      );
    });
  }, [areaLines, dirTypeFilter, dirSearch]);

  const visibleTrips = useMemo(() => {
    if (!activeDir) return [];
    const upcoming = activeDir.trips.filter((t) => !t.isPassed);
    if (showFullDay || upcoming.length === 0) return activeDir.trips;
    return upcoming;
  }, [activeDir, showFullDay]);

  const selectedStopMeta =
    activeDir && stopFilterIdx !== null ? activeDir.stops[stopFilterIdx] ?? null : null;

  const opLogo = timetable
    ? resolveOperatorLogo({
        vehicleType: timetable.vehicleType,
        operator: timetable.operator,
        line: timetable.line,
        feedId: timetable.feedId,
      })
    : null;

  return (
    <ResponsiveSheet
      onClose={onClose}
      initialSnap="half"
      snap={sheetSnap}
      onSnapChange={setSheetSnap}
      ariaLabel="Orari completi linee"
    >
      {/* Header */}
      <div className="shrink-0 border-b border-neutral-100 px-5 pt-4 pb-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {target && (
              <button
                type="button"
                onClick={() => onSelectTarget(null)}
                title="Tutte le linee della zona"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-[#6E6E73] hover:bg-neutral-200 hover:text-[#1D1D1F] transition cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-[18px] font-semibold tracking-tight text-[#1D1D1F]">
                {target ? `Orari · Linea ${target.line}` : 'Orari linee'}
              </h2>
              {timetable ? (
                <p className="mt-0.5 truncate text-[13px] text-[#6E6E73]">
                  {timetable.city} · {timetable.operator}
                  {timetable.liveVehiclesCount > 0 ? ` · ${timetable.liveVehiclesCount} attivi live` : ''}
                </p>
              ) : !target ? (
                <p className="mt-0.5 truncate text-[12.5px] text-[#6E6E73]">
                  Scegli una linea per vedere partenze e fermate
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              title="Aggiorna orari live"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#6E6E73] hover:bg-neutral-100 hover:text-[#1D1D1F] transition cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${ttLoading || areaLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi orari"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#6E6E73] hover:bg-neutral-100 hover:text-[#1D1D1F] transition cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Directory Controls OR Direction + Scope Controls */}
        {!target ? (
          <div className="mt-3.5 space-y-2.5">
            <div className="flex items-center rounded-xl bg-neutral-100 px-3 py-2 focus-within:bg-white focus-within:ring-2 focus-within:ring-[#007AFF]/20 transition">
              <Search className="h-4 w-4 text-neutral-400 shrink-0" />
              <input
                type="text"
                value={dirSearch}
                onFocus={() => setSheetSnap('full')}
                onChange={(e) => setDirSearch(e.target.value)}
                placeholder="Cerca linea, operatore o tratta (4, 58, M1, RV...)"
                className="w-full bg-transparent px-2.5 text-[15px] md:text-[13.5px] text-[#1D1D1F] placeholder-neutral-400 outline-none"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'all', label: `Tutte (${areaLines.length})` },
                  { id: 'bus', label: 'Bus' },
                  { id: 'tram', label: 'Tram' },
                  { id: 'metro', label: 'Metro' },
                  { id: 'train', label: 'Treni' },
                  { id: 'ship', label: 'Navi' },
                ] as Array<{ id: DirectoryTypeFilter; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDirTypeFilter(t.id)}
                  className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium cursor-pointer transition ${
                    dirTypeFilter === t.id
                      ? 'bg-[#1D1D1F] text-white'
                      : 'bg-neutral-100 text-[#6E6E73] hover:bg-neutral-200/70 hover:text-[#1D1D1F]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          timetable && (
            <div className="mt-3 space-y-3">
              <div className="flex items-center gap-2 min-w-0">
                {opLogo && <OperatorBadge info={opLogo} size="sm" />}
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12.5px] font-bold ${
                    CATEGORY_THEMES[timetable.vehicleType]?.badgeClass ?? ''
                  }`}
                >
                  <VehicleGlyph type={timetable.vehicleType} inverted className="h-3.5 w-3.5" />
                  <span>{timetable.line}</span>
                </span>
                {timetable.longName && (
                  <span className="truncate text-[13px] font-medium text-[#6E6E73]">
                    {timetable.longName}
                  </span>
                )}
              </div>

              {/* Apple Segmented Direction Switcher with explicit Origin -> Destination */}
              {timetable.directions.length > 0 && (
                <div className="space-y-1.5 rounded-xl bg-neutral-100 p-1">
                  {timetable.directions.map((d, idx) => {
                    const originStopName = d.stops[0]?.stopName;
                    const destStopName = d.headsign || d.stops[d.stops.length - 1]?.stopName || 'Capolinea';
                    return (
                      <button
                        key={`dir-${d.directionId}-${idx}`}
                        type="button"
                        onClick={() => {
                          setDirIdx(idx);
                          setStopFilterIdx(null);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left transition cursor-pointer ${
                          idx === dirIdx
                            ? 'bg-white text-[#1D1D1F] shadow-xs'
                            : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                        }`}
                        title={
                          originStopName
                            ? `Da ${originStopName} verso ${destStopName}`
                            : `Direzione ${destStopName}`
                        }
                      >
                        <div className="min-w-0 flex-1">
                          {originStopName && (
                            <div className="truncate text-[11px] font-medium text-[#6E6E73]">
                              Parte da: {originStopName}
                            </div>
                          )}
                          <div className="flex items-center gap-1.5 truncate text-[13px] font-semibold">
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#007AFF]" />
                            <span className="truncate">{destStopName}</span>
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] font-medium text-[#6E6E73] tabular-nums">
                          {d.stops.length} ferm.
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Upcoming vs Full Day */}
              {activeDir && (
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 rounded-full bg-neutral-100 p-0.5">
                    <button
                      type="button"
                      onClick={() => setShowFullDay(false)}
                      className={`rounded-full px-3 py-1 text-[12px] font-medium cursor-pointer transition ${
                        !showFullDay
                          ? 'bg-white text-[#1D1D1F] shadow-xs font-semibold'
                          : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      Da adesso ({activeDir.trips.filter((t) => !t.isPassed).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowFullDay(true)}
                      className={`rounded-full px-3 py-1 text-[12px] font-medium cursor-pointer transition ${
                        showFullDay
                          ? 'bg-white text-[#1D1D1F] shadow-xs font-semibold'
                          : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      Tutta la giornata ({activeDir.trips.length})
                    </button>
                  </div>
                  {timetable.liveVehiclesCount > 0 && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#15803D]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#15803D] animate-pulse" />
                      Live
                    </span>
                  )}
                </div>
              )}
            </div>
          )
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {!target ? (
          areaLoading ? (
            <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
              Caricamento linee attive nella zona...
            </div>
          ) : filteredDirectory.length === 0 ? (
            <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50 p-5 text-center text-[13px] text-[#6E6E73]">
              Nessuna linea trovata nella vista attuale. Sposta o zooma la mappa e aggiorna.
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
              {filteredDirectory.map((item) => {
                const theme = CATEGORY_THEMES[item.vehicleType as VehicleType];
                return (
                  <button
                    key={`${item.feedId}-${item.routeId}-${item.line}`}
                    type="button"
                    onClick={() =>
                      onSelectTarget({
                        feedId: item.feedId,
                        line: item.line,
                        label: item.longName,
                      })
                    }
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-neutral-50 cursor-pointer"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12.5px] font-bold ${
                          theme?.badgeClass ?? ''
                        }`}
                      >
                        <VehicleGlyph type={item.vehicleType} inverted className="h-3.5 w-3.5" />
                        <span>{item.line}</span>
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium text-[#1D1D1F]">
                          {item.longName || `Linea ${item.line}`}
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-[#6E6E73]">
                          {item.city} · {item.operator}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 flex items-center gap-2">
                      {item.liveCount > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
                          {item.liveCount}
                        </span>
                      )}
                      <ChevronRight className="h-4 w-4 text-neutral-300" />
                    </div>
                  </button>
                );
              })}
            </div>
          )
        ) : ttLoading ? (
          <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
            Caricamento fermate e orari linea {target.line}...
          </div>
        ) : ttError ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-900">
            {ttError}
          </div>
        ) : !activeDir ? (
          <div className="py-8 text-center text-[13px] text-[#6E6E73]">
            Nessuna corsa disponibile oggi per questa linea.
          </div>
        ) : (
          <>
            {/* Interactive Line Stop Strip */}
            {activeDir.stops.length > 0 && (
              <div className="rounded-2xl border border-neutral-200/90 bg-neutral-50/70 p-3.5">
                <div className="mb-2 flex items-center justify-between gap-2 text-[12px] font-medium text-[#6E6E73]">
                  <span>
                    Fermate della tratta ({activeDir.stops.length}) · tocca per orari alla fermata
                  </span>
                  {stopFilterIdx !== null && (
                    <button
                      type="button"
                      onClick={() => setStopFilterIdx(null)}
                      className="shrink-0 font-medium text-[#007AFF] hover:underline cursor-pointer"
                    >
                      Torna al capolinea
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                  {activeDir.stops.map((st, sIdx) => {
                    const selected = stopFilterIdx === sIdx;
                    return (
                      <button
                        key={`${st.stopId}-${sIdx}`}
                        type="button"
                        onClick={() => setStopFilterIdx(selected ? null : sIdx)}
                        className={`shrink-0 rounded-xl border px-2.5 py-1.5 text-left transition cursor-pointer ${
                          selected
                            ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white font-medium'
                            : 'border-neutral-200/80 bg-white text-[#1D1D1F] hover:border-neutral-300'
                        }`}
                        title={`${st.stopName} (+${st.offsetMin} min dal capolinea)`}
                      >
                        <div className="max-w-[140px] truncate text-[12.5px] font-medium">
                          {sIdx === 0 ? `Capolinea · ${st.stopName}` : st.stopName}
                        </div>
                        <div
                          className={`text-[11px] tabular-nums ${
                            selected ? 'text-neutral-300' : 'text-[#6E6E73]'
                          }`}
                        >
                          {sIdx === 0 ? 'Partenza (+0 min)' : `+${st.offsetMin} min dal capol.`}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {selectedStopMeta && onSelectStop && (
                  <button
                    type="button"
                    onClick={() =>
                      onSelectStop({
                        stopId: selectedStopMeta.stopId,
                        stopCode: selectedStopMeta.stopCode,
                        stopName: selectedStopMeta.stopName,
                        feedId: timetable?.feedId,
                        lat: selectedStopMeta.lat,
                        lon: selectedStopMeta.lon,
                      })
                    }
                    className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#007AFF] hover:underline cursor-pointer"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    Apri tabellone fermata {selectedStopMeta.stopName}
                  </button>
                )}
              </div>
            )}

            {/* Explicit Context Banner: WHICH line, WHICH stop/origin, WHICH destination */}
            {(() => {
              const originCapolinea = activeDir.stops[0]?.stopName || 'Capolinea iniziale';
              const terminalCapolinea =
                activeDir.stops[activeDir.stops.length - 1]?.stopName || activeDir.headsign || 'Capolinea';
              const refStopLabel = selectedStopMeta ? selectedStopMeta.stopName : originCapolinea;
              return (
                <>
                  <div className="rounded-2xl border border-blue-200/70 bg-blue-50/60 px-3.5 py-2.5 text-[12.5px]">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-[#1D1D1F]">
                        {selectedStopMeta
                          ? `Orari di passaggio a: ${selectedStopMeta.stopName}`
                          : `Partenze dal capolinea: ${originCapolinea}`}
                      </span>
                      {selectedStopMeta && selectedStopMeta.offsetMin > 0 && (
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-[#007AFF] border border-blue-200/70 tabular-nums">
                          +{selectedStopMeta.offsetMin} min da {originCapolinea}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#6E6E73]">
                      Linea <span className="font-semibold text-[#1D1D1F]">{timetable?.line}</span> ·{' '}
                      Direzione{' '}
                      <span className="font-medium text-[#1D1D1F]">
                        {activeDir.headsign || terminalCapolinea}
                      </span>
                    </div>
                  </div>

                  {/* Unified Departures List */}
                  <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
                    {visibleTrips.map((trip) => {
                      const displayMs =
                        stopFilterIdx !== null && trip.stopEpochMs[stopFilterIdx]
                          ? trip.stopEpochMs[stopFilterIdx]!
                          : trip.realTimeDepartureMs;
                      const schedMs =
                        stopFilterIdx !== null
                          ? (trip.stopEpochMs[stopFilterIdx] ?? trip.departureMs) -
                            (trip.delaySec ?? 0) * 1000
                          : trip.departureMs;
                      const schedClock = formatClockTime(schedMs);
                      const liveClock = formatClockTime(displayMs);
                      const delayInfo = formatDelayBadge(trip.delaySec, trip.isCancelled);
                      const countdown = !trip.isPassed ? formatCompactMinutes(displayMs) : null;
                      const showShift = Boolean(
                        schedClock &&
                          liveClock &&
                          schedClock !== liveClock &&
                          delayInfo &&
                          delayInfo.tone !== 'ontime',
                      );
                      const destLabel = trip.headsign || activeDir.headsign || terminalCapolinea;

                      return (
                        <div
                          key={trip.tripId}
                          role={trip.vehicleId ? 'button' : undefined}
                          tabIndex={trip.vehicleId ? 0 : undefined}
                          onClick={() => trip.vehicleId && onSelectVehicle(trip.vehicleId)}
                          onKeyDown={(e) => {
                            if (trip.vehicleId && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              onSelectVehicle(trip.vehicleId);
                            }
                          }}
                          className={`px-4 py-3.5 transition ${
                            trip.vehicleId
                              ? 'hover:bg-neutral-50/90 cursor-pointer'
                              : trip.isPassed
                                ? 'bg-neutral-50/40 opacity-55'
                                : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${
                                  CATEGORY_THEMES[timetable!.vehicleType]?.badgeClass ?? ''
                                }`}
                              >
                                {timetable?.line}
                              </span>
                              <span className="text-[16px] font-semibold tabular-nums text-[#1D1D1F]">
                                {showShift ? (
                                  <>
                                    <span className="mr-1.5 text-[13px] line-through text-neutral-400 font-normal">
                                      {schedClock}
                                    </span>
                                    <span
                                      className={
                                        delayInfo?.tone === 'early'
                                          ? 'text-[#7C3AED]'
                                          : 'text-[#DC2626]'
                                      }
                                    >
                                      {liveClock}
                                    </span>
                                  </>
                                ) : (
                                  schedClock ?? liveClock ?? '--:--'
                                )}
                              </span>

                              {trip.isLive && (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full bg-[#15803D] animate-pulse"
                                  title="Corsa monitorata live"
                                />
                              )}

                              {trip.platformLabel && (
                                <span className="shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11.5px] font-semibold text-[#1D1D1F]">
                                  {trip.platformLabel}
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {countdown && (
                                <span className="text-[15px] font-semibold tabular-nums text-[#1D1D1F]">
                                  {countdown}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="mt-1.5 text-[12.5px] font-medium text-[#1D1D1F] truncate">
                            {selectedStopMeta ? `Passa da ${refStopLabel}` : `Parte da ${refStopLabel}`} →{' '}
                            {destLabel}
                          </div>

                          <div className="mt-1 flex items-center justify-between gap-2 text-[12px]">
                            <div className="flex items-center gap-2.5 text-[#6E6E73] min-w-0 truncate">
                              {trip.arrivalMs && stopFilterIdx === null && (
                                <span className="tabular-nums truncate">
                                  Arrivo {formatClockTime(trip.arrivalMs)} a {terminalCapolinea}
                                </span>
                              )}
                              {trip.vehicleId && (
                                <span className="shrink-0 font-medium text-[#007AFF]">
                                  Segui mezzo
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {!trip.isPassed && displayMs > Date.now() + 60_000 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAddReminder({
                                      id: `tt-${timetable?.feedId}-${trip.tripId}`,
                                      line: timetable?.line || target.line,
                                      destination: destLabel,
                                      stopName: refStopLabel,
                                      targetMs: displayMs,
                                      notifyBeforeMin: 3,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-medium text-[#1D1D1F] hover:bg-neutral-200/80 transition cursor-pointer"
                                >
                                  <Bell className="h-3 w-3 text-amber-600" />
                                  Avvisa
                                </button>
                              )}
                              {delayInfo && (
                                <span
                                  className={`font-medium ${
                                    delayInfo.tone === 'cancelled' || delayInfo.tone === 'late'
                                      ? 'text-[#DC2626]'
                                      : delayInfo.tone === 'early'
                                        ? 'text-[#7C3AED]'
                                        : 'text-[#15803D]'
                                  }`}
                                >
                                  {delayInfo.label}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              );
            })()}
          </>
        )}
      </div>
    </ResponsiveSheet>
  );
}
