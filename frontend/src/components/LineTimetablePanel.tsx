import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  MapPin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { TripSelectionFallback } from '../App';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  DepartureReminder,
  LineSearchResult,
  LineTimetableDirection,
  LineTimetableResponse,
  LineTimetableStop,
  LineTimetableTrip,
  MapStopPin,
  StopLineShape,
  StopSelection,
  UnifiedSearchResponse,
  VehicleType,
} from '../types';
import { MetroLineBadge, resolveMetroLineVisual } from '../utils/metroIcons';
import {
  OperatorBadge,
  resolveOperatorLogo,
  resolveRoadmapColor,
} from '../utils/operatorLogos';
import {
  formatClockTime,
  formatCompactMinutes,
  formatDelayBadge,
} from '../utils/routeFormatting';
import {
  baseStopPlaceKey,
  findMatchingStopIndices,
  findNearestGroupedStop,
  groupTimetableStops,
  normStopKey,
} from '../utils/timetableStops';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { PlatformBadge } from './PlatformBadge';
import { ResponsiveSheet, type SheetSnap } from './ResponsiveSheet';

export interface TimetableTarget {
  feedId: string;
  line: string;
  label?: string;
  stopId?: string;
  stopName?: string;
  lat?: number;
  lon?: number;
  autoNearestStop?: boolean;
}

export interface LineMapFocus {
  feedId: string;
  line: string;
  vehicleType?: VehicleType;
  shapes: StopLineShape[];
  vehicleIds: string[];
  activeDirectionFilter: string;
}

interface LineTimetablePanelProps {
  target: TimetableTarget | null;
  viewportCenter: { lat: number; lon: number };
  onSelectTarget: (target: TimetableTarget | null) => void;
  onHighlightShape?: (shape: Array<[number, number]>, fit?: boolean) => void;
  onLineMapFocusChange?: (focus: LineMapFocus | null) => void;
  onSelectStop?: (stop: StopSelection) => void;
  onSelectVehicle: (vehicleId: string | null, tripFallback?: TripSelectionFallback) => void;
  onAddReminder: (rem: DepartureReminder) => void;
  onClose: () => void;
}

type DirectoryTypeFilter = 'all' | 'bus' | 'tram' | 'metro' | 'train' | 'ship';
type SearchScopeTab = 'all' | 'lines' | 'stops';

function cleanTimetableStopName(rawName: string): string {
  const trimmed = rawName.trim();
  const m = trimmed.match(/^fermata\s+\d+\s*[-–:]\s*(.+)$/i);
  if (m?.[1]) return `Fermata ${m[1].trim()}`;
  const bare = trimmed.match(/^\d{2,6}\s*[-–:]\s*(.+)$/);
  if (bare?.[1]) return `Fermata ${bare[1].trim()}`;
  return trimmed;
}

const STOP_TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  train: { label: 'Treno', cls: 'bg-red-50 text-red-700 border-red-200/80' },
  metro: { label: 'Metro', cls: 'bg-pink-50 text-pink-700 border-pink-200/80' },
  tram: { label: 'Tram', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200/80' },
  bus: { label: 'Bus', cls: 'bg-blue-50 text-blue-700 border-blue-200/80' },
  ship: { label: 'Nave', cls: 'bg-amber-50 text-amber-700 border-amber-200/80' },
};

interface UnifiedTripRow {
  branchIdx: number;
  dir: LineTimetableDirection;
  trip: LineTimetableTrip;
  originLabel: string;
  destLabel: string;
  displayMs: number;
  schedMs: number;
  isPassed: boolean;
  arrClock: string | null;
}

