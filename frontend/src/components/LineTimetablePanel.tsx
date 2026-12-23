import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronRight,
  MapPin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { TripSelectionFallback } from '../App';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  DepartureReminder,
  LineMapFocus,
  LineSearchResult,
  LineTimetableDirection,
  LineTimetableResponse,
  LineTimetableStop,
  LineTimetableTrip,
  MapStopPin,
  StopLineShape,
  StopSelection,
  TimetableTarget,
  UnifiedSearchResponse,
  VehicleType,
} from '../types';
import { MetroLineBadge, resolveMetroLineVisual } from '../utils/metroIcons';
import { OperatorBadge, resolveOperatorLogo, resolveRoadmapColor } from '../utils/operatorLogos';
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

export type { TimetableTarget, LineMapFocus };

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

type DirectoryTypeFilter = 'all' | 'metro' | 'tram' | 'train' | 'bus' | 'ship';
type SearchScopeTab = 'all' | 'lines' | 'stops';

const MODE_ORDER: Array<{ id: Exclude<DirectoryTypeFilter, 'all'>; label: string }> = [
  { id: 'metro', label: 'Metro' },
  { id: 'tram', label: 'Tram' },
  { id: 'train', label: 'Treni' },
  { id: 'bus', label: 'Bus' },
  { id: 'ship', label: 'Navi' },
];

const MODE_LABEL: Record<string, string> = {
  metro: 'Metro',
  tram: 'Tram',
  train: 'Treni',
  bus: 'Bus',
  ship: 'Navi',
};

function cleanTimetableStopName(rawName: string): string {
  const trimmed = rawName.trim();
  const m = trimmed.match(/^fermata\s+(?:\d+\s*[-–:]\s*)?(.+)$/i);
  if (m?.[1]) return m[1].trim();
  const bare = trimmed.match(/^\d{2,6}\s*[-–:]\s*(.+)$/);
  if (bare?.[1]) return bare[1].trim();
  return trimmed;
}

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

interface DestinationPill {
  label: string;
  count: number;
  upcomingCount: number;
  shape: Array<[number, number]>;
}

