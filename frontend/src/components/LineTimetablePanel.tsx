import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  CalendarClock,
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
  formatDelayBadge,
  formatEtaLabel,
} from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';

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
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[404px] max-w-[100vw] flex-col border-l border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-2xl shadow-black/10">
      {/* Header */}
      <div className="shrink-0 border-b border-neutral-200 px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {target && (
              <button
                type="button"
                onClick={() => onSelectTarget(null)}
                title="Torna all'elenco di tutti i mezzi"
                className="rounded-full border border-neutral-200 p-1.5 text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
            )}
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-white">
              <CalendarClock className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-neutral-900 leading-tight">
                {target ? `Orari Linea ${target.line}` : 'Orari Completi & Timetable'}
              </h2>
              <p className="truncate text-[10px] text-neutral-500">
                {timetable
                  ? `${timetable.city} · ${timetable.operator}${
                      timetable.liveVehiclesCount > 0
                        ? ` · ${timetable.liveVehiclesCount} live`
                        : ''
                    }`
                  : 'Tutti i mezzi nella zona (Bus, Tram, Metro, Treni, Vaporetti)'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              title="Aggiorna orari live"
              className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${ttLoading || areaLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi orari"
              className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Directory Controls OR Direction + Scope Controls */}
        {!target ? (
          <div className="mt-2.5 space-y-2">
            <div className="flex items-center rounded-xl border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 focus-within:border-neutral-400 focus-within:bg-white">
              <Search className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
              <input
                type="text"
                value={dirSearch}
                onChange={(e) => setDirSearch(e.target.value)}
                placeholder="Filtra linea, operatore o tratta (es. 4, 58, M1, RV...)"
                className="w-full bg-transparent px-2 text-xs text-neutral-900 placeholder-neutral-400 outline-none"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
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
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold cursor-pointer transition ${
                    dirTypeFilter === t.id
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          timetable && (
            <div className="mt-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {opLogo && <OperatorBadge info={opLogo} size="xs" />}
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-bold ${
                      CATEGORY_THEMES[timetable.vehicleType]?.badgeClass ?? ''
                    }`}
                  >
                    <VehicleGlyph type={timetable.vehicleType} inverted className="h-3.5 w-4" />
                    <span>{timetable.line}</span>
                  </span>
                  {timetable.longName && (
                    <span className="truncate text-[11px] font-medium text-neutral-600">
                      {timetable.longName}
                    </span>
                  )}
                </div>
              </div>

              {/* Direction Switcher */}
              {timetable.directions.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {timetable.directions.map((d, idx) => (
                    <button
                      key={`dir-${d.directionId}-${idx}`}
                      type="button"
                      onClick={() => {
                        setDirIdx(idx);
                        setStopFilterIdx(null);
                      }}
                      className={`flex-1 min-w-[140px] truncate rounded-xl border px-2.5 py-1.5 text-left text-[10.5px] font-semibold transition cursor-pointer ${
                        idx === dirIdx
                          ? 'border-neutral-900 bg-neutral-900 text-white'
                          : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-white'
                      }`}
                      title={`Direzione ${d.headsign}`}
                    >
                      <ArrowRight className="mr-1 inline h-3 w-3 opacity-75" />
                      {d.headsign} ({d.trips.length})
                    </button>
                  ))}
                </div>
              )}

              {/* Upcoming vs Full Day */}
              {activeDir && (
                <div className="flex items-center justify-between gap-2 text-[10px]">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setShowFullDay(false)}
                      className={`rounded-full border px-2 py-0.5 font-semibold cursor-pointer ${
                        !showFullDay
                          ? 'border-neutral-900 bg-neutral-900 text-white'
                          : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                      }`}
                    >
                      Da adesso ({activeDir.trips.filter((t) => !t.isPassed).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowFullDay(true)}
                      className={`rounded-full border px-2 py-0.5 font-semibold cursor-pointer ${
                        showFullDay
                          ? 'border-neutral-900 bg-neutral-900 text-white'
                          : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                      }`}
                    >
                      Tutta la giornata ({activeDir.trips.length})
                    </button>
                  </div>
                  <span className="text-neutral-400">
                    {timetable.scheduleSource === 'gtfs_static_rt'
                      ? 'GTFS + Live RT'
                      : timetable.scheduleSource === 'scheduled_overlay'
                        ? 'Frequenza programmata'
                        : 'Solo Live'}
                  </span>
                </div>
              )}
            </div>
          )
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
        {!target ? (
          areaLoading ? (
            <div className="py-8 text-center text-xs text-neutral-500 animate-pulse">
              Caricamento linee attive nella tua area...
            </div>
          ) : filteredDirectory.length === 0 ? (
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-center text-xs text-neutral-600">
              Nessuna linea trovata nella vista attuale. Sposta o zooma la mappa sulla tua città e clicca aggiorna.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-1.5">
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
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-left transition hover:border-neutral-400 hover:bg-neutral-50 cursor-pointer"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${
                          theme?.badgeClass ?? ''
                        }`}
                      >
                        <VehicleGlyph type={item.vehicleType} inverted className="h-3.5 w-3.5" />
                        <span>{item.line}</span>
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-neutral-900">
                          {item.longName || `Linea ${item.line}`}
                        </div>
                        <div className="truncate text-[10px] text-neutral-500">
                          {item.city} · {item.operator}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5">
                      {item.liveCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
                          {item.liveCount}
                        </span>
                      )}
                      <ArrowRight className="h-3.5 w-3.5 text-neutral-400" />
                    </div>
                  </button>
                );
              })}
            </div>
          )
        ) : ttLoading ? (
          <div className="py-8 text-center text-xs text-neutral-500 animate-pulse">
            Caricamento fermate e orari completi di linea {target.line}...
          </div>
        ) : ttError ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
            {ttError}
          </div>
        ) : !activeDir ? (
          <div className="py-6 text-center text-xs text-neutral-500">
            Nessuna corsa disponibile oggi per questa linea.
          </div>
        ) : (
          <>
            {/* Interactive Line Stop Strip */}
            {activeDir.stops.length > 0 && (
              <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold text-neutral-500">
                  <span>Fermate ({activeDir.stops.length}) — clicca per vedere orari alla fermata</span>
                  {stopFilterIdx !== null && (
                    <button
                      type="button"
                      onClick={() => setStopFilterIdx(null)}
                      className="text-sky-700 underline cursor-pointer"
                    >
                      Mostra capolinea
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1 overflow-x-auto pb-1">
                  {activeDir.stops.map((st, sIdx) => {
                    const selected = stopFilterIdx === sIdx;
                    return (
                      <button
                        key={`${st.stopId}-${sIdx}`}
                        type="button"
                        onClick={() => setStopFilterIdx(selected ? null : sIdx)}
                        className={`shrink-0 rounded-lg border px-2 py-1 text-left text-[10px] transition cursor-pointer ${
                          selected
                            ? 'border-emerald-700 bg-emerald-700 text-white font-semibold'
                            : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-400'
                        }`}
                        title={`${st.stopName} (+${st.offsetMin} min dal capolinea)`}
                      >
                        <div className="max-w-[115px] truncate">{st.stopName}</div>
                        <div className={`text-[9px] font-mono ${selected ? 'text-emerald-100' : 'text-neutral-400'}`}>
                          +{st.offsetMin}m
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
                    className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-semibold text-sky-700 hover:underline cursor-pointer"
                  >
                    <MapPin className="h-3 w-3" />
                    Apri tabellone completo fermata {selectedStopMeta.stopName}
                  </button>
                )}
              </div>
            )}

            {/* Departure / Passing Times Table */}
            <div className="space-y-1.5">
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
                const countdown = !trip.isPassed ? formatEtaLabel(displayMs) : null;
                const shifted = Boolean(schedClock && liveClock && schedClock !== liveClock);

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
                    className={`rounded-xl border px-3 py-2 transition ${
                      trip.vehicleId
                        ? 'border-emerald-300 bg-emerald-50/40 hover:bg-emerald-50 cursor-pointer'
                        : trip.isPassed
                          ? 'border-neutral-100 bg-neutral-50/40 opacity-60'
                          : 'border-neutral-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-extrabold text-neutral-900">
                          {shifted ? (
                            <>
                              <span className="mr-1 line-through text-neutral-400 font-normal">
                                {schedClock}
                              </span>
                              <span
                                className={
                                  delayInfo?.tone === 'early' ? 'text-violet-700' : 'text-red-600'
                                }
                              >
                                {liveClock}
                              </span>
                            </>
                          ) : (
                            liveClock ?? schedClock ?? '--:--'
                          )}
                        </span>
                        <span className="truncate text-[11px] font-medium text-neutral-700">
                          → {trip.headsign}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {trip.isLive && (
                          <span className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse" />
                        )}
                        {countdown && (
                          <span className="font-mono text-[11px] font-bold text-neutral-900">
                            {countdown}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-1 flex items-center justify-between gap-2 text-[10px]">
                      <div className="flex items-center gap-2 text-neutral-500">
                        {trip.arrivalMs && stopFilterIdx === null && (
                          <span className="font-mono">
                            Arr. capolinea {formatClockTime(trip.arrivalMs)}
                          </span>
                        )}
                        {trip.platformLabel && (
                          <span className="rounded bg-neutral-200/70 px-1.5 py-0.2 font-mono font-semibold text-neutral-700">
                            {trip.platformLabel}
                          </span>
                        )}
                        {trip.vehicleId && (
                          <span className="font-semibold text-emerald-700">Segui live →</span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {!trip.isPassed && displayMs > Date.now() + 60_000 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddReminder({
                                id: `tt-${timetable?.feedId}-${trip.tripId}`,
                                line: timetable?.line || target.line,
                                destination: trip.headsign,
                                stopName: selectedStopMeta?.stopName || activeDir.stops[0]?.stopName || 'Capolinea',
                                targetMs: displayMs,
                                notifyBeforeMin: 3,
                              });
                            }}
                            className="inline-flex items-center gap-0.5 rounded-full border border-neutral-200 bg-white px-1.5 py-0.5 text-[9.5px] font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                          >
                            <Bell className="h-2.5 w-2.5 text-amber-600" />
                            Avvisa
                          </button>
                        )}
                        {delayInfo && (
                          <span
                            className={`font-semibold ${
                              delayInfo.tone === 'cancelled' || delayInfo.tone === 'late'
                                ? 'text-red-600'
                                : delayInfo.tone === 'early'
                                  ? 'text-violet-700'
                                  : 'text-emerald-700'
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
        )}
      </div>
    </aside>
  );
}