export function LineTimetablePanel({
  target,
  viewportCenter,
  onSelectTarget,
  onHighlightShape,
  onLineMapFocusChange,
  onSelectStop,
  onSelectVehicle,
  onAddReminder,
  onClose,
}: LineTimetablePanelProps) {
  const [areaLines, setAreaLines] = useState<LineSearchResult[]>([]);
  const [areaLoading, setAreaLoading] = useState(false);
  const [dirTypeFilter, setDirTypeFilter] = useState<DirectoryTypeFilter>('all');
  const [dirSearch, setDirSearch] = useState('');
  const [dirSearchScope, setDirSearchScope] = useState<SearchScopeTab>('all');
  const [searchStops, setSearchStops] = useState<MapStopPin[]>([]);
  const [searchLines, setSearchLines] = useState<LineSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const [timetable, setTimetable] = useState<LineTimetableResponse | null>(null);
  const [ttLoading, setTtLoading] = useState(false);
  const [ttError, setTtError] = useState<string | null>(null);
  const [selectedDestFilter, setSelectedDestFilter] = useState<string>('ALL');
  const [showFullDay, setShowFullDay] = useState(false);
  const [selectedStopKey, setSelectedStopKey] = useState<string | null>(null);
  const [stopPickerOpen, setStopPickerOpen] = useState(false);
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

  // Search transit stops & lines only (excluding generic places/POIs) when user types in the single Orari input
  useEffect(() => {
    if (target) return;
    const q = dirSearch.trim();
    if (q.length < 2) {
      setSearchStops([]);
      setSearchLines([]);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q,
          lat: viewportCenter.lat.toFixed(5),
          lon: viewportCenter.lon.toFixed(5),
        });
        const res = await fetch(`${API_HTTP_BASE}/api/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;
        const json = (await res.json()) as UnifiedSearchResponse;
        if (!controller.signal.aborted) {
          setSearchStops(Array.isArray(json.stops) ? json.stops : []);
          setSearchLines(Array.isArray(json.routes) ? json.routes : []);
        }
      } catch {
        if (!controller.signal.aborted) {
          setSearchStops([]);
          setSearchLines([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [target, dirSearch, viewportCenter.lat, viewportCenter.lon]);

  // Load selected line's daily + live timetable (auto-refresh every 20s)
  useEffect(() => {
    if (!target) {
      setTimetable(null);
      return;
    }
    setSelectedDestFilter('ALL');
    setSelectedStopKey(null);
    setStopPickerOpen(false);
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
        if (!target.autoNearestStop) {
          if (target.stopId) params.set('stopId', target.stopId);
          if (target.stopName) params.set('stopName', target.stopName);
        }
        if (typeof target.lat === 'number') params.set('lat', String(target.lat));
        if (typeof target.lon === 'number') params.set('lon', String(target.lon));

        const res = await fetch(`${API_HTTP_BASE}/api/lines/timetable?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!active || controller.signal.aborted) return;
        if (res.ok) {
          const json = (await res.json()) as LineTimetableResponse;
          setTimetable(json);
          setTtError(null);
          if (!silent) {
            const grouped = groupTimetableStops(json.directions);
            if (
              target.autoNearestStop &&
              typeof target.lat === 'number' &&
              typeof target.lon === 'number'
            ) {
              const nearest = findNearestGroupedStop(grouped, target.lat, target.lon);
              setSelectedStopKey(nearest ? nearest.key : null);
              setSelectedDestFilter('ALL');
            } else if (json.filterStopName) {
              const filterNorm = normStopKey(json.filterStopName);
              const filterBase = baseStopPlaceKey(json.filterStopName);
              const matched = grouped.find(
                (g) =>
                  g.nameKeys.has(filterNorm) ||
                  normStopKey(g.displayName) === filterNorm ||
                  (filterBase && g.baseKey === filterBase),
              );
              setSelectedStopKey(matched ? matched.key : filterNorm);
              setSelectedDestFilter('ALL');
            } else {
              setSelectedStopKey(null);
              setSelectedDestFilter('ALL');
            }
          }
          const combinedShapePoints = json.directions.flatMap((d) =>
            d.shape.length >= 2 ? d.shape : [],
          );
          if (combinedShapePoints.length >= 2 && !silent) {
            onHighlightShape?.(combinedShapePoints, true);
          }
        } else if (!silent) {
          setTimetable(null);
          setTtError('Orario dettagliato non disponibile per questa linea.');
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
  }, [
    target?.feedId,
    target?.line,
    target?.stopId,
    target?.stopName,
    target?.autoNearestStop,
    target?.lat,
    target?.lon,
    refreshNonce,
  ]);

  // Isolate the selected line on the map (both Verso A & B, or a specific direction when filtered)
  useEffect(() => {
    if (!target) {
      onLineMapFocusChange?.(null);
      return;
    }

    const activeTimetable =
      timetable &&
      timetable.feedId === target.feedId &&
      timetable.line.trim().toUpperCase() === target.line.trim().toUpperCase()
        ? timetable
        : null;

    if (!activeTimetable) {
      onLineMapFocusChange?.({
        feedId: target.feedId,
        line: target.line,
        shapes: [],
        vehicleIds: [],
        activeDirectionFilter: selectedDestFilter,
      });
      return;
    }

    const destNorm = selectedDestFilter === 'ALL' ? '' : normStopKey(selectedDestFilter);
    const shapes: StopLineShape[] = [];
    const vehicleIds = new Set<string>();

    activeTimetable.directions.forEach((dir, idx) => {
      const matchingTrips = destNorm
        ? dir.trips.filter(
            (t) => normStopKey(t.headsign || dir.headsign) === destNorm,
          )
        : dir.trips;
      const dirMatches = !destNorm || normStopKey(dir.headsign) === destNorm || matchingTrips.length > 0;
      if (!dirMatches) return;

      const branchVehicleIds: string[] = [];
      for (const trip of matchingTrips) {
        if (trip.vehicleId) {
          vehicleIds.add(trip.vehicleId);
          branchVehicleIds.push(trip.vehicleId);
        }
      }

      if (dir.shape.length >= 2) {
        shapes.push({
          line: activeTimetable.line,
          branchId: `${dir.directionId}-${idx}`,
          headsign: dir.headsign,
          feedId: activeTimetable.feedId,
          operator: activeTimetable.operator,
          vehicleType: activeTimetable.vehicleType,
          shape: dir.shape,
          stops: dir.stops.map((st, si, arr) => ({
            id: st.stopId,
            name: st.stopName,
            lat: st.lat,
            lon: st.lon,
            isTerminus: si === 0 || si === arr.length - 1,
          })),
          vehicleIds: branchVehicleIds,
        });
      }
    });

    onLineMapFocusChange?.({
      feedId: activeTimetable.feedId,
      line: activeTimetable.line,
      vehicleType: activeTimetable.vehicleType,
      shapes,
      vehicleIds: Array.from(vehicleIds),
      activeDirectionFilter: selectedDestFilter,
    });
  }, [target, timetable, selectedDestFilter, onLineMapFocusChange]);

  useEffect(() => {
    return () => {
      onLineMapFocusChange?.(null);
    };
  }, [onLineMapFocusChange]);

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

  // Deduplicated bidirectional stops across outbound & inbound directions (~15 instead of 30)
  const availableStops = useMemo(() => {
    if (!timetable) return [];
    return groupTimetableStops(timetable.directions);
  }, [timetable]);

  const selectedStopGroup = useMemo(() => {
    if (!selectedStopKey) return null;
    return availableStops.find((s) => s.key === selectedStopKey) ?? null;
  }, [selectedStopKey, availableStops]);

  const selectedStopMeta = useMemo(() => {
    if (!selectedStopKey) return null;
    if (selectedStopGroup) {
      return {
        ...selectedStopGroup.meta,
        stopName: selectedStopGroup.displayName,
      } satisfies LineTimetableStop;
    }
    if (timetable?.filterStopName && normStopKey(timetable.filterStopName) === selectedStopKey) {
      return {
        stopId: target?.stopId || '',
        stopName: timetable.filterStopName,
        lat: target?.lat ?? viewportCenter.lat,
        lon: target?.lon ?? viewportCenter.lon,
        offsetMin: 0,
      } satisfies LineTimetableStop;
    }
    return null;
  }, [selectedStopKey, selectedStopGroup, timetable?.filterStopName, target, viewportCenter]);

  // Flatten trips across BOTH directions, matching the selected bidirectional stop
  const stopMatchedTrips = useMemo(() => {
    if (!timetable) return [] as UnifiedTripRow[];
    const rows: UnifiedTripRow[] = [];
    const filterNorm = selectedStopKey;
    const serverFilteredSameStop =
      Boolean(filterNorm) &&
      Boolean(timetable.filterStopName) &&
      (Boolean(
        selectedStopGroup &&
          (selectedStopGroup.nameKeys.has(normStopKey(timetable.filterStopName)) ||
            selectedStopGroup.baseKey === baseStopPlaceKey(timetable.filterStopName)),
      ) ||
        normStopKey(timetable.filterStopName) === filterNorm);
    const now = Date.now();

    timetable.directions.forEach((dir, branchIdx) => {
      const originFallback = dir.stops[0]?.stopName || '';
      const matchingIndices =
        selectedStopGroup
          ? findMatchingStopIndices(dir.stops, selectedStopGroup)
          : filterNorm && !serverFilteredSameStop
            ? dir.stops.reduce<number[]>((acc, st, i) => {
                if (normStopKey(st.stopName) === filterNorm) acc.push(i);
                return acc;
              }, [])
            : [];

      if (filterNorm && !serverFilteredSameStop && matchingIndices.length === 0) {
        return;
      }

      for (const trip of dir.trips) {
        let displayMs = trip.realTimeDepartureMs;
        let schedMs = trip.departureMs;
        let isPassed = trip.isPassed;

        if (serverFilteredSameStop && trip.targetStopMs !== undefined) {
          displayMs = trip.targetStopMs;
          schedMs =
            trip.targetStopSchedMs ??
            trip.targetStopMs - (trip.delaySec ?? 0) * 1000;
          isPassed = displayMs < now - 60_000;
        } else if (matchingIndices.length > 0) {
          const validIdx = matchingIndices.find(
            (idx) => trip.stopEpochMs[idx] !== null && trip.stopEpochMs[idx] !== undefined,
          );
          if (validIdx === undefined) continue;
          const stopTime = trip.stopEpochMs[validIdx]!;
          displayMs = stopTime;
          schedMs = stopTime - (trip.delaySec ?? 0) * 1000;
          isPassed = displayMs < now - 60_000;
        }

        const destLabel =
          trip.headsign ||
          dir.headsign ||
          dir.stops[dir.stops.length - 1]?.stopName ||
          timetable.line;
        const originLabel = trip.originName || originFallback;
        const arrClock =
          !filterNorm && trip.arrivalMs ? formatClockTime(trip.arrivalMs) : null;

        rows.push({
          branchIdx,
          dir,
          trip,
          originLabel,
          destLabel,
          displayMs,
          schedMs,
          isPassed,
          arrClock,
        });
      }
    });

    rows.sort((a, b) => a.displayMs - b.displayMs);
    return rows;
  }, [timetable, selectedStopKey, selectedStopGroup]);

  // Distinct destination pills built directly from actual trips (replaces fake "Verso X / da Y")
  const destinationPills = useMemo(() => {
    const counts = new Map<string, { label: string; count: number; shape: Array<[number, number]> }>();
    for (const r of stopMatchedTrips) {
      const k = normStopKey(r.destLabel);
      if (!k) continue;
      const existing = counts.get(k);
      if (existing) {
        existing.count++;
      } else {
        counts.set(k, { label: r.destLabel, count: 1, shape: r.dir.shape });
      }
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
  }, [stopMatchedTrips]);

  const destFilteredTrips = useMemo(() => {
    if (selectedDestFilter === 'ALL') return stopMatchedTrips;
    const fNorm = normStopKey(selectedDestFilter);
    return stopMatchedTrips.filter((r) => normStopKey(r.destLabel) === fNorm);
  }, [stopMatchedTrips, selectedDestFilter]);

  const visibleTrips = useMemo(() => {
    const upcoming = destFilteredTrips.filter((r) => !r.isPassed);
    if (showFullDay || upcoming.length === 0) return destFilteredTrips;
    return upcoming;
  }, [destFilteredTrips, showFullDay]);

  const opLogo = timetable
    ? resolveOperatorLogo({
        vehicleType: timetable.vehicleType,
        operator: timetable.operator,
        line: timetable.line,
        feedId: timetable.feedId,
      })
    : null;

  const headerMetroVisual = timetable
    ? resolveMetroLineVisual({
        vehicleType: timetable.vehicleType,
        line: timetable.line,
        operator: timetable.operator,
        feedId: timetable.feedId,
        city: timetable.city,
        lat: target?.lat ?? viewportCenter.lat,
        lon: target?.lon ?? viewportCenter.lon,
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
      <div className="shrink-0 border-b border-black/[0.06] px-5 pt-4 pb-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {target && (
              <button
                type="button"
                onClick={() => onSelectTarget(null)}
                title="Tutte le linee della zona"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-[#6E6E73] hover:bg-black/[0.09] hover:text-[#1D1D1F] transition cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-[18px] font-semibold tracking-tight text-[#1D1D1F]">
                {target ? `Orari · Linea ${target.line}` : 'Orari'}
              </h2>
              {timetable ? (
                <p className="mt-0.5 truncate text-[13px] text-[#6E6E73]">
                  {timetable.city} · {timetable.operator}
                  {timetable.liveVehiclesCount > 0 ? ` · ${timetable.liveVehiclesCount} attivi live` : ''}
                </p>
              ) : !target ? (
                <p className="mt-0.5 truncate text-[12.5px] text-[#6E6E73]">
                  Cerca fermate, stazioni o linee bus, tram, metro e treni
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              title="Aggiorna orari live"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.11] hover:text-[#1D1D1F] transition cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${ttLoading || areaLoading || searchLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi orari"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.11] hover:text-[#1D1D1F] transition cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Directory Controls OR Line Controls */}
        {!target ? (
          <div className="mt-3 space-y-2.5">
            <div className="flex items-center gap-2 rounded-2xl border border-black/[0.08] bg-white/80 px-3 py-2.5 shadow-2xs focus-within:border-[#007AFF]/40 focus-within:bg-white focus-within:ring-2 focus-within:ring-[#007AFF]/15 transition">
              <Search className="h-4 w-4 text-[#007AFF] shrink-0" />
              <input
                type="text"
                value={dirSearch}
                onFocus={() => setSheetSnap('full')}
                onChange={(e) => {
                  setDirSearch(e.target.value);
                  if (!e.target.value.trim()) setDirSearchScope('all');
                }}
                placeholder="Cerca fermata, stazione o linea..."
                className="w-full bg-transparent text-[15px] md:text-[13.5px] text-[#1D1D1F] placeholder-neutral-400 outline-none"
              />
              {dirSearch && (
                <button
                  type="button"
                  onClick={() => setDirSearch('')}
                  aria-label="Cancella ricerca"
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-neutral-500 hover:bg-black/[0.1] hover:text-neutral-800 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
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
                      : 'bg-black/[0.05] text-[#6E6E73] hover:bg-black/[0.09] hover:text-[#1D1D1F]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          timetable && (
            <div className="mt-3 space-y-2.5">
              <div className="flex items-center gap-2 min-w-0">
                {opLogo?.iconUrl && <OperatorBadge info={opLogo} size="sm" />}
                {headerMetroVisual ? (
                  <MetroLineBadge visual={headerMetroVisual} size="sm" />
                ) : (
                  (() => {
                    const brandColor = resolveRoadmapColor({
                      vehicleType: timetable.vehicleType,
                      operator: timetable.operator,
                      line: timetable.line,
                      feedId: timetable.feedId,
                      city: timetable.city,
                    });
                    return (
                      <span
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-black/10 px-2.5 py-1 text-[12.5px] font-bold"
                        style={{ backgroundColor: brandColor.hex, color: brandColor.fgHex }}
                      >
                        {timetable.vehicleType !== 'train' && (
                          <VehicleGlyph
                            type={timetable.vehicleType}
                            inverted={brandColor.fgHex === '#FFFFFF'}
                            className="h-3.5 w-3.5"
                          />
                        )}
                        <span>{timetable.line}</span>
                      </span>
                    );
                  })()
                )}
                {timetable.longName && (
                  <span className="truncate text-[13px] font-medium text-[#6E6E73]">
                    {timetable.longName}
                  </span>
                )}
              </div>

              {/* Clean Destination Chips built from actual served terminals (replaces misleading Verso A / Verso B box) */}
              {destinationPills.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectedDestFilter('ALL')}
                    className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition cursor-pointer ${
                      selectedDestFilter === 'ALL'
                        ? 'bg-[#1D1D1F] text-white'
                        : 'bg-black/[0.05] text-[#6E6E73] hover:bg-black/[0.09] hover:text-[#1D1D1F]'
                    }`}
                  >
                    Tutte ({stopMatchedTrips.length})
                  </button>
                  {destinationPills.map((dp) => {
                    const isActive =
                      normStopKey(selectedDestFilter) === normStopKey(dp.label);
                    return (
                      <button
                        key={dp.label}
                        type="button"
                        onClick={() => {
                          setSelectedDestFilter(isActive ? 'ALL' : dp.label);
                          if (!isActive && dp.shape.length >= 2) {
                            onHighlightShape?.(dp.shape, false);
                          }
                        }}
                        className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition cursor-pointer ${
                          isActive
                            ? 'bg-[#007AFF] text-white'
                            : 'bg-black/[0.05] text-[#1D1D1F] hover:bg-black/[0.09]'
                        }`}
                      >
                        → {dp.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Upcoming vs Full Day */}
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
                    Prossime ({destFilteredTrips.filter((t) => !t.isPassed).length})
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
                    Tutte oggi ({destFilteredTrips.length})
                  </button>
                </div>
                {timetable.liveVehiclesCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#15803D]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#15803D] animate-pulse" />
                    {timetable.liveVehiclesCount} in viaggio
                  </span>
                )}
              </div>
            </div>
          )
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-3.5 space-y-3">
        {!target ? (
          dirSearch.trim().length >= 2 ? (
            (() => {
              const qLower = dirSearch.trim().toLowerCase();
              const filteredStops = searchStops.filter(
                (s) => dirTypeFilter === 'all' || s.vehicleType === dirTypeFilter,
              );
              const areaLineKeys = new Set(
                filteredDirectory.map((l) => `${l.feedId}:${l.routeId}:${l.line}`),
              );
              const mergedLinesMap = new Map<string, LineSearchResult>();
              for (const l of filteredDirectory) {
                const k = `${l.feedId}:${l.routeId}:${l.line}`;
                if (!mergedLinesMap.has(k)) mergedLinesMap.set(k, l);
              }
              for (const l of searchLines) {
                if (dirTypeFilter !== 'all' && l.vehicleType !== dirTypeFilter) continue;
                const k = `${l.feedId}:${l.routeId}:${l.line}`;
                if (!mergedLinesMap.has(k)) mergedLinesMap.set(k, l);
              }
              const mergedLines = Array.from(mergedLinesMap.values()).sort((a, b) => {
                const al = a.line.toLowerCase();
                const bl = b.line.toLowerCase();
                const aExact = al === qLower ? 3 : al.startsWith(qLower) ? 2 : 0;
                const bExact = bl === qLower ? 3 : bl.startsWith(qLower) ? 2 : 0;
                if (aExact !== bExact) return bExact - aExact;
                const aLocal = areaLineKeys.has(`${a.feedId}:${a.routeId}:${a.line}`) ? 1 : 0;
                const bLocal = areaLineKeys.has(`${b.feedId}:${b.routeId}:${b.line}`) ? 1 : 0;
                if (aLocal !== bLocal) return bLocal - aLocal;
                return a.line.localeCompare(b.line, 'it', { numeric: true });
              });

              if (searchLoading && filteredStops.length === 0 && mergedLines.length === 0) {
                return (
                  <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
                    Ricerca fermate e linee in corso...
                  </div>
                );
              }

              if (filteredStops.length === 0 && mergedLines.length === 0) {
                return (
                  <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50 p-5 text-center text-[13px] text-[#6E6E73]">
                    Nessuna fermata, stazione o linea trovata per "{dirSearch.trim()}".
                  </div>
                );
              }

              const showLinesSection =
                mergedLines.length > 0 && (dirSearchScope === 'all' || dirSearchScope === 'lines');
              const showStopsSection =
                filteredStops.length > 0 && (dirSearchScope === 'all' || dirSearchScope === 'stops');
              const visibleLines = dirSearchScope === 'all' ? mergedLines.slice(0, 5) : mergedLines;
              const visibleStops =
                dirSearchScope === 'all' ? filteredStops.slice(0, 5) : filteredStops;

              return (
                <div className="space-y-3">
                  {/* Clean scope switcher so lines & stops never fight in a single long scroll */}
                  <div className="flex items-center gap-1.5 rounded-xl bg-neutral-100/90 p-1">
                    {(
                      [
                        { id: 'all', label: 'Tutti' },
                        { id: 'lines', label: `Linee (${mergedLines.length})` },
                        { id: 'stops', label: `Fermate (${filteredStops.length})` },
                      ] as Array<{ id: SearchScopeTab; label: string }>
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDirSearchScope(tab.id)}
                        className={`flex-1 rounded-lg px-2.5 py-1 text-[12px] font-semibold transition cursor-pointer ${
                          dirSearchScope === tab.id
                            ? 'bg-white text-[#1D1D1F] shadow-xs'
                            : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {showLinesSection && (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between px-1">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                          Linee ({mergedLines.length})
                        </span>
                        {dirSearchScope === 'all' && mergedLines.length > visibleLines.length && (
                          <button
                            type="button"
                            onClick={() => setDirSearchScope('lines')}
                            className="text-[11.5px] font-semibold text-[#007AFF] hover:underline cursor-pointer"
                          >
                            Vedi tutte ({mergedLines.length})
                          </button>
                        )}
                      </div>
                      <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
                        {visibleLines.map((item) => {
                          const itemLogo = resolveOperatorLogo({
                            vehicleType: item.vehicleType,
                            operator: item.operator,
                            line: item.line,
                            feedId: item.feedId,
                          });
                          const itemMetroVis =
                            item.vehicleType === 'metro'
                              ? resolveMetroLineVisual({
                                  vehicleType: 'metro',
                                  operator: item.operator,
                                  line: item.line,
                                  feedId: item.feedId,
                                  city: item.city,
                                })
                              : null;
                          const itemColor = resolveRoadmapColor({
                            vehicleType: item.vehicleType,
                            operator: item.operator,
                            line: item.line,
                            feedId: item.feedId,
                            city: item.city,
                          });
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
                              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-neutral-50 cursor-pointer"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                {itemLogo?.iconUrl && <OperatorBadge info={itemLogo} size="xs" />}
                                {itemMetroVis ? (
                                  <MetroLineBadge visual={itemMetroVis} size="sm" />
                                ) : (
                                  <span
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1 text-[12.5px] font-bold"
                                    style={{ backgroundColor: itemColor.hex, color: itemColor.fgHex }}
                                  >
                                    {item.vehicleType !== 'train' && (
                                      <VehicleGlyph
                                        type={item.vehicleType}
                                        inverted={itemColor.fgHex === '#FFFFFF'}
                                        className="h-3.5 w-3.5"
                                      />
                                    )}
                                    <span>{item.line}</span>
                                  </span>
                                )}
                                <div className="min-w-0">
                                  <div className="truncate text-[13.5px] font-medium text-[#1D1D1F]">
                                    {item.longName || `Linea ${item.line}`}
                                  </div>
                                  <div className="mt-0.5 truncate text-[12px] text-[#6E6E73]">
                                    {item.city} · {item.operator}
                                  </div>
                                </div>
                              </div>
                              <ChevronRight className="h-4 w-4 text-neutral-300" />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {showStopsSection && (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between px-1">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                          Fermate e Stazioni ({filteredStops.length})
                        </span>
                        {dirSearchScope === 'all' && filteredStops.length > visibleStops.length && (
                          <button
                            type="button"
                            onClick={() => setDirSearchScope('stops')}
                            className="text-[11.5px] font-semibold text-[#007AFF] hover:underline cursor-pointer"
                          >
                            Vedi tutte ({filteredStops.length})
                          </button>
                        )}
                      </div>
                      <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
                        {visibleStops.map((s) => {
                          const typeBadge = STOP_TYPE_BADGE[s.vehicleType] ?? STOP_TYPE_BADGE.bus;
                          return (
                            <button
                              key={`${s.feedId}:${s.stopId}`}
                              type="button"
                              onClick={() => onSelectStop?.(s)}
                              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-neutral-50 cursor-pointer"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-neutral-700">
                                  <VehicleGlyph type={s.vehicleType} className="h-3.5 w-3.5" />
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="truncate text-[13.5px] font-medium text-[#1D1D1F]">
                                      {cleanTimetableStopName(s.stopName)}
                                    </span>
                                    <span
                                      className={`shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-semibold ${typeBadge.cls}`}
                                    >
                                      {typeBadge.label}
                                    </span>
                                  </div>
                                  {s.desc && (
                                    <div className="mt-0.5 truncate text-[11.5px] text-[#6E6E73]">
                                      {s.desc}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <ChevronRight className="h-4 w-4 shrink-0 text-neutral-300" />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()
          ) : areaLoading ? (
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
                const itemLogo = resolveOperatorLogo({
                  vehicleType: item.vehicleType,
                  operator: item.operator,
                  line: item.line,
                  feedId: item.feedId,
                });
                const itemMetroVis =
                  item.vehicleType === 'metro'
                    ? resolveMetroLineVisual({
                        vehicleType: 'metro',
                        operator: item.operator,
                        line: item.line,
                        feedId: item.feedId,
                        city: item.city,
                      })
                    : null;
                const itemColor = resolveRoadmapColor({
                  vehicleType: item.vehicleType,
                  operator: item.operator,
                  line: item.line,
                  feedId: item.feedId,
                  city: item.city,
                });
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
                    <div className="flex min-w-0 items-center gap-2.5">
                      {itemLogo?.iconUrl && <OperatorBadge info={itemLogo} size="xs" />}
                      {itemMetroVis ? (
                        <MetroLineBadge visual={itemMetroVis} size="sm" />
                      ) : (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1 text-[12.5px] font-bold"
                          style={{ backgroundColor: itemColor.hex, color: itemColor.fgHex }}
                        >
                          {item.vehicleType !== 'train' && (
                            <VehicleGlyph
                              type={item.vehicleType}
                              inverted={itemColor.fgHex === '#FFFFFF'}
                              className="h-3.5 w-3.5"
                            />
                          )}
                          <span>{item.line}</span>
                        </span>
                      )}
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
            Caricamento orari linea {target.line}...
          </div>
        ) : ttError ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-900">
            {ttError}
          </div>
        ) : !timetable || timetable.directions.length === 0 ? (
          <div className="py-8 text-center text-[13px] text-[#6E6E73]">
            Nessuna corsa disponibile oggi per questa linea.
          </div>
        ) : (
          (() => {
            const brandColor = resolveRoadmapColor({
              vehicleType: timetable.vehicleType,
              operator: timetable.operator,
              line: timetable.line,
              feedId: timetable.feedId,
              city: timetable.city,
              lat: target.lat ?? viewportCenter.lat,
              lon: target.lon ?? viewportCenter.lon,
            });
            return (
              <>
                {/* Stop Filter Picker across all served stops */}
                {availableStops.length > 0 && (
                  <div className="rounded-2xl border border-neutral-200/90 bg-neutral-50/80">
                    <button
                      type="button"
                      onClick={() => setStopPickerOpen((v) => !v)}
                      className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-white/60 rounded-2xl cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <MapPin className="h-4 w-4 shrink-0 text-[#007AFF]" />
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-[#6E6E73]">
                            {selectedStopMeta
                              ? target.autoNearestStop
                                ? 'Fermata più vicina al mezzo · entrambe le direzioni'
                                : 'Partenze dalla fermata · entrambe le direzioni'
                              : 'Fermata di partenza'}
                          </div>
                          <div className="truncate text-[13.5px] font-semibold text-[#1D1D1F]">
                            {selectedStopMeta ? selectedStopMeta.stopName : 'Tutte le fermate (da capolinea)'}
                          </div>
                        </div>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#1D1D1F] border border-neutral-200/80">
                        Scegli ({availableStops.length})
                        {stopPickerOpen ? (
                          <ChevronUp className="h-3.5 w-3.5 text-neutral-500" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-neutral-500" />
                        )}
                      </span>
                    </button>

                    {selectedStopMeta && (
                      <div className="flex items-center justify-between gap-2 border-t border-neutral-200/70 px-3.5 py-1.5 text-[12px]">
                        <button
                          type="button"
                          onClick={() => {
                            if (timetable.filterStopName && target.stopId) {
                              onSelectTarget({ feedId: target.feedId, line: target.line, label: target.label });
                            } else {
                              setSelectedStopKey(null);
                            }
                          }}
                          className="text-neutral-600 hover:text-neutral-900 cursor-pointer"
                        >
                          Mostra tutte le fermate
                        </button>
                        {onSelectStop && selectedStopMeta.stopId && (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectStop({
                                stopId: selectedStopMeta.stopId,
                                stopCode: selectedStopMeta.stopCode,
                                stopName: selectedStopMeta.stopName,
                                feedId: timetable.feedId,
                                lat: selectedStopMeta.lat,
                                lon: selectedStopMeta.lon,
                              })
                            }
                            className="font-semibold text-[#007AFF] hover:underline cursor-pointer"
                          >
                            Vedi tutte le linee qui →
                          </button>
                        )}
                      </div>
                    )}

                    {stopPickerOpen && (
                      <div className="max-h-56 overflow-y-auto border-t border-neutral-200/80 bg-white divide-y divide-neutral-100 rounded-b-2xl">
                        <button
                          type="button"
                          onClick={() => {
                            if (timetable.filterStopName && target.stopId) {
                              onSelectTarget({ feedId: target.feedId, line: target.line, label: target.label });
                            } else {
                              setSelectedStopKey(null);
                            }
                            setStopPickerOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[12.5px] transition cursor-pointer ${
                            selectedStopKey === null ? 'bg-blue-50/70 font-semibold text-[#1D1D1F]' : 'hover:bg-neutral-50 text-[#1D1D1F]'
                          }`}
                        >
                          <span>Tutte le fermate (partenza dal capolinea)</span>
                        </button>
                        {availableStops.map((st, sIdx) => {
                          const selected = selectedStopKey === st.key;
                          return (
                            <button
                              key={`${st.key}-${sIdx}`}
                              type="button"
                              onClick={() => {
                                setSelectedStopKey(st.key);
                                setStopPickerOpen(false);
                              }}
                              className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[12.5px] transition cursor-pointer ${
                                selected ? 'bg-blue-50/70 font-semibold text-[#1D1D1F]' : 'hover:bg-neutral-50 text-[#1D1D1F]'
                              }`}
                            >
                              <span className="min-w-0 truncate">{st.displayName}</span>
                              {st.rawNames.size === 1 && st.meta.stopCode && (
                                <span className="shrink-0 text-[11px] text-neutral-400 tabular-nums">
                                  #{st.meta.stopCode}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Trips List */}
                {visibleTrips.length === 0 ? (
                  <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50 p-5 text-center text-[13px] text-[#6E6E73]">
                    Nessuna corsa trovata con questo filtro.
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white divide-y divide-neutral-100">
                    {visibleTrips.map((row) => {
                      const { trip, displayMs, schedMs, isPassed, originLabel, destLabel, arrClock } = row;
                      const schedClock = formatClockTime(schedMs);
                      const liveClock = formatClockTime(displayMs);
                      const delayInfo = formatDelayBadge(trip.delaySec, trip.isCancelled);
                      const countdown = !isPassed ? formatCompactMinutes(displayMs) : null;
                      const showShift = Boolean(
                        schedClock &&
                          liveClock &&
                          schedClock !== liveClock &&
                          delayInfo &&
                          delayInfo.tone !== 'ontime',
                      );
                      const canOpenStatus = Boolean(trip.vehicleId || trip.tripId);
                      const handleOpenTrip = () => {
                        const fallback: TripSelectionFallback = {
                          feedId: timetable.feedId,
                          tripId: trip.tripId,
                          stopId: selectedStopMeta?.stopId || target.stopId,
                          line: timetable.line,
                          destination: destLabel,
                          scheduledTimeMs: schedMs,
                          realTimeMs: displayMs,
                          delaySec: trip.delaySec,
                          isCancelled: trip.isCancelled,
                          isPassed,
                          platformLabel: trip.platformLabel,
                        };
                        onSelectVehicle(trip.vehicleId ?? null, fallback);
                      };

                      return (
                        <div
                          key={`${row.branchIdx}-${trip.tripId}`}
                          role={canOpenStatus ? 'button' : undefined}
                          tabIndex={canOpenStatus ? 0 : undefined}
                          onClick={() => canOpenStatus && handleOpenTrip()}
                          onKeyDown={(e) => {
                            if (canOpenStatus && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              handleOpenTrip();
                            }
                          }}
                          className={`px-4 py-3 transition ${
                            canOpenStatus
                              ? 'hover:bg-neutral-50/90 cursor-pointer'
                              : ''
                          } ${isPassed ? 'opacity-55 hover:opacity-85 bg-black/[0.015]' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 min-w-0">
                              {headerMetroVisual ? (
                                <MetroLineBadge visual={headerMetroVisual} size="xs" />
                              ) : (
                                <span
                                  className="inline-flex shrink-0 items-center rounded-md border border-black/10 px-1.5 py-0.5 text-[11px] font-bold"
                                  style={{ backgroundColor: brandColor.hex, color: brandColor.fgHex }}
                                >
                                  {timetable.line}
                                </span>
                              )}
                              <span className="text-[15.5px] font-semibold tabular-nums text-[#1D1D1F]">
                                {showShift ? (
                                  <>
                                    <span className="mr-1.5 text-[12.5px] line-through text-neutral-400 font-normal">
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

                              {trip.isLive && !isPassed && (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full bg-[#15803D] animate-pulse"
                                  title="Corsa in tempo reale"
                                />
                              )}

                              {(trip.platformLabel || trip.confirmedPlatform || trip.scheduledPlatform) && (
                                <PlatformBadge
                                  platformLabel={trip.platformLabel}
                                  scheduledPlatform={trip.scheduledPlatform}
                                  confirmedPlatform={trip.confirmedPlatform}
                                  isPlatformConfirmed={trip.isPlatformConfirmed}
                                  compact
                                />
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {countdown && (
                                <span className="text-[14px] font-semibold tabular-nums text-[#1D1D1F]">
                                  {countdown}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="mt-1 flex items-center justify-between gap-2 text-[12.5px]">
                            <div className="min-w-0 truncate font-medium text-[#1D1D1F]">
                              {!selectedStopKey && originLabel && normStopKey(originLabel) !== normStopKey(destLabel) ? (
                                <>
                                  <span className="font-normal text-[#6E6E73]">{originLabel}</span>
                                  <span className="mx-1 text-neutral-400">→</span>
                                  <span>{destLabel}</span>
                                </>
                              ) : (
                                <>
                                  <span className="text-neutral-400 mr-1">→</span>
                                  <span>{destLabel}</span>
                                </>
                              )}
                            </div>
                            {isPassed ? (
                              <span className="shrink-0 text-[11.5px] font-medium text-neutral-500">
                                {delayInfo?.tone === 'cancelled'
                                  ? 'Annullato'
                                  : delayInfo && delayInfo.tone !== 'ontime'
                                    ? `Passato · ${delayInfo.label}`
                                    : 'Passato'}
                              </span>
                            ) : (
                              delayInfo && (
                                <span
                                  className={`shrink-0 text-[11.5px] font-medium ${
                                    delayInfo.tone === 'cancelled' || delayInfo.tone === 'late'
                                      ? 'text-[#DC2626]'
                                      : delayInfo.tone === 'early'
                                        ? 'text-[#7C3AED]'
                                        : 'text-[#15803D]'
                                  }`}
                                >
                                  {delayInfo.label}
                                </span>
                              )
                            )}
                          </div>

                          {(arrClock || canOpenStatus || (!isPassed && displayMs > Date.now() + 60_000)) && (
                            <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-[#6E6E73]">
                              <div className="flex items-center gap-2.5 min-w-0 truncate">
                                {arrClock && (
                                  <span className="tabular-nums truncate">
                                    Arrivo {arrClock}
                                  </span>
                                )}
                                {canOpenStatus && (
                                  <span className="shrink-0 font-medium text-[#007AFF]">
                                    {trip.vehicleId && !isPassed ? 'Segui mezzo →' : 'Vedi stato →'}
                                  </span>
                                )}
                              </div>

                              {!isPassed && displayMs > Date.now() + 60_000 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAddReminder({
                                      id: `tt-${timetable.feedId}-${trip.tripId}`,
                                      line: timetable.line || target.line,
                                      destination: destLabel,
                                      stopName: selectedStopMeta?.stopName || originLabel || target.line,
                                      targetMs: displayMs,
                                      notifyBeforeMin: 3,
                                    });
                                  }}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11px] font-medium text-[#1D1D1F] hover:bg-neutral-200/80 transition cursor-pointer"
                                >
                                  <Bell className="h-3 w-3 text-amber-600" />
                                  Avvisa
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            );
          })()
        )}
      </div>
    </ResponsiveSheet>
  );
}