function LineBadgePill({
  vehicleType,
  operator,
  line,
  feedId,
  city,
  size = 'md',
}: {
  vehicleType: VehicleType;
  operator: string;
  line: string;
  feedId: string;
  city?: string;
  size?: 'sm' | 'md';
}) {
  const metroVis =
    vehicleType === 'metro'
      ? resolveMetroLineVisual({
          vehicleType: 'metro',
          operator,
          line,
          feedId,
          city,
        })
      : null;

  if (metroVis) {
    return (
      <span className="inline-flex min-w-[44px] shrink-0 items-center justify-center">
        <MetroLineBadge visual={metroVis} size={size === 'sm' ? 'xs' : 'sm'} />
      </span>
    );
  }

  const brandColor = resolveRoadmapColor({
    vehicleType,
    operator,
    line,
    feedId,
    city,
  });

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border border-black/[0.08] font-bold leading-none ${
        size === 'sm'
          ? 'min-w-[38px] px-2 py-1 text-[11.5px]'
          : 'min-w-[44px] px-2.5 py-1.5 text-[12.5px]'
      }`}
      style={{ backgroundColor: brandColor.hex, color: brandColor.fgHex }}
    >
      {vehicleType !== 'train' && size === 'md' && (
        <VehicleGlyph
          type={vehicleType}
          inverted={brandColor.fgHex === '#FFFFFF'}
          className="h-3 w-3 shrink-0"
        />
      )}
      <span className="truncate max-w-[68px]">{line}</span>
    </span>
  );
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
  const [searchTrains, setSearchTrains] = useState<
    Array<{
      trainNumber: string;
      category?: string;
      line: string;
      origin?: string;
      destination?: string;
      delaySec?: number;
      cancelled?: boolean;
      arrived?: boolean;
      anomalyType?: string;
      viaggiatrenoUrl?: string;
      feedId: string;
      tripId: string;
    }>
  >([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const [timetable, setTimetable] = useState<LineTimetableResponse | null>(null);
  const [ttLoading, setTtLoading] = useState(false);
  const [ttError, setTtError] = useState<string | null>(null);
  const [selectedDestFilter, setSelectedDestFilter] = useState<string>('ALL');
  const [showFullDay, setShowFullDay] = useState(false);
  const [selectedStopKey, setSelectedStopKey] = useState<string | null>(null);
  const [stopPickerOpen, setStopPickerOpen] = useState(false);
  const [stopFilterQuery, setStopFilterQuery] = useState('');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('half');

  // Tracks when user explicitly selected "Tutte" on a 3+ branch line
  const explicitAllRef = useRef(false);

  // Load lines operating around the current map center when browsing Directory
  useEffect(() => {
    if (target) return;
    const controller = new AbortController();
    setAreaLoading(true);

    const params = new URLSearchParams({
      minLat: String(viewportCenter.lat - 0.08),
      maxLat: String(viewportCenter.lat + 0.08),
      minLon: String(viewportCenter.lon - 0.1),
      maxLon: String(viewportCenter.lon + 0.1),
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

  // Search transit stops & lines only when user types in the single Orari input
  useEffect(() => {
    if (target) return;
    const q = dirSearch.trim();
    if (q.length < 2) {
      setSearchStops([]);
      setSearchLines([]);
      setSearchTrains([]);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    const looksLikeTrainNumber = /^(?:REG|RV|SFM\d*|FR|FA|FB|ICN?|EC|EN|TGV|IT|ITALO|TRENO)?\s*\d{1,6}$/i.test(
      q,
    );
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q,
          lat: viewportCenter.lat.toFixed(5),
          lon: viewportCenter.lon.toFixed(5),
        });
        const [res, trainRes] = await Promise.all([
          fetch(`${API_HTTP_BASE}/api/search?${params.toString()}`, {
            signal: controller.signal,
          }),
          looksLikeTrainNumber
            ? fetch(`${API_HTTP_BASE}/api/trains/search?q=${encodeURIComponent(q)}`, {
                signal: controller.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (trainRes && trainRes.ok) {
          const trainJson = (await trainRes.json()) as { trains?: typeof searchTrains };
          if (!controller.signal.aborted) {
            setSearchTrains(Array.isArray(trainJson.trains) ? trainJson.trains : []);
          }
        } else if (!controller.signal.aborted) {
          setSearchTrains([]);
        }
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

  // Reset explicitAllRef when switching line or stop
  useEffect(() => {
    explicitAllRef.current = false;
  }, [target?.feedId, target?.line, selectedStopKey]);

  // Load selected line's daily + live timetable (auto-refresh every 20s)
  useEffect(() => {
    if (!target) {
      setTimetable(null);
      return;
    }
    explicitAllRef.current = false;
    setSelectedDestFilter('ALL');
    setSelectedStopKey(null);
    setStopPickerOpen(false);
    setStopFilterQuery('');
    setShowFullDay(false);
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
            } else {
              setSelectedStopKey(null);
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

  // Isolate the selected line (and active direction) on the map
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

  // Only show mode tabs that actually have lines in the current area
  const availableModes = useMemo(() => {
    const present = new Set<string>();
    for (const l of areaLines) present.add(l.vehicleType);
    return MODE_ORDER.filter((m) => present.has(m.id));
  }, [areaLines]);

  useEffect(() => {
    if (
      dirTypeFilter !== 'all' &&
      availableModes.length > 0 &&
      !availableModes.some((m) => m.id === dirTypeFilter)
    ) {
      setDirTypeFilter('all');
    }
  }, [availableModes, dirTypeFilter]);

  const sortedAreaLines = useMemo(() => {
    const cLat = viewportCenter.lat;
    const cLon = viewportCenter.lon;
    const distSq = (item: LineSearchResult) => {
      if (!item.center) return Number.POSITIVE_INFINITY;
      const dLat = item.center.lat - cLat;
      const dLon = (item.center.lon - cLon) * 0.72;
      return dLat * dLat + dLon * dLon;
    };
    return [...areaLines].sort((a, b) => {
      const aLive = a.liveCount > 0 ? 1 : 0;
      const bLive = b.liveCount > 0 ? 1 : 0;
      const aDist = distSq(a);
      const bDist = distSq(b);
      const aNear = aDist <= 0.004 ? 1 : 0;
      const bNear = bDist <= 0.004 ? 1 : 0;
      if (aNear !== bNear) return bNear - aNear;
      if (aLive !== bLive) return bLive - aLive;
      if (Math.abs(aDist - bDist) > 0.0005 && Number.isFinite(aDist) && Number.isFinite(bDist)) {
        return aDist - bDist;
      }
      return b.liveCount - a.liveCount || a.line.localeCompare(b.line, 'it', { numeric: true, sensitivity: 'base' });
    });
  }, [areaLines, viewportCenter.lat, viewportCenter.lon]);

  const filteredDirectory = useMemo(() => {
    const q = dirSearch.trim().toLowerCase();
    return sortedAreaLines.filter((item) => {
      if (dirTypeFilter !== 'all' && item.vehicleType !== dirTypeFilter) return false;
      if (!q) return true;
      return (
        item.line.toLowerCase().includes(q) ||
        (item.longName?.toLowerCase().includes(q) ?? false) ||
        item.operator.toLowerCase().includes(q) ||
        item.city.toLowerCase().includes(q)
      );
    });
  }, [sortedAreaLines, dirTypeFilter, dirSearch]);

  const groupedDirectory = useMemo(() => {
    const byType = new Map<string, LineSearchResult[]>();
    for (const item of filteredDirectory) {
      const list = byType.get(item.vehicleType);
      if (list) list.push(item);
      else byType.set(item.vehicleType, [item]);
    }
    const groups: Array<{ id: string; label: string; lines: LineSearchResult[] }> = [];
    for (const m of MODE_ORDER) {
      const lines = byType.get(m.id);
      if (lines && lines.length > 0) {
        groups.push({ id: m.id, label: m.label, lines });
        byType.delete(m.id);
      }
    }
    for (const [k, lines] of byType.entries()) {
      if (lines.length > 0) {
        groups.push({ id: k, label: MODE_LABEL[k] ?? k, lines });
      }
    }
    return groups;
  }, [filteredDirectory]);

  // Deduplicated bidirectional stops across outbound & inbound directions
  const availableStops = useMemo(() => {
    if (!timetable) return [];
    return groupTimetableStops(timetable.directions);
  }, [timetable]);

  const filteredAvailableStops = useMemo(() => {
    const q = stopFilterQuery.trim().toLowerCase();
    if (!q) return availableStops;
    return availableStops.filter((s) =>
      cleanTimetableStopName(s.displayName).toLowerCase().includes(q) ||
      s.displayName.toLowerCase().includes(q),
    );
  }, [availableStops, stopFilterQuery]);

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

  // Match trips for the chosen stop (or terminus) across directions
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

  // Build distinct directions sorted by active upcoming departures first, then trip count
  const destinationPills = useMemo<DestinationPill[]>(() => {
    const counts = new Map<string, DestinationPill>();
    for (const r of stopMatchedTrips) {
      const k = normStopKey(r.destLabel);
      if (!k) continue;
      const existing = counts.get(k);
      if (existing) {
        existing.count++;
        if (!r.isPassed) existing.upcomingCount++;
      } else {
        counts.set(k, {
          label: r.destLabel,
          count: 1,
          upcomingCount: r.isPassed ? 0 : 1,
          shape: r.dir.shape,
        });
      }
    }
    return Array.from(counts.values())
      .sort((a, b) => {
        const aHas = a.upcomingCount > 0 ? 1 : 0;
        const bHas = b.upcomingCount > 0 ? 1 : 0;
        if (aHas !== bHas) return bHas - aHas;
        return b.count - a.count;
      })
      .slice(0, 12);
  }, [stopMatchedTrips]);

  // Default to a single clear direction so opposing directions are never mixed together
  useEffect(() => {
    if (destinationPills.length === 0) return;
    if (selectedDestFilter === 'ALL') {
      if (!explicitAllRef.current) {
        setSelectedDestFilter(destinationPills[0].label);
      }
      return;
    }
    const stillValid = destinationPills.some(
      (dp) => normStopKey(dp.label) === normStopKey(selectedDestFilter),
    );
    if (!stillValid) {
      explicitAllRef.current = false;
      setSelectedDestFilter(destinationPills[0].label);
    }
  }, [destinationPills, selectedDestFilter]);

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

  // Compute search results for directory search mode
  const isSearching = !target && dirSearch.trim().length >= 2;
  const searchResults = useMemo(() => {
    if (!isSearching) return null;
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
    return { mergedLines, filteredStops };
  }, [isSearching, dirSearch, searchStops, searchLines, filteredDirectory, dirTypeFilter]);

  const renderDirectoryLineRow = (item: LineSearchResult) => {
    const cityOp =
      item.operator && item.city && item.operator.toLowerCase() !== item.city.toLowerCase()
        ? `${item.operator} · ${item.city}`
        : item.operator || item.city;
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
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-black/[0.03] active:bg-black/[0.05] cursor-pointer"
      >
        <div className="flex min-w-0 items-center gap-3">
          <LineBadgePill
            vehicleType={item.vehicleType}
            operator={item.operator}
            line={item.line}
            feedId={item.feedId}
            city={item.city}
          />
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-medium text-[#1D1D1F]">
              {item.longName || `Linea ${item.line}`}
            </div>
            {cityOp && (
              <div className="mt-0.5 truncate text-[12px] text-[#6E6E73]">
                {cityOp}
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {item.liveCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium tabular-nums text-[#15803D]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#15803D]" />
              {item.liveCount} live
            </span>
          )}
          <ChevronRight className="h-4 w-4 text-[#C7C7CC]" />
        </div>
      </button>
    );
  };

  const hasBothPassedAndUpcoming =
    showFullDay &&
    visibleTrips.some((r) => r.isPassed) &&
    visibleTrips.some((r) => !r.isPassed);
  const firstUpcomingIdx = hasBothPassedAndUpcoming
    ? visibleTrips.findIndex((r) => !r.isPassed)
    : -1;

  const nowMs = Date.now();

  return (
    <ResponsiveSheet
      onClose={onClose}
      initialSnap="half"
      snap={sheetSnap}
      onSnapChange={setSheetSnap}
      ariaLabel="Orari completi linee"
    >
      {/* Header */}
      <div
        data-sheet-header
        className="shrink-0 border-b border-black/[0.06] px-3.5 pt-2.5 pb-2.5 sm:px-5 sm:pt-4 sm:pb-3.5 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        {!target ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[18px] font-semibold tracking-tight text-[#1D1D1F]">
                Orari
              </h2>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                  title="Aggiorna orari"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${areaLoading || searchLoading ? 'animate-spin' : ''}`}
                  />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Chiudi orari"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-2.5 space-y-2">
              <div className="flex items-center gap-2 rounded-2xl border border-black/[0.07] bg-white/80 backdrop-blur-md px-3 py-2 shadow-2xs focus-within:border-[#007AFF]/40 focus-within:bg-white focus-within:ring-2 focus-within:ring-[#007AFF]/15 transition">
                <Search className="h-4 w-4 shrink-0 text-[#8E8E93]" />
                <input
                  type="text"
                  value={dirSearch}
                  onFocus={() => setSheetSnap('full')}
                  onChange={(e) => {
                    setDirSearch(e.target.value);
                    if (!e.target.value.trim()) setDirSearchScope('all');
                  }}
                  placeholder="Cerca linea, n. treno o stazione…"
                  className="w-full bg-transparent text-[14.5px] md:text-[13.5px] text-[#1D1D1F] placeholder-[#8E8E93] outline-none"
                />
                {dirSearch && (
                  <button
                    type="button"
                    onClick={() => {
                      setDirSearch('');
                      setDirSearchScope('all');
                    }}
                    aria-label="Cancella ricerca"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#6E6E73] hover:bg-black/[0.12] hover:text-[#1D1D1F] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {isSearching ? (
                searchResults &&
                searchResults.mergedLines.length > 0 &&
                searchResults.filteredStops.length > 0 && (
                  <div className="liquid-glass-well grid grid-cols-3 gap-0.5 rounded-xl p-1 text-[12px]">
                    {(
                      [
                        { id: 'all', label: 'Tutto' },
                        { id: 'lines', label: 'Linee' },
                        { id: 'stops', label: 'Fermate' },
                      ] as Array<{ id: SearchScopeTab; label: string }>
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDirSearchScope(tab.id)}
                        className={`rounded-[9px] px-2 py-1 font-medium transition cursor-pointer ${
                          dirSearchScope === tab.id
                            ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                            : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                )
              ) : (
                availableModes.length > 1 && (
                  <div className="liquid-glass-well flex items-center gap-0.5 overflow-x-auto no-scrollbar rounded-xl p-1 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setDirTypeFilter('all')}
                      className={`shrink-0 flex-1 rounded-[9px] px-2.5 py-1 font-medium transition cursor-pointer ${
                        dirTypeFilter === 'all'
                          ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                          : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      Tutte
                    </button>
                    {availableModes.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setDirTypeFilter(m.id)}
                        className={`shrink-0 flex-1 rounded-[9px] px-2.5 py-1 font-medium transition cursor-pointer ${
                          dirTypeFilter === m.id
                            ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                            : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => onSelectTarget(null)}
                  title="Tutte le linee della zona"
                  aria-label="Torna alle linee"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                {timetable && (
                  <LineBadgePill
                    vehicleType={timetable.vehicleType}
                    operator={timetable.operator}
                    line={timetable.line}
                    feedId={timetable.feedId}
                    city={timetable.city}
                  />
                )}
                <div className="min-w-0">
                  <h2 className="truncate text-[16.5px] font-semibold tracking-tight text-[#1D1D1F]">
                    {timetable?.longName || `Linea ${target.line}`}
                  </h2>
                  {timetable && (
                    <p className="mt-0.5 flex items-center gap-1.5 truncate text-[12px] text-[#6E6E73]">
                      <span className="truncate">{timetable.operator}</span>
                      {timetable.liveVehiclesCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[#15803D]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#15803D]" />
                            {timetable.liveVehiclesCount} attivi
                          </span>
                        </>
                      )}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                  title="Aggiorna orari live"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
                >
                  <RefreshCw className={`h-4 w-4 ${ttLoading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Chiudi orari"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {timetable && (
              <div className="mt-3 space-y-2.5">
                {/* Single-Direction Switcher (never mixes opposing directions by default) */}
                {destinationPills.length === 2 ? (
                  <div className="liquid-glass-well grid grid-cols-2 gap-1 rounded-2xl p-1">
                    {destinationPills.map((dp) => {
                      const isActive =
                        normStopKey(selectedDestFilter) === normStopKey(dp.label);
                      return (
                        <button
                          key={dp.label}
                          type="button"
                          title={`Verso ${dp.label}`}
                          onClick={() => {
                            explicitAllRef.current = false;
                            setSelectedDestFilter(dp.label);
                            if (dp.shape.length >= 2) {
                              onHighlightShape?.(dp.shape, false);
                            }
                          }}
                          className={`min-w-0 truncate rounded-xl px-2.5 py-1.5 text-[12.5px] transition cursor-pointer ${
                            isActive
                              ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                              : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                          }`}
                        >
                          → {dp.label}
                        </button>
                      );
                    })}
                  </div>
                ) : destinationPills.length > 2 ? (
                  <div className="liquid-glass-well flex items-center gap-1 overflow-x-auto no-scrollbar rounded-2xl p-1">
                    {destinationPills.map((dp) => {
                      const isActive =
                        normStopKey(selectedDestFilter) === normStopKey(dp.label);
                      return (
                        <button
                          key={dp.label}
                          type="button"
                          title={`Verso ${dp.label}`}
                          onClick={() => {
                            explicitAllRef.current = false;
                            setSelectedDestFilter(dp.label);
                            if (dp.shape.length >= 2) {
                              onHighlightShape?.(dp.shape, false);
                            }
                          }}
                          className={`shrink-0 max-w-[180px] truncate rounded-xl px-2.5 py-1.5 text-[12px] transition cursor-pointer ${
                            isActive
                              ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                              : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                          }`}
                        >
                          → {dp.label}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        explicitAllRef.current = true;
                        setSelectedDestFilter('ALL');
                      }}
                      className={`shrink-0 rounded-xl px-2.5 py-1.5 text-[12px] transition cursor-pointer ${
                        selectedDestFilter === 'ALL'
                          ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                          : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      Tutte
                    </button>
                  </div>
                ) : destinationPills.length === 1 ? (
                  <div className="truncate px-1 text-[12.5px] font-medium text-[#6E6E73]">
                    Direzione <span className="text-[#1D1D1F]">→ {destinationPills[0].label}</span>
                  </div>
                ) : null}

                {/* Compact Controls Row: Stop Picker Trigger + Prossime | Oggi */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setStopPickerOpen((v) => !v)}
                      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition cursor-pointer ${
                        stopPickerOpen || selectedStopMeta
                          ? 'border-[#007AFF]/25 bg-[#007AFF]/[0.08] text-[#0055B3]'
                          : 'border-black/[0.08] bg-white/75 text-[#1D1D1F] hover:bg-white'
                      }`}
                    >
                      <MapPin className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        Da: {selectedStopMeta ? cleanTimetableStopName(selectedStopMeta.stopName) : 'Capolinea'}
                      </span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                          stopPickerOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    {selectedStopMeta && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedStopKey(null);
                          setStopPickerOpen(false);
                        }}
                        title="Mostra partenze dal capolinea"
                        aria-label="Rimuovi filtro fermata"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#6E6E73] hover:bg-black/[0.12] hover:text-[#1D1D1F] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="liquid-glass-well inline-flex shrink-0 items-center gap-0.5 rounded-xl p-0.5 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setShowFullDay(false)}
                      className={`rounded-[9px] px-2.5 py-1 transition cursor-pointer ${
                        !showFullDay
                          ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                          : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      Prossime
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowFullDay(true)}
                      className={`rounded-[9px] px-2.5 py-1 transition cursor-pointer ${
                        showFullDay
                          ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                          : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      Oggi
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 sm:px-5 sm:py-3.5 space-y-3.5">
        {!target ? (
          isSearching && searchResults ? (
            (() => {
              const { mergedLines, filteredStops } = searchResults;

              if (
                searchLoading &&
                searchTrains.length === 0 &&
                filteredStops.length === 0 &&
                mergedLines.length === 0
              ) {
                return (
                  <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
                    Ricerca in corso…
                  </div>
                );
              }

              if (
                searchTrains.length === 0 &&
                filteredStops.length === 0 &&
                mergedLines.length === 0
              ) {
                return (
                  <div className="rounded-2xl border border-black/[0.06] bg-white/70 backdrop-blur-md p-5 text-center text-[13px] text-[#6E6E73]">
                    Nessun risultato per “{dirSearch.trim()}”.
                  </div>
                );
              }

              const showTrainsSection = searchTrains.length > 0 && dirSearchScope !== 'stops';
              const showLinesSection =
                mergedLines.length > 0 && (dirSearchScope === 'all' || dirSearchScope === 'lines');
              const showStopsSection =
                filteredStops.length > 0 && (dirSearchScope === 'all' || dirSearchScope === 'stops');
              const visibleLines = dirSearchScope === 'all' ? mergedLines.slice(0, 6) : mergedLines;
              const visibleStops =
                dirSearchScope === 'all' ? filteredStops.slice(0, 6) : filteredStops;

              return (
                <div className="space-y-4">
                  {showTrainsSection && (
                    <section>
                      <div className="mb-1.5 flex items-center justify-between px-1">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
                          Treni
                        </h3>
                      </div>
                      <div className="divide-y divide-black/[0.05] overflow-hidden rounded-2xl border border-black/[0.06] bg-white/80 backdrop-blur-md shadow-2xs">
                        {searchTrains.map((tr) => {
                          const delayInfo = formatDelayBadge(
                            tr.delaySec,
                          );
                          const opLogo = resolveOperatorLogo({
                            vehicleType: 'train',
                            line: tr.line,
                            feedId: tr.feedId,
                          });
                          return (
                            <button
                              key={`${tr.feedId}-${tr.trainNumber}`}
                              type="button"
                              onClick={() =>
                                onSelectVehicle(null, {
                                  feedId: tr.feedId,
                                  tripId: tr.tripId,
                                  line: tr.line,
                                  destination: tr.destination,
                                  delaySec: tr.delaySec,
                                  isCancelled: tr.cancelled,
                                })
                              }
                              className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-white cursor-pointer"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                {opLogo?.iconUrl && <OperatorBadge info={opLogo} size="sm" />}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`inline-flex shrink-0 items-center justify-center rounded-md px-2 py-0.5 text-[11.5px] font-bold text-white leading-none ${
                                        tr.cancelled ? 'bg-[#DC2626]' : 'bg-[#00695C]'
                                      }`}
                                    >
                                      {tr.line}
                                    </span>
                                    <span
                                      className={`truncate text-[11.5px] font-semibold ${
                                        tr.cancelled ? 'text-[#B91C1C]' : 'text-[#6E6E73]'
                                      }`}
                                    >
                                      {tr.cancelled
                                        ? tr.anomalyType || 'Soppresso'
                                        : tr.arrived
                                          ? 'Arrivato'
                                          : delayInfo?.label || 'In orario'}
                                    </span>
                                  </div>
                                  <div className="mt-1 truncate text-[13px] font-medium text-[#1D1D1F]">
                                    {[tr.origin, tr.destination].filter(Boolean).join(' → ') ||
                                      'Treno Trenitalia'}
                                  </div>
                                </div>
                              </div>
                              <ChevronRight className="h-4 w-4 shrink-0 text-[#8E8E93]" />
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  )}
                  {showLinesSection && (
                    <section>
                      <div className="mb-1.5 flex items-center justify-between px-1">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
                          Linee
                        </h3>
                        {dirSearchScope === 'all' && mergedLines.length > visibleLines.length && (
                          <button
                            type="button"
                            onClick={() => setDirSearchScope('lines')}
                            className="text-[11.5px] font-semibold text-[#007AFF] hover:underline cursor-pointer"
                          >
                            Mostra tutte
                          </button>
                        )}
                      </div>
                      <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md divide-y divide-black/[0.05]">
                        {visibleLines.map(renderDirectoryLineRow)}
                      </div>
                    </section>
                  )}

                  {showStopsSection && (
                    <section>
                      <div className="mb-1.5 flex items-center justify-between px-1">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
                          Fermate e stazioni
                        </h3>
                        {dirSearchScope === 'all' && filteredStops.length > visibleStops.length && (
                          <button
                            type="button"
                            onClick={() => setDirSearchScope('stops')}
                            className="text-[11.5px] font-semibold text-[#007AFF] hover:underline cursor-pointer"
                          >
                            Mostra tutte
                          </button>
                        )}
                      </div>
                      <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md divide-y divide-black/[0.05]">
                        {visibleStops.map((s) => (
                          <button
                            key={`${s.feedId}:${s.stopId}`}
                            type="button"
                            onClick={() => onSelectStop?.(s)}
                            className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-black/[0.03] active:bg-black/[0.05] cursor-pointer"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-black/[0.05] text-[#3A3A3C]">
                                <MapPin className="h-4 w-4" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[13.5px] font-medium text-[#1D1D1F]">
                                  {cleanTimetableStopName(s.stopName)}
                                </div>
                                {s.desc && (
                                  <div className="mt-0.5 truncate text-[12px] text-[#6E6E73]">
                                    {s.desc}
                                  </div>
                                )}
                              </div>
                            </div>
                            <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC]" />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              );
            })()
          ) : areaLoading ? (
            <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
              Caricamento linee della zona…
            </div>
          ) : filteredDirectory.length === 0 ? (
            <div className="rounded-2xl border border-black/[0.06] bg-white/70 backdrop-blur-md p-5 text-center text-[13px] text-[#6E6E73]">
              Nessuna linea trovata nella vista attuale. Sposta o zooma la mappa e aggiorna.
            </div>
          ) : dirTypeFilter === 'all' ? (
            <div className="space-y-4">
              {groupedDirectory.map((group) => (
                <section key={group.id}>
                  <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
                    {group.label}
                  </h3>
                  <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md divide-y divide-black/[0.05]">
                    {group.lines.map(renderDirectoryLineRow)}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md divide-y divide-black/[0.05]">
              {filteredDirectory.map(renderDirectoryLineRow)}
            </div>
          )
        ) : ttLoading && !timetable ? (
          <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
            Caricamento orari della linea…
          </div>
        ) : ttError && !timetable ? (
          <div className="rounded-2xl border border-black/[0.06] bg-white/70 backdrop-blur-md p-5 text-center text-[13px] text-[#6E6E73]">
            {ttError}
          </div>
        ) : !timetable ? null : (
          <>
            {/* Inline Stop Picker Drawer */}
            {stopPickerOpen && (
              <div className="overflow-hidden rounded-2xl border border-black/[0.07] bg-white/88 backdrop-blur-md shadow-sm">
                {availableStops.length > 8 && (
                  <div className="border-b border-black/[0.06] px-3 py-2">
                    <div className="flex items-center gap-2 rounded-xl bg-black/[0.04] px-2.5 py-1.5">
                      <Search className="h-3.5 w-3.5 shrink-0 text-[#8E8E93]" />
                      <input
                        type="text"
                        value={stopFilterQuery}
                        onChange={(e) => setStopFilterQuery(e.target.value)}
                        placeholder="Filtra fermata…"
                        className="w-full bg-transparent text-[13px] text-[#1D1D1F] placeholder-[#8E8E93] outline-none"
                      />
                      {stopFilterQuery && (
                        <button
                          type="button"
                          onClick={() => setStopFilterQuery('')}
                          className="text-[#8E8E93] hover:text-[#1D1D1F] cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="max-h-56 overflow-y-auto divide-y divide-black/[0.04]">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedStopKey(null);
                      setStopPickerOpen(false);
                      setStopFilterQuery('');
                    }}
                    className={`flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[13px] transition cursor-pointer ${
                      !selectedStopKey
                        ? 'bg-[#007AFF]/[0.08] font-semibold text-[#0055B3]'
                        : 'text-[#1D1D1F] hover:bg-black/[0.03]'
                    }`}
                  >
                    <span>Tutte le fermate (da capolinea)</span>
                  </button>
                  {filteredAvailableStops.map((stop) => {
                    const isSelected = selectedStopKey === stop.key;
                    return (
                      <button
                        key={stop.key}
                        type="button"
                        onClick={() => {
                          setSelectedStopKey(stop.key);
                          setStopPickerOpen(false);
                          setStopFilterQuery('');
                        }}
                        className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[13px] transition cursor-pointer ${
                          isSelected
                            ? 'bg-[#007AFF]/[0.08] font-semibold text-[#0055B3]'
                            : 'text-[#1D1D1F] hover:bg-black/[0.03]'
                        }`}
                      >
                        <span className="truncate">
                          {cleanTimetableStopName(stop.displayName)}
                        </span>
                        {stop.meta.offsetMin > 0 && (
                          <span className="shrink-0 text-[11.5px] tabular-nums text-[#8E8E93]">
                            +{stop.meta.offsetMin} min
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {selectedStopMeta && onSelectStop && (
                  <div className="border-t border-black/[0.06] bg-black/[0.02] px-3.5 py-2">
                    <button
                      type="button"
                      onClick={() => {
                        setStopPickerOpen(false);
                        onSelectStop({
                          feedId: timetable.feedId,
                          stopId: selectedStopMeta.stopId,
                          stopName: selectedStopMeta.stopName,
                          lat: selectedStopMeta.lat,
                          lon: selectedStopMeta.lon,
                        });
                      }}
                      className="text-[12.5px] font-semibold text-[#007AFF] hover:underline cursor-pointer"
                    >
                      Vedi tutti i mezzi a {cleanTimetableStopName(selectedStopMeta.stopName)} →
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Ultra-Clean Departure List (zero repeated line badge per row) */}
            {visibleTrips.length === 0 ? (
              <div className="rounded-2xl border border-black/[0.06] bg-white/70 backdrop-blur-md p-5 text-center text-[13px] text-[#6E6E73]">
                Nessuna corsa trovata per questa direzione.
              </div>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md divide-y divide-black/[0.05]">
                {visibleTrips.map((row, idx) => {
                  const { trip, displayMs, schedMs, isPassed, destLabel, arrClock } = row;
                  const schedClock = formatClockTime(schedMs);
                  const liveClock = formatClockTime(displayMs);
                  const delayInfo = formatDelayBadge(trip.delaySec, trip.isCancelled);
                  const diffMs = displayMs - nowMs;
                  const countdown =
                    !isPassed && diffMs <= 90 * 60_000 ? formatCompactMinutes(displayMs) : null;
                  const showShift = Boolean(
                    schedClock &&
                      liveClock &&
                      schedClock !== liveClock &&
                      delayInfo &&
                      delayInfo.tone !== 'ontime',
                  );
                  const canOpenStatus = Boolean(trip.vehicleId || trip.tripId);
                  const showDestSub =
                    selectedDestFilter === 'ALL' ||
                    normStopKey(destLabel) !== normStopKey(selectedDestFilter);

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
                    <div key={`${row.branchIdx}-${trip.tripId}`}>
                      {idx === firstUpcomingIdx && (
                        <div className="bg-black/[0.025] px-3.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[#6E6E73]">
                          Prossime corse
                        </div>
                      )}
                      <div
                        role={canOpenStatus ? 'button' : undefined}
                        tabIndex={canOpenStatus ? 0 : undefined}
                        onClick={() => canOpenStatus && handleOpenTrip()}
                        onKeyDown={(e) => {
                          if (canOpenStatus && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            handleOpenTrip();
                          }
                        }}
                        className={`flex items-center gap-3 px-3.5 py-2.5 transition ${
                          canOpenStatus ? 'hover:bg-black/[0.03] active:bg-black/[0.05] cursor-pointer' : ''
                        } ${isPassed ? 'opacity-50 hover:opacity-80' : ''}`}
                      >
                        {/* Departure Clock */}
                        <div className="w-[58px] shrink-0">
                          <div
                            className={`text-[16px] font-semibold leading-tight tabular-nums ${
                              showShift
                                ? delayInfo?.tone === 'early'
                                  ? 'text-[#7C3AED]'
                                  : 'text-[#DC2626]'
                                : 'text-[#1D1D1F]'
                            }`}
                          >
                            {showShift ? liveClock : schedClock ?? liveClock ?? '--:--'}
                          </div>
                          {showShift && schedClock && (
                            <div className="text-[11px] leading-tight tabular-nums text-[#8E8E93] line-through">
                              {schedClock}
                            </div>
                          )}
                        </div>

                        {/* Status & Optional Destination/Arrival */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {trip.isLive && !isPassed && (
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#15803D]"
                                title="In tempo reale"
                              />
                            )}
                            {isPassed ? (
                              <span className="truncate text-[12.5px] font-medium text-[#6E6E73]">
                                {delayInfo?.tone === 'cancelled' ? 'Annullato' : 'Passato'}
                              </span>
                            ) : delayInfo ? (
                              <span
                                className={`truncate text-[12.5px] font-medium ${
                                  delayInfo.tone === 'cancelled' || delayInfo.tone === 'late'
                                    ? 'text-[#DC2626]'
                                    : delayInfo.tone === 'early'
                                      ? 'text-[#7C3AED]'
                                      : 'text-[#15803D]'
                                }`}
                              >
                                {delayInfo.label}
                              </span>
                            ) : (
                              <span className="truncate text-[12.5px] font-medium text-[#6E6E73]">
                                Programmato
                              </span>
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

                          {(showDestSub || arrClock) && (
                            <div className="mt-0.5 truncate text-[12px] text-[#6E6E73]">
                              {showDestSub ? (
                                <span>→ {destLabel}</span>
                              ) : (
                                <span className="tabular-nums">Arrivo {arrClock}</span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Countdown, Reminder & Chevron */}
                        <div className="flex shrink-0 items-center gap-1.5">
                          {countdown && (
                            <span className="min-w-[44px] text-right text-[14px] font-semibold tabular-nums text-[#1D1D1F]">
                              {countdown}
                            </span>
                          )}
                          {!isPassed && displayMs > nowMs + 60_000 && (
                            <button
                              type="button"
                              aria-label="Imposta promemoria"
                              title="Avvisami 3 min prima"
                              onClick={(e) => {
                                e.stopPropagation();
                                onAddReminder({
                                  id: `tt-${timetable.feedId}-${trip.tripId}`,
                                  line: timetable.line || target.line,
                                  destination: destLabel,
                                  stopName:
                                    selectedStopMeta?.stopName ||
                                    row.originLabel ||
                                    target.line,
                                  targetMs: displayMs,
                                  notifyBeforeMin: 3,
                                });
                              }}
                              className="flex h-7 w-7 items-center justify-center rounded-full text-[#6E6E73] hover:bg-black/[0.06] hover:text-[#1D1D1F] transition cursor-pointer"
                            >
                              <Bell className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canOpenStatus && (
                            <ChevronRight className="h-4 w-4 text-[#C7C7CC]" />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </ResponsiveSheet>
  );
}
