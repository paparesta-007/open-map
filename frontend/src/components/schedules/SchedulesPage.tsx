import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BusFront,
  LocateFixed,
  MapPin,
  Menu,
  RefreshCw,
  Search,
  Ship,
  TrainFront,
  TrainFrontTunnel,
  TramFront,
  X,
} from 'lucide-react';
import { API_HTTP_BASE, fetchLineShape, fetchLineShapes, lookupNearbyStop, useStopArrivals } from '../../hooks/useStopArrivals';
import { cleanVehicleBadgeText } from '../../utils/mapMarkerTheme';
import { resolveTripLegVisual } from '../../../../shared/utils/operatorLogos';
import { scoreUnifiedSearchCandidate } from '../../../../shared/utils/searchRanking';
import { buildMapUrl } from '../../utils/urlRouting';
import type { LineSearchResult, MapStopPin, StopLineShape, StopSelection, UnifiedSearchResponse, VehicleType } from '../../types';
import type { LiveApproachingVehicle } from './SchedulesMap';
import './schedules.css';

const SchedulesMap = lazy(() => import('./SchedulesMap'));

interface SchedulesPageProps {
  onNavigate: (to: string, opts?: { replace?: boolean }) => void;
}

interface CityPreset {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

const CITIES: CityPreset[] = [
  { id: 'torino', name: 'Torino', lat: 45.0703, lon: 7.6869 },
  { id: 'milano', name: 'Milano', lat: 45.4642, lon: 9.19 },
  { id: 'roma', name: 'Roma', lat: 41.9028, lon: 12.4964 },
  { id: 'napoli', name: 'Napoli', lat: 40.8518, lon: 14.2681 },
  { id: 'bologna', name: 'Bologna', lat: 44.4949, lon: 11.3426 },
  { id: 'firenze', name: 'Firenze', lat: 43.7696, lon: 11.2558 },
  { id: 'venezia', name: 'Venezia', lat: 45.4408, lon: 12.3155 },
];

function MoviaLogo({ onNavigate }: { onNavigate: (to: string) => void }) {
  return (
    <a
      href="/"
      onClick={(e) => {
        e.preventDefault();
        onNavigate('/');
      }}
      className="inline-flex items-center gap-2 text-[26px] sm:text-[30px] font-extrabold tracking-[-0.065em] text-[#111111] hover:text-[#1959ee] transition-colors shrink-0"
      style={{ fontFamily: "'Manrope Variable', sans-serif" }}
    >
      <svg width="36" height="30" viewBox="0 0 42 36" fill="none" aria-hidden="true">
        <path
          d="M4 29L15 8Q18 3 20 9L23 17M16 29L28 7Q31 2 33 9L39 29"
          stroke="#1959ee"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
      </svg>
      <span>Movia</span>
    </a>
  );
}

function getStopIcon(vehicleType?: string) {
  switch (vehicleType) {
    case 'metro':
      return TrainFrontTunnel;
    case 'tram':
      return TramFront;
    case 'train':
      return TrainFront;
    case 'ship':
      return Ship;
    default:
      return BusFront;
  }
}

const STOP_MODE_COLOR: Record<string, string> = {
  train: '#008065',
  metro: '#e30613',
  tram: '#d97706',
  bus: '#1959ee',
  ship: '#0284c7',
};

function getStopModes(st: { vehicleType?: VehicleType; vehicleTypes?: VehicleType[] }): VehicleType[] {
  const raw: VehicleType[] =
    Array.isArray(st.vehicleTypes) && st.vehicleTypes.length > 0
      ? st.vehicleTypes
      : st.vehicleType
        ? [st.vehicleType]
        : ['bus'];
  const unique: VehicleType[] = [];
  for (const t of raw) {
    if (t in STOP_MODE_COLOR && !unique.includes(t)) unique.push(t);
  }
  return unique.length > 0 ? unique : ['bus'];
}

function StopIconBox({ st }: { st: { vehicleType?: VehicleType; vehicleTypes?: VehicleType[] } }) {
  const modes = getStopModes(st).slice(0, 2);
  if (modes.length >= 2) {
    const IconA = getStopIcon(modes[0]);
    const IconB = getStopIcon(modes[1]);
    return (
      <span className="sched-op-box gap-0.5 px-1" style={{ width: 42 }}>
        <IconA size={14} style={{ color: STOP_MODE_COLOR[modes[0]] }} aria-hidden="true" />
        <IconB size={14} style={{ color: STOP_MODE_COLOR[modes[1]] }} aria-hidden="true" />
      </span>
    );
  }
  const mode = modes[0];
  if (mode === 'metro') {
    return (
      <span className="sched-op-box p-0 overflow-hidden" style={{ borderColor: '#e30613' }}>
        <img src="/icons/operators/metro_it.png" alt="Metro" style={{ padding: 0, objectFit: 'cover' }} />
      </span>
    );
  }
  if (mode === 'train') {
    return (
      <span className="sched-op-box p-1 overflow-hidden">
        <img src="/icons/operators/trenitalia.png" alt="Treno FS" style={{ padding: 1, objectFit: 'contain' }} />
      </span>
    );
  }
  const Icon = getStopIcon(mode);
  return (
    <span className="sched-op-box">
      <Icon size={17} style={{ color: STOP_MODE_COLOR[mode] || '#1959ee' }} aria-hidden="true" />
    </span>
  );
}

function formatClock(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '--:--';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatEta(realMs?: number, schedMs?: number): { main: string; clock: string } {
  const targetMs = realMs || schedMs;
  if (!targetMs || !Number.isFinite(targetMs)) return { main: '--', clock: '--:--' };
  const diffMin = Math.round((targetMs - Date.now()) / 60_000);
  const clock = formatClock(targetMs);
  if (diffMin <= 0) return { main: 'In arrivo', clock };
  if (diffMin <= 59) return { main: `${diffMin} min`, clock };
  return { main: clock, clock };
}

export default function SchedulesPage({ onNavigate }: SchedulesPageProps) {
  const [city, setCity] = useState<CityPreset>(CITIES[0]);
  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [results, setResults] = useState<MapStopPin[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);

  const [selectedStop, setSelectedStop] = useState<StopSelection | null>(null);
  const [redirectingStation, setRedirectingStation] = useState<string | null>(null);
  const [selectedStopModes, setSelectedStopModes] = useState<VehicleType[]>([]);
  const [cityStops, setCityStops] = useState<MapStopPin[]>([]);
  const [cityStopsAll, setCityStopsAll] = useState<MapStopPin[]>([]);
  const [cityStopsLoading, setCityStopsLoading] = useState(false);
  const [platformFilter, setPlatformFilter] = useState<string>('ALL'); // 'ALL' or stopId
  const [lineFilter, setLineFilter] = useState<string>('ALL');
  const [movementFilter, setMovementFilter] = useState<'ALL' | 'departure' | 'arrival'>('departure');
  const [cityLineFilter, setCityLineFilter] = useState<string | null>(null);
  const [cityLineFeedId, setCityLineFeedId] = useState<string | null>(null);
  const [cityLineShapes, setCityLineShapes] = useState<StopLineShape[]>([]);
  const [remoteRouteMatches, setRemoteRouteMatches] = useState<LineSearchResult[]>([]);
  const [placeMatches, setPlaceMatches] = useState<Array<{ id: string; name: string; subtitle?: string; kind: string; lat: number; lon: number }>>([]);
  const [fallbackSelectedLineShape, setFallbackSelectedLineShape] = useState<StopLineShape | null>(null);
  const [viewportBbox, setViewportBbox] = useState<{
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
  } | null>(null);
  const [highlightedVehicleId, setHighlightedVehicleId] = useState<string | null>(null);
  const [focusVehicleTs, setFocusVehicleTs] = useState<number>(0);
  const [cityVehicles, setCityVehicles] = useState<LiveApproachingVehicle[]>([]);
  const [stopLiveVehicles, setStopLiveVehicles] = useState<LiveApproachingVehicle[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [geoBusy, setGeoBusy] = useState(false);

  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const cityVehiclesRef = useRef<LiveApproachingVehicle[]>([]);
  cityVehiclesRef.current = cityVehicles;
  const lineShapeFetchedForRef = useRef<string | null>(null);

  const { data: arrivalsData, loading: arrivalsLoading } = useStopArrivals(selectedStop, true);

  // Support deep links from landing page (e.g. /orari?city=Torino&stopId=3001&feedId=torino-gtt or ?city=Torino&line=9)
  const initialQueryAppliedRef = useRef(false);
  useEffect(() => {
    if (initialQueryAppliedRef.current) return;
    initialQueryAppliedRef.current = true;
    const sp = new URLSearchParams(window.location.search);
    const cityParam = sp.get('city')?.trim().toLowerCase();
    const stopIdParam = sp.get('stopId')?.trim();
    const feedIdParam = sp.get('feedId')?.trim();
    const lineParam = sp.get('line')?.trim();

    if (cityParam) {
      const matched = CITIES.find((c) => c.name.toLowerCase() === cityParam || c.id.toLowerCase() === cityParam);
      if (matched) setCity(matched);
    }
    if (stopIdParam) {
      setSelectedStop({
        stopId: stopIdParam,
        stopName: `Fermata ${stopIdParam}`,
        feedId: feedIdParam || undefined,
      });
      setPlatformFilter(stopIdParam);
      setLineFilter('ALL');
      setMovementFilter('departure');
    } else if (lineParam) {
      setCityLineFilter(lineParam);
      setCityLineFeedId(feedIdParam || null);
      setQuery(`Linea ${lineParam}`);
    }
  }, []);

  // Update stop label/coords once arrivals payload returns metadata for a deep-linked stopId
  useEffect(() => {
    if (!arrivalsData?.stopName || !selectedStop) return;
    if (selectedStop.stopName === `Fermata ${selectedStop.stopId}`) {
      setSelectedStop((prev) =>
        prev
          ? {
              ...prev,
              stopName: arrivalsData.stopName || prev.stopName,
              stopCode: arrivalsData.stopCode ?? prev.stopCode,
              feedId: arrivalsData.feedId ?? prev.feedId,
            }
          : prev,
      );
      setQuery(arrivalsData.stopName);
    }
  }, [arrivalsData?.stopName, arrivalsData?.stopCode, arrivalsData?.feedId, selectedStop]);

  // Load city-wide stops for instant 1-char search + 12 central popular stops
  useEffect(() => {
    const ac = new AbortController();
    setCityStopsLoading(true);
    const padLat = 0.035;
    const padLon = 0.045;
    const sp = new URLSearchParams({
      minLat: String(city.lat - padLat),
      maxLat: String(city.lat + padLat),
      minLon: String(city.lon - padLon),
      maxLon: String(city.lon + padLon),
    });
    fetch(`${API_HTTP_BASE}/api/stops/bbox?${sp.toString()}`, { signal: ac.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ stops?: MapStopPin[] }>) : Promise.reject()))
      .then((json) => {
        const raw = json.stops || [];
        const sorted = [...raw].sort((a, b) => {
          const da = Math.hypot(a.lat - city.lat, a.lon - city.lon);
          const db = Math.hypot(b.lat - city.lat, b.lon - city.lon);
          return da - db;
        });
        const seenNames = new Set<string>();
        const uniqueAll: MapStopPin[] = [];
        for (const st of sorted) {
          const key = (st.stopName || '').trim().toLowerCase();
          if (!key || seenNames.has(key)) continue;
          seenNames.add(key);
          uniqueAll.push(st);
          if (uniqueAll.length >= 250) break;
        }
        setCityStopsAll(uniqueAll);
        setCityStops(uniqueAll.slice(0, 12));
        setCityStopsLoading(false);
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setCityStopsAll([]);
          setCityStops([]);
          setCityStopsLoading(false);
        }
      });
    return () => ac.abort();
  }, [city.lat, city.lon]);

  // Poll ALL live vehicles in the real map viewport (padded to a minimum span around center,
  // with AbortController so stale responses from a previous city never overwrite the new one)
  useEffect(() => {
    let cancelled = false;
    let activeAbort: AbortController | null = null;

    let minLat: number;
    let maxLat: number;
    let minLon: number;
    let maxLon: number;
    if (viewportBbox) {
      const cLat = (viewportBbox.minLat + viewportBbox.maxLat) / 2;
      const cLon = (viewportBbox.minLon + viewportBbox.maxLon) / 2;
      const halfLat = Math.max((viewportBbox.maxLat - viewportBbox.minLat) / 2, 0.035);
      const halfLon = Math.max((viewportBbox.maxLon - viewportBbox.minLon) / 2, 0.05);
      minLat = cLat - halfLat;
      maxLat = cLat + halfLat;
      minLon = cLon - halfLon;
      maxLon = cLon + halfLon;
    } else {
      minLat = city.lat - 0.055;
      maxLat = city.lat + 0.055;
      minLon = city.lon - 0.08;
      maxLon = city.lon + 0.08;
    }

    const sp = new URLSearchParams({
      minLat: minLat.toFixed(4),
      maxLat: maxLat.toFixed(4),
      minLon: minLon.toFixed(4),
      maxLon: maxLon.toFixed(4),
      limit: '220',
    });

    const pollCity = async () => {
      activeAbort?.abort();
      const ac = new AbortController();
      activeAbort = ac;
      try {
        const res = await fetch(`${API_HTTP_BASE}/api/vehicles/bbox?${sp.toString()}`, {
          signal: ac.signal,
        });
        if (!res.ok) return;
        const body = await res.json();
        const arr = Array.isArray(body?.vehicles) ? body.vehicles : [];
        const mapped: LiveApproachingVehicle[] = [];
        for (const v of arr) {
          if (!v || !Number.isFinite(v.lat) || !Number.isFinite(v.lon)) continue;
          const speedKmh =
            typeof v.speedKmh === 'number'
              ? Math.round(v.speedKmh)
              : typeof v.speed === 'number'
                ? Math.round(v.speed * 3.6)
                : undefined;
          mapped.push({
            id: v.id,
            lat: v.lat,
            lon: v.lon,
            line: v.meta?.routeId || v.callsign || v.meta?.line || undefined,
            speedKmh,
            heading: typeof v.heading === 'number' ? v.heading : undefined,
            vehicleType: v.type || undefined,
            operator: v.meta?.operator || v.operator || undefined,
            source: v.meta?.source || v.source || undefined,
          });
        }
        if (!cancelled && !ac.signal.aborted) setCityVehicles(mapped);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        // Ignore transient poll errors
      }
    };

    void pollCity();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void pollCity();
    }, 8_000);

    return () => {
      cancelled = true;
      activeAbort?.abort();
      window.clearInterval(timer);
    };
  }, [
    city.lat,
    city.lon,
    viewportBbox?.minLat,
    viewportBbox?.maxLat,
    viewportBbox?.minLon,
    viewportBbox?.maxLon,
  ]);

  // Fetch all direction polylines stably when user filters a specific line (e.g. "9", "10").
  // Uses AbortController and does NOT depend on cityVehicles.length so live vehicle polling never cancels it.
  useEffect(() => {
    if (!cityLineFilter) {
      lineShapeFetchedForRef.current = null;
      setCityLineShapes([]);
      return;
    }
    const target = cityLineFilter.trim().toLowerCase();
    const match = cityVehiclesRef.current.find(
      (v) => cleanVehicleBadgeText(v.line, v.vehicleType, v.source).toLowerCase() === target,
    );
    const knownFeedId = cityLineFeedId || match?.source || null;
    const fetchKey = `${city.id}:${target}:${knownFeedId || 'auto'}`;
    if (lineShapeFetchedForRef.current === fetchKey) return;

    const ac = new AbortController();
    void (async () => {
      let feedId = knownFeedId;
      let resolvedRouteLine = cityLineFilter;
      if (!feedId) {
        try {
          const sp = new URLSearchParams({
            q: cityLineFilter,
            lat: String(city.lat),
            lon: String(city.lon),
          });
          const res = await fetch(`${API_HTTP_BASE}/api/routes/search?${sp.toString()}`, {
            signal: ac.signal,
          });
          if (res.ok) {
            const json = (await res.json()) as { routes?: LineSearchResult[] };
            const picked =
              (json.routes || []).find(
                (r) =>
                  cleanVehicleBadgeText(r.line, r.vehicleType, r.feedId).toLowerCase() === target,
              ) || json.routes?.[0];
            if (picked?.feedId) {
              feedId = picked.feedId;
              resolvedRouteLine = picked.line || cityLineFilter;
            }
          }
        } catch {
          // ignore abort / transient lookup error
        }
      }
      if (!feedId || ac.signal.aborted) return;

      let shapes = await fetchLineShapes(feedId, cityLineFilter, ac.signal);
      if (shapes.length === 0 && resolvedRouteLine && resolvedRouteLine !== cityLineFilter) {
        shapes = await fetchLineShapes(feedId, resolvedRouteLine, ac.signal);
      }
      if (shapes.length === 0 && match?.line && match.line !== cityLineFilter) {
        shapes = await fetchLineShapes(feedId, match.line, ac.signal);
      }
      if (ac.signal.aborted) return;
      if (shapes.length > 0) {
        lineShapeFetchedForRef.current = fetchKey;
        setCityLineShapes(
          shapes.map((s, idx) => ({
            line: cityLineFilter,
            feedId: feedId!,
            vehicleType: match?.vehicleType || 'bus',
            branchId: String(s.directionId ?? idx),
            headsign: s.headsign,
            shape: s.shape,
            vehicleIds: [],
          })),
        );
      } else {
        setCityLineShapes([]);
      }
    })();

    return () => {
      ac.abort();
    };
  }, [city.id, city.lat, city.lon, cityLineFilter, cityLineFeedId]);

  // Fallback shape fetch when a stop IS selected and a line chip is filtered but arrivalsData.lineShapes lacks it
  useEffect(() => {
    if (!selectedStop || lineFilter === 'ALL') {
      setFallbackSelectedLineShape(null);
      return;
    }
    const target = cleanVehicleBadgeText(lineFilter).toLowerCase();
    const hasExisting = (arrivalsData?.lineShapes || []).some(
      (ls) =>
        Array.isArray(ls.shape) &&
        ls.shape.length >= 2 &&
        cleanVehicleBadgeText(ls.line, ls.vehicleType, ls.feedId).toLowerCase() === target,
    );
    if (hasExisting) {
      setFallbackSelectedLineShape(null);
      return;
    }
    const feedId = selectedStop.feedId || arrivalsData?.feedId;
    if (!feedId) {
      setFallbackSelectedLineShape(null);
      return;
    }
    let cancelled = false;
    void fetchLineShape(feedId, lineFilter).then((shape) => {
      if (cancelled) return;
      if (Array.isArray(shape) && shape.length >= 2) {
        setFallbackSelectedLineShape({
          line: lineFilter,
          feedId,
          vehicleType: selectedStopModes[0] || 'bus',
          shape,
          vehicleIds: [],
        });
      } else {
        setFallbackSelectedLineShape(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedStop, lineFilter, arrivalsData?.lineShapes, arrivalsData?.feedId, selectedStopModes]);

  // Close dropdown on outside click
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);

  // Autocomplete stops & routes scoped to selected city (works even with 1 char like "9" or "4")
  useEffect(() => {
    if (!dropdownOpen) return;
    const raw = query.trim();
    if (raw.length < 1) {
      setResults(cityStops.slice(0, 8));
      setRemoteRouteMatches([]);
      setPlaceMatches([]);
      setSearching(false);
      return;
    }

    const qLower = raw.toLowerCase();
    const routeQuery = raw.replace(/^(?:linea|line)\s+/i, '').trim();
    const localMatches = cityStopsAll
      .filter(
        (st) =>
          (st.stopName || '').toLowerCase().includes(qLower) ||
          (st.stopCode || '').toLowerCase().includes(qLower),
      )
      .slice(0, 8);

    // Show instant local matches immediately (critical for 1-char queries like "9" or "4")
    if (localMatches.length > 0) {
      setResults(localMatches);
    }

    setSearching(localMatches.length === 0);
    const timer = window.setTimeout(() => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      const sp = new URLSearchParams({
        q: raw,
        lat: String(city.lat),
        lon: String(city.lon),
        limit: '10',
      });
      const routeSp = new URLSearchParams({
        q: routeQuery || raw,
        lat: String(city.lat),
        lon: String(city.lon),
      });

      const stopsPromise = fetch(`${API_HTTP_BASE}/api/stops/search?${sp.toString()}`, {
        signal: ac.signal,
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ stops?: MapStopPin[] }>) : { stops: [] }))
        .catch(() => ({ stops: [] as MapStopPin[] }));

      const routesPromise =
        routeQuery.length >= 1 && routeQuery.length <= 12
          ? fetch(`${API_HTTP_BASE}/api/routes/search?${routeSp.toString()}`, {
              signal: ac.signal,
            })
              .then((r) =>
                r.ok ? (r.json() as Promise<{ routes?: LineSearchResult[] }>) : { routes: [] },
              )
              .catch(() => ({ routes: [] as LineSearchResult[] }))
          : Promise.resolve({ routes: [] as LineSearchResult[] });

      const placesPromise =
        raw.length >= 2
          ? fetch(
              `${API_HTTP_BASE}/api/search?q=${encodeURIComponent(raw)}&lat=${encodeURIComponent(String(city.lat))}&lon=${encodeURIComponent(String(city.lon))}&limit=6`,
              { signal: ac.signal },
            )
              .then((r) => (r.ok ? (r.json() as Promise<UnifiedSearchResponse>) : null))
              .catch(() => null)
          : Promise.resolve(null);

      Promise.all([stopsPromise, routesPromise, placesPromise])
        .then(([stopsJson, routesJson, unifiedJson]) => {
          if (ac.signal.aborted) return;
          setRemoteRouteMatches((routesJson.routes || []).slice(0, 6));
          setPlaceMatches((unifiedJson?.places || []).slice(0, 5));
          const remote = stopsJson.stops || [];
          const mergeUnique = (primary: MapStopPin[], secondary: MapStopPin[]) => {
            const seen = new Set<string>();
            const out: MapStopPin[] = [];
            for (const s of [...primary, ...secondary]) {
              const k = `${s.feedId}:${s.stopId}`;
              if (seen.has(k)) continue;
              seen.add(k);
              out.push(s);
              if (out.length >= 10) break;
            }
            return out;
          };
          setResults(mergeUnique(remote.length > 0 ? remote : unifiedJson?.stops || [], localMatches));
          setActiveIdx(-1);
          setSearching(false);
        })
        .catch((err) => {
          if (err?.name !== 'AbortError') {
            setResults(localMatches);
            setSearching(false);
          }
        });
    }, 150);

    return () => window.clearTimeout(timer);
  }, [query, city.lat, city.lon, dropdownOpen, cityStops, cityStopsAll]);

  // Poll live approaching vehicles for the selected stop's arrivals board
  useEffect(() => {
    const idSet = new Set<string>();
    for (const a of arrivalsData?.arrivals || []) {
      if (a.vehicleId) idSet.add(a.vehicleId);
    }
    for (const vid of arrivalsData?.servingVehicleIds || []) {
      if (vid) idSet.add(vid);
    }
    const ids = Array.from(idSet).slice(0, 16);

    if (ids.length === 0) {
      setStopLiveVehicles([]);
      return;
    }

    let cancelled = false;
    const poll = async () => {
      const next: LiveApproachingVehicle[] = [];
      await Promise.all(
        ids.map(async (id) => {
          try {
            const res = await fetch(`${API_HTTP_BASE}/api/vehicles/${encodeURIComponent(id)}`);
            if (!res.ok) return;
            const body = await res.json();
            const v = body?.vehicle;
            if (!v || !Number.isFinite(v.lat) || !Number.isFinite(v.lon)) return;
            const speedKmh =
              typeof v.speedKmh === 'number'
                ? Math.round(v.speedKmh)
                : typeof v.speed === 'number'
                  ? Math.round(v.speed * 3.6)
                  : undefined;
            next.push({
              id: v.id || id,
              lat: v.lat,
              lon: v.lon,
              line: v.meta?.routeId || v.callsign || v.meta?.line || undefined,
              speedKmh,
              heading: typeof v.heading === 'number' ? v.heading : undefined,
              vehicleType: v.type || undefined,
              operator: v.meta?.operator || v.operator || undefined,
              source: v.meta?.source || v.source || undefined,
            });
          } catch {
            // Ignore transient poll errors
          }
        }),
      );
      if (!cancelled) setStopLiveVehicles(next);
    };

    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void poll();
    }, 12_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [arrivalsData?.arrivals, arrivalsData?.servingVehicleIds]);

  const selectStop = useCallback((pin: MapStopPin) => {
    const modes = getStopModes(pin);
    setQuery(pin.stopName);
    setDropdownOpen(false);
    setCityLineFilter(null);
    setCityLineFeedId(null);
    setHighlightedVehicleId(null);

    const applyLocalStop = () => {
      setSelectedStop({
        stopId: pin.stopId,
        stopCode: pin.stopCode,
        stopName: pin.stopName,
        feedId: pin.feedId,
        lat: pin.lat,
        lon: pin.lon,
      });
      setSelectedStopModes(modes);
      setPlatformFilter(pin.stopId);
      setLineFilter('ALL');
      setMovementFilter('departure');
    };

    // Se è una stazione ferroviaria (dal tipo GTFS reale, nessun elenco hard-coded):
    // cerca in background l'id RFI, precarica il monitor e passa direttamente a /stazione?placeId=...
    const isTrainStop = modes.includes('train') || pin.vehicleType === 'train';
    if (isTrainStop) {
      const cleanName = pin.stopName
        .replace(/^(?:stazione(?:\s+di)?|staz\.)\s+/i, '')
        .replace(/\s*\([^)]*\)\s*/g, ' ')
        .trim();
      if (cleanName.length >= 3) {
        setRedirectingStation(pin.stopName);
        fetch(`${API_HTTP_BASE}/api/rfi/stations?q=${encodeURIComponent(cleanName)}&limit=1`)
          .then((r) => (r.ok ? r.json() : null))
          .then(async (payload) => {
            const match = payload?.stations?.[0];
            if (!match?.id) {
              setRedirectingStation(null);
              applyLocalStop();
              return;
            }
            try {
              await fetch(`${API_HTTP_BASE}/api/rfi/monitor?placeId=${match.id}&arrivals=false`);
            } catch {
              // procede comunque al redirect
            }
            onNavigate(`/stazione?placeId=${match.id}`);
          })
          .catch(() => {
            setRedirectingStation(null);
            applyLocalStop();
          });
        return;
      }
    }

    applyLocalStop();
  }, [onNavigate]);

  const handleGeolocate = () => {
    if (!navigator.geolocation) return;
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const pin = await lookupNearbyStop(pos.coords.latitude, pos.coords.longitude, 300);
        setGeoBusy(false);
        if (pin) {
          selectStop(pin);
        }
      },
      () => setGeoBusy(false),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  // Build platform/direction tabs from primary stop + siblingStops
  const platformTabs = useMemo(() => {
    if (!arrivalsData) return [];
    const tabs: Array<{ stopId: string; title: string; subtitle: string }> = [];
    const seen = new Set<string>();

    const primaryDir = arrivalsData.directionLabel || (arrivalsData.arrivals[0]?.destination ? `Verso ${arrivalsData.arrivals[0].destination}` : 'Banchina principale');
    seen.add(arrivalsData.stopId);
    tabs.push({
      stopId: arrivalsData.stopId,
      title: arrivalsData.stopCode ? `Fermata ${arrivalsData.stopCode}` : 'Direzione A',
      subtitle: primaryDir,
    });

    for (const sib of arrivalsData.siblingStops || []) {
      if (seen.has(sib.stopId)) continue;
      seen.add(sib.stopId);
      const sub = sib.directionLabel || (sib.headsigns?.[0] ? `Verso ${sib.headsigns[0]}` : sib.lines.slice(0, 3).join(', ') || 'Direzione opposta');
      tabs.push({
        stopId: sib.stopId,
        title: sib.stopCode ? `Fermata ${sib.stopCode}` : sib.desc || 'Altra banchina',
        subtitle: sub,
      });
    }

    return tabs;
  }, [arrivalsData]);

  // Available lines for filter chips (collapse train numbers to category only, hide raw hash IDs)
  const availableLines = useMemo(() => {
    const set = new Set<string>();
    for (const a of arrivalsData?.arrivals || []) {
      if (platformFilter !== 'ALL' && a.stopId && a.stopId !== platformFilter) continue;
      if (movementFilter !== 'ALL' && a.movement && a.movement !== movementFilter) continue;
      if (!a.line) continue;
      const trimmed = a.line.trim();
      if (/^\d+_[0-9a-f]{6,}$/i.test(trimmed)) continue;
      const upper = trimmed.toUpperCase();
      const prefix = upper.match(/^([A-ZÀ-Ÿ]{1,6})\s+\d+[A-Z0-9]*$/)?.[1] ?? trimmed;
      set.add(prefix);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'it', { numeric: true })).slice(0, 12);
  }, [arrivalsData?.arrivals, platformFilter, movementFilter]);

  // Filtered arrivals (supports category-prefix matching for trains without numbers)
  const visibleArrivals = useMemo(() => {
    const filterNorm =
      lineFilter === 'ALL' ? 'ALL' : cleanVehicleBadgeText(lineFilter).toLowerCase();
    const filterUpper = lineFilter.trim().toUpperCase();
    return (arrivalsData?.arrivals || []).filter((a) => {
      if (platformFilter !== 'ALL' && a.stopId && a.stopId !== platformFilter) return false;
      if (movementFilter !== 'ALL' && a.movement && a.movement !== movementFilter) return false;
      if (filterNorm !== 'ALL') {
        const aRawUpper = (a.line || '').trim().toUpperCase();
        const aPrefixUpper = aRawUpper.match(/^([A-ZÀ-Ÿ]{1,6})\s+\d+[A-Z0-9]*$/)?.[1];
        const aNorm = cleanVehicleBadgeText(a.line, a.vehicleType, a.source).toLowerCase();
        if (
          aNorm !== filterNorm &&
          aRawUpper !== filterUpper &&
          (!aPrefixUpper || aPrefixUpper !== filterUpper)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [arrivalsData?.arrivals, platformFilter, movementFilter, lineFilter]);

  // Matching live city lines + remote route matches when user types a line code (e.g. "9" or "Linea 9")
  const matchingCityLines = useMemo(() => {
    const q = query.trim().replace(/^(?:linea|line)\s+/i, '').trim().toLowerCase();
    if (!q || q.length > 10) return [];
    const byLine = new Map<string, { line: string; count: number; feedId?: string }>();
    for (const v of cityVehicles) {
      const ln = cleanVehicleBadgeText(v.line, v.vehicleType, v.source);
      if (!ln) continue;
      const low = ln.toLowerCase();
      if (low === q || low.startsWith(q)) {
        const prev = byLine.get(low);
        if (prev) {
          prev.count += 1;
          if (!prev.feedId && v.source) prev.feedId = v.source;
        } else {
          byLine.set(low, { line: ln, count: 1, feedId: v.source });
        }
      }
    }
    for (const r of remoteRouteMatches) {
      const ln = cleanVehicleBadgeText(r.line, r.vehicleType, r.feedId);
      if (!ln) continue;
      const low = ln.toLowerCase();
      if (low === q || low.startsWith(q)) {
        const prev = byLine.get(low);
        if (prev) {
          if (!prev.feedId && r.feedId) prev.feedId = r.feedId;
        } else {
          byLine.set(low, { line: ln, count: r.liveCount || 0, feedId: r.feedId });
        }
      }
    }
    return Array.from(byLine.values())
      .sort((a, b) =>
        a.line.toLowerCase() === q
          ? -1
          : b.line.toLowerCase() === q
            ? 1
            : b.count - a.count || a.line.localeCompare(b.line, 'it', { numeric: true }),
      )
      .slice(0, 4);
  }, [query, cityVehicles, remoteRouteMatches]);

  // Vehicles shown on the map:
  // - When no stop is selected: show all live vehicles in the viewport (or filter by cityLineFilter)
  // - When a stop IS selected: show ONLY live vehicles belonging to lines passing through that stop/platform
  const displayedVehicles = useMemo(() => {
    const matchesLine = (v: LiveApproachingVehicle, targetLow: string) =>
      cleanVehicleBadgeText(v.line, v.vehicleType, v.source).toLowerCase() === targetLow;

    if (!selectedStop) {
      if (!cityLineFilter) return cityVehicles;
      return cityVehicles.filter((v) => matchesLine(v, cityLineFilter.trim().toLowerCase()));
    }

    const byId = new Map<string, LiveApproachingVehicle>();
    for (const v of cityVehicles) byId.set(v.id, v);
    for (const v of stopLiveVehicles) byId.set(v.id, v);

    const merged = Array.from(byId.values());
    const activeLine = lineFilter !== 'ALL' ? lineFilter : cityLineFilter;
    if (activeLine) {
      const target = cleanVehicleBadgeText(activeLine).toLowerCase();
      return merged.filter((v) => matchesLine(v, target));
    }

    const stopLineSet = new Set<string>();
    const stopVehicleIdSet = new Set<string>(stopLiveVehicles.map((v) => v.id));
    for (const a of arrivalsData?.arrivals || []) {
      if (platformFilter !== 'ALL' && a.stopId && a.stopId !== platformFilter) continue;
      if (a.line) {
        stopLineSet.add(cleanVehicleBadgeText(a.line, a.vehicleType, a.source).toLowerCase());
      }
      if (a.vehicleId) stopVehicleIdSet.add(a.vehicleId);
    }
    if (platformFilter === 'ALL') {
      for (const ls of arrivalsData?.lineShapes || []) {
        if (ls.line) {
          stopLineSet.add(cleanVehicleBadgeText(ls.line, ls.vehicleType, ls.feedId).toLowerCase());
        }
      }
    }

    if (stopLineSet.size === 0 && stopVehicleIdSet.size === 0) {
      return stopLiveVehicles;
    }

    return merged.filter((v) => {
      if (stopVehicleIdSet.has(v.id)) return true;
      const norm = cleanVehicleBadgeText(v.line, v.vehicleType, v.source).toLowerCase();
      return norm ? stopLineSet.has(norm) : false;
    });
  }, [
    selectedStop,
    cityLineFilter,
    cityVehicles,
    stopLiveVehicles,
    lineFilter,
    platformFilter,
    arrivalsData?.arrivals,
    arrivalsData?.lineShapes,
  ]);

  // Locate & highlight a vehicle on the map when clicking an arrival row on the left
  const focusArrivalVehicle = useCallback(
    (arrival: { vehicleId?: string; line?: string }) => {
      if (arrival.vehicleId) {
        const direct =
          displayedVehicles.find((v) => v.id === arrival.vehicleId) ||
          cityVehicles.find((v) => v.id === arrival.vehicleId);
        if (direct) {
          setHighlightedVehicleId(direct.id);
          setFocusVehicleTs(Date.now());
          return;
        }
      }
      const lineKey = cleanVehicleBadgeText(arrival.line).toLowerCase();
      if (!lineKey) return;
      const pool = displayedVehicles.length > 0 ? displayedVehicles : cityVehicles;
      const refLat = selectedStop?.lat ?? city.lat;
      const refLon = selectedStop?.lon ?? city.lon;
      let best: LiveApproachingVehicle | null = null;
      let bestDist = Infinity;
      for (const v of pool) {
        if (cleanVehicleBadgeText(v.line, v.vehicleType, v.source).toLowerCase() !== lineKey) continue;
        const d = Math.hypot(v.lat - refLat, v.lon - refLon);
        if (d < bestDist) {
          bestDist = d;
          best = v;
        }
      }
      if (best) {
        setHighlightedVehicleId(best.id);
        setFocusVehicleTs(Date.now());
      }
    },
    [displayedVehicles, cityVehicles, selectedStop?.lat, selectedStop?.lon, city.lat, city.lon],
  );

  const mapCenter = useMemo(() => {
    if (selectedStop?.lat && selectedStop?.lon) {
      return { lat: selectedStop.lat, lon: selectedStop.lon };
    }
    return { lat: city.lat, lon: city.lon };
  }, [city.lat, city.lon, selectedStop?.lat, selectedStop?.lon]);

  const mapSelectedStop = useMemo(() => {
    if (!selectedStop || selectedStop.lat === undefined || selectedStop.lon === undefined) return null;
    // Keep the selected stop's OWN mode(s) so nearby bus/rail siblings never corrupt a metro pin
    const ownModes =
      selectedStopModes.length > 0
        ? selectedStopModes
        : Array.from(new Set((arrivalsData?.arrivals || []).map((a) => a.vehicleType).filter(Boolean)));
    return {
      stopId: selectedStop.stopId,
      stopName: selectedStop.stopName,
      stopCode: selectedStop.stopCode,
      lat: selectedStop.lat,
      lon: selectedStop.lon,
      vehicleType: ownModes[0] || arrivalsData?.arrivals?.[0]?.vehicleType,
      vehicleTypes: ownModes,
      feedId: selectedStop.feedId,
    };
  }, [selectedStop, selectedStopModes, arrivalsData?.arrivals]);

  return (
    <div className="movia-sched-root">
      {/* Shared page-based navbar */}
      <header className="sticky top-0 z-30 border-b border-[#e8e8e8] bg-white">
        <div className="mx-auto flex h-[70px] sm:h-[84px] w-[min(91%,1410px)] items-center justify-between gap-4">
          <MoviaLogo onNavigate={onNavigate} />

          <nav
            aria-label="Navigazione principale"
            className="hidden md:flex items-center gap-10 text-[15px] font-medium text-[#222222]"
          >
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="py-2 hover:text-[#1959ee] transition-colors"
            >
              Home
            </a>
            <a
              href="/itinerario"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/itinerario');
              }}
              className="py-2 hover:text-[#1959ee] transition-colors"
            >
              Itinerari
            </a>
            <a
              href="/orari"
              aria-current="page"
              onClick={(e) => {
                e.preventDefault();
              }}
              className="py-2 font-semibold text-[#1959ee]"
            >
              Orari
            </a>
            <a
              href="/stazione"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/stazione');
              }}
              className="py-2 hover:text-[#1959ee] transition-colors"
            >
              Stazioni
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('/map')}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-[11px] bg-[#121212] px-5 py-2.5 text-[14px] font-semibold text-white hover:bg-[#1959ee] transition-colors cursor-pointer"
            >
              <span>Apri mappa</span>
              <ArrowUpRight size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="inline-flex h-11 w-11 items-center justify-center rounded-[11px] border border-[#cfd4dc] text-[#111111] md:hidden cursor-pointer"
              aria-label={mobileMenuOpen ? 'Chiudi menu' : 'Apri menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav aria-label="Menu mobile" className="border-t border-[#e8e8e8] bg-white px-[4.5%] py-4 md:hidden">
            <ul className="flex flex-col gap-1 text-[16px] font-medium">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/');
                  }}
                  className="block py-2.5 text-[#111111]"
                >
                  Home
                </a>
              </li>
              <li>
                <a
                  href="/itinerario"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/itinerario');
                  }}
                  className="block py-2.5 text-[#111111]"
                >
                  Itinerari
                </a>
              </li>
              <li>
                <a
                  href="/orari"
                  aria-current="page"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                  }}
                  className="block py-2.5 font-semibold text-[#1959ee]"
                >
                  Orari
                </a>
              </li>
              <li>
                <a
                  href="/stazione"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/stazione');
                  }}
                  className="block py-2.5 text-[#111111]"
                >
                  Stazioni
                </a>
              </li>
            </ul>
          </nav>
        )}
      </header>

      <main className="sched-wrap">
        <div className="sched-hero">
          <h1>
            Orari alla{' '}
            <em>
              fermata.
              <svg viewBox="0 0 310 16" aria-hidden="true">
                <path
                  d="M4 13 Q110 -2 305 8 Q238 8 195 13"
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="4.5"
                  strokeLinecap="round"
                />
              </svg>
            </em>
          </h1>
          <p>
            Scegli la città e cerca la tua fermata: vedi arrivi in tempo reale, separa le direzioni
            o le banchine e segui i mezzi sulla mappa qui accanto.
          </p>
        </div>

        {/* City presets */}
        <div className="sched-cities" role="group" aria-label="Scegli città">
          {CITIES.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`sched-city-chip${city.id === c.id ? ' is-active' : ''}`}
              onClick={() => {
                setCity(c);
                setSelectedStop(null);
                setQuery('');
                setResults([]);
                setPlatformFilter('ALL');
                setLineFilter('ALL');
                setCityLineFilter(null);
                setCityLineFeedId(null);
                setCityLineShapes([]);
                setCityVehicles([]);
                setViewportBbox(null);
                setStopLiveVehicles([]);
                setHighlightedVehicleId(null);
              }}
            >
              {c.name}
            </button>
          ))}
        </div>

        {/* Stop search */}
        <div className="sched-search-box" ref={searchBoxRef}>
          <div className="sched-search-row">
            <Search size={18} className="text-[#6b7280] shrink-0" aria-hidden="true" />
            <input
              type="text"
              className="sched-search-input"
              placeholder={`Cerca fermata, linea, via o negozio a ${city.name}…`}
              value={query}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDropdownOpen(false);
                  return;
                }
                if (!dropdownOpen) return;
                if (e.key === 'ArrowDown') {
                  if (results.length === 0) return;
                  e.preventDefault();
                  setActiveIdx((i) => Math.min(results.length - 1, i + 1));
                } else if (e.key === 'ArrowUp') {
                  if (results.length === 0) return;
                  e.preventDefault();
                  setActiveIdx((i) => Math.max(0, i - 1));
                } else if (e.key === 'Enter') {
                  if (activeIdx >= 0 && results[activeIdx]) {
                    e.preventDefault();
                    selectStop(results[activeIdx]);
                  } else if (matchingCityLines.length > 0) {
                    e.preventDefault();
                    const pickedLine = matchingCityLines[0];
                    setSelectedStop(null);
                    setCityLineFilter(pickedLine.line);
                    setCityLineFeedId(pickedLine.feedId || null);
                    setHighlightedVehicleId(null);
                    setQuery(`Linea ${pickedLine.line}`);
                    setDropdownOpen(false);
                  } else if (results.length > 0) {
                    e.preventDefault();
                    selectStop(results[0]);
                  }
                }
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="Cancella ricerca"
                className="p-1.5 text-[#6b7280] hover:text-[#111111] cursor-pointer"
                onClick={() => {
                  setQuery('');
                  setResults([]);
                  setCityLineFilter(null);
                  setCityLineFeedId(null);
                  setCityLineShapes([]);
                  setRemoteRouteMatches([]);
                  setHighlightedVehicleId(null);
                  setDropdownOpen(false);
                }}
              >
                <X size={16} />
              </button>
            )}
            <button
              type="button"
              className="sched-geo-btn"
              onClick={handleGeolocate}
              disabled={geoBusy}
            >
              <LocateFixed size={15} />
              <span>{geoBusy ? 'Cerco…' : 'Vicino a me'}</span>
            </button>
          </div>

          {dropdownOpen && (searching || results.length > 0 || matchingCityLines.length > 0 || placeMatches.length > 0) && (
            <div className="sched-dropdown" role="listbox">
              {matchingCityLines.map(({ line: ln, count: cnt, feedId }) => (
                <button
                  key={`line-${feedId || 'any'}-${ln}`}
                  type="button"
                  className="sched-dropdown-item"
                  onMouseDown={(ev) => ev.preventDefault()}
                  onClick={() => {
                    setSelectedStop(null);
                    setCityLineFilter(ln);
                    setCityLineFeedId(feedId || null);
                    setHighlightedVehicleId(null);
                    setQuery(`Linea ${ln}`);
                    setDropdownOpen(false);
                  }}
                >
                  <span
                    className="sched-op-box font-extrabold text-[12.5px] text-white"
                    style={{ background: '#1959ee', borderColor: '#1959ee' }}
                  >
                    {ln}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-[#111111] truncate">
                      Linea {ln} · Filtra sulla mappa
                    </div>
                    <div className="text-[12px] text-[#6b7280] truncate">
                      {cnt > 0
                        ? `${cnt} ${cnt === 1 ? 'mezzo live' : 'mezzi live'} a ${city.name}`
                        : `Percorso linea a ${city.name}`}
                    </div>
                  </div>
                </button>
              ))}
              {searching && (
                <div className="space-y-1 p-2" aria-label="Ricerca fermate in corso">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="flex items-center gap-3 rounded-[10px] px-2.5 py-2 motion-safe:animate-pulse"
                    >
                      <span className="h-8 w-8 shrink-0 rounded-[8px] bg-[#e5e7eb]" />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <span className="block h-3.5 w-3/5 rounded bg-[#e5e7eb]" />
                        <span className="block h-2.5 w-2/5 rounded bg-[#f1f5f9]" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!searching && (() => {
                const rawQ = query.trim();
                const bestStopScore =
                  results.length > 0 && rawQ.length >= 2
                    ? Math.max(
                        ...results.map((st, idx) =>
                          scoreUnifiedSearchCandidate(rawQ, {
                            kind: 'stop',
                            name: st.stopName,
                            subtitle: [st.city, st.operator].filter(Boolean).join(' · '),
                            vehicleType: st.vehicleType,
                            originalIndex: idx,
                          }),
                        ),
                      )
                    : -Infinity;
                const bestPlaceScore =
                  placeMatches.length > 0 && rawQ.length >= 2
                    ? Math.max(
                        ...placeMatches.map((pl, idx) =>
                          scoreUnifiedSearchCandidate(rawQ, {
                            kind: 'place',
                            name: pl.name,
                            subtitle: pl.subtitle,
                            placeKind: pl.kind as 'city' | 'address' | 'poi' | 'station' | 'coordinate' | 'point',
                            originalIndex: idx,
                          }),
                        ),
                      )
                    : -Infinity;
                const placesFirst =
                  placeMatches.length > 0 &&
                  (results.length === 0 || bestPlaceScore > bestStopScore + 25);

                const stopsNode = results.map((st, idx) => (
                  <button
                    key={`${st.feedId}-${st.stopId}`}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    className="sched-dropdown-item"
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => selectStop(st)}
                  >
                    <StopIconBox st={st} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-semibold text-[#111111] truncate">
                        {st.stopName}
                      </div>
                      {(() => {
                        const sub = [
                          st.city,
                          st.operator,
                          st.twinCount && st.twinCount > 1 ? `${st.twinCount} banchine` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return sub ? (
                          <div className="text-[12px] text-[#6b7280] truncate">{sub}</div>
                        ) : null;
                      })()}
                    </div>
                  </button>
                ));

                const placesNode = placeMatches.length > 0 ? (
                  <>
                    <div className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6b7280]">
                      Luoghi, negozi e vie
                    </div>
                    {placeMatches.map((pl) => (
                      <button
                        key={`place-${pl.id}`}
                        type="button"
                        className="sched-dropdown-item"
                        onMouseDown={(ev) => ev.preventDefault()}
                        onClick={() => {
                          setDropdownOpen(false);
                          setQuery(pl.name);
                          const pad = 0.008;
                          fetch(
                            `${API_HTTP_BASE}/api/stops/bbox?minLat=${pl.lat - pad}&maxLat=${pl.lat + pad}&minLon=${pl.lon - pad}&maxLon=${pl.lon + pad}`,
                          )
                            .then((r) => (r.ok ? (r.json() as Promise<{ stops?: MapStopPin[] }>) : null))
                            .then((json) => {
                              const nearby = json?.stops || [];
                              if (nearby.length === 0) return;
                              nearby.sort(
                                (a, b) =>
                                  Math.hypot(a.lat - pl.lat, a.lon - pl.lon) -
                                  Math.hypot(b.lat - pl.lat, b.lon - pl.lon),
                              );
                              selectStop(nearby[0]);
                            })
                            .catch(() => {});
                        }}
                      >
                        <span className="sched-op-box text-[#1959ee] bg-[#eff5ff] border-[#bfdbfe]">
                          <MapPin size={15} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[14px] font-semibold text-[#111111] truncate">
                            {pl.name}
                          </div>
                          {pl.subtitle && (
                            <div className="text-[12px] text-[#6b7280] truncate">{pl.subtitle}</div>
                          )}
                        </div>
                      </button>
                    ))}
                  </>
                ) : null;

                return placesFirst ? (
                  <>
                    {placesNode}
                    {results.length > 0 && (
                      <div className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6b7280]">
                        Fermate
                      </div>
                    )}
                    {stopsNode}
                  </>
                ) : (
                  <>
                    {stopsNode}
                    {placesNode}
                  </>
                );
              })()}
            </div>
          )}
        </div>

        {/* Split view: Arrivals board + live map */}
        <div className="sched-split">
          <section className="sched-board" aria-live="polite">
            {!selectedStop && cityLineFilter ? (
              <div>
                <div className="sched-board-head">
                  <div className="min-w-0">
                    <h2>Linea {cityLineFilter}</h2>
                    <div className="sched-board-sub">
                      <span>
                        {displayedVehicles.length}{' '}
                        {displayedVehicles.length === 1 ? 'mezzo live' : 'mezzi live'} in mappa
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCityLineFilter(null);
                      setCityLineFeedId(null);
                      setCityLineShapes([]);
                      setHighlightedVehicleId(null);
                      setQuery('');
                    }}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#d6dae2] bg-white px-2.5 text-[12px] font-semibold text-[#111111] hover:border-[#1959ee] hover:text-[#1959ee] cursor-pointer"
                  >
                    Mostra tutto
                  </button>
                </div>
                {displayedVehicles.length === 0 ? (
                  <div className="sched-empty">
                    Nessun mezzo live rilevato al momento per la linea {cityLineFilter} a {city.name}.
                  </div>
                ) : (
                  <ul className="sched-list">
                    {displayedVehicles.map((v) => {
                      const isSel = highlightedVehicleId === v.id;
                      const vt = v.vehicleType || 'bus';
                      const badgeBg = STOP_MODE_COLOR[vt] || '#1959ee';
                      return (
                        <li
                          key={v.id}
                          className={`sched-row${isSel ? ' is-selected' : ''}`}
                          onClick={() => {
                            setHighlightedVehicleId(v.id);
                            setFocusVehicleTs(Date.now());
                          }}
                        >
                          <span
                            className="sched-line-badge"
                            style={{ background: badgeBg, color: '#ffffff' }}
                          >
                            {cleanVehicleBadgeText(v.line, v.vehicleType, v.source)}
                          </span>
                          <div className="sched-row-main">
                            <div className="sched-row-dest">
                              {v.operator || `Linea ${cityLineFilter}`}
                            </div>
                            <div className="sched-row-meta">
                              <span>
                                {typeof v.speedKmh === 'number' && v.speedKmh > 0
                                  ? `${v.speedKmh} km/h`
                                  : 'In fermata / lento'}
                              </span>
                            </div>
                          </div>
                          <span className="text-[12.5px] font-semibold text-[#1959ee] shrink-0">
                            Vedi →
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : redirectingStation ? (
              <div className="p-5 motion-safe:animate-pulse" aria-label={`Caricamento ${redirectingStation}`}>
                <div className="mb-5 flex items-center justify-between gap-3">
                  <div className="space-y-2">
                    <div className="h-6 w-52 rounded bg-[#e5e7eb]" />
                    <div className="h-3.5 w-36 rounded bg-[#f1f5f9]" />
                  </div>
                  <div className="h-9 w-24 rounded-[10px] bg-[#e5e7eb]" />
                </div>
                <div className="space-y-3">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-4 border-t border-[#f1f5f9] pt-3"
                    >
                      <div className="flex items-center gap-3">
                        <div className="h-8 w-8 rounded-[8px] bg-[#e5e7eb]" />
                        <div className="h-6 w-16 rounded-[7px] bg-[#e5e7eb]" />
                        <div className="space-y-1.5">
                          <div className="h-4 w-44 rounded bg-[#e5e7eb]" />
                          <div className="h-3 w-28 rounded bg-[#f1f5f9]" />
                        </div>
                      </div>
                      <div className="space-y-1.5 text-right">
                        <div className="ml-auto h-4 w-12 rounded bg-[#e5e7eb]" />
                        <div className="ml-auto h-3 w-16 rounded bg-[#f1f5f9]" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : !selectedStop ? (
              <div>
                <div className="sched-board-head">
                  <div className="min-w-0">
                    <h2>Fermate principali · {city.name}</h2>
                    <div className="sched-board-sub">
                      <span>
                        {displayedVehicles.length} mezzi live in mappa · scegli una fermata o cerca una linea
                      </span>
                    </div>
                  </div>
                </div>
                {cityStopsLoading ? (
                  <div className="sched-empty">
                    <RefreshCw size={20} className="mx-auto mb-2 animate-spin text-[#1959ee]" />
                    Caricamento fermate di {city.name}…
                  </div>
                ) : cityStops.length === 0 ? (
                  <div className="sched-empty">
                    <MapPin size={28} className="mx-auto mb-3 text-[#1959ee]" />
                    <div className="font-semibold text-[#111111] text-[15px] mb-1">
                      Cerca una fermata a {city.name}
                    </div>
                    <p className="m-0">
                      Digita il nome o numero linea qui sopra, oppure premi &ldquo;Vicino a me&rdquo;.
                    </p>
                  </div>
                ) : (
                  <ul className="sched-list">
                    {cityStops.map((st) => (
                      <li
                        key={`${st.feedId}-${st.stopId}`}
                        className="sched-row"
                        onClick={() => selectStop(st)}
                      >
                        <StopIconBox st={st} />
                        <div className="sched-row-main">
                          <div className="sched-row-dest">{st.stopName}</div>
                          {st.twinCount && st.twinCount > 1 && (
                            <div className="sched-row-meta">
                              <span>{st.twinCount} banchine</span>
                            </div>
                          )}
                        </div>
                        <span className="text-[12.5px] font-semibold text-[#1959ee] shrink-0">
                          Vedi orari →
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <>
                <div className="sched-board-head">
                  <div className="min-w-0">
                    <h2>{arrivalsData?.stopName || selectedStop.stopName}</h2>
                    <div className="sched-board-sub">
                      <span>{displayedVehicles.length} mezzi live in mappa</span>
                      {arrivalsLoading && (
                        <span className="inline-flex items-center gap-1 text-[#1959ee]">
                          <RefreshCw size={12} className="animate-spin" />
                          Aggiornamento…
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        buildMapUrl({
                          center: {
                            lat: selectedStop.lat ?? city.lat,
                            lon: selectedStop.lon ?? city.lon,
                            zoom: 16,
                          },
                        }),
                      )
                    }
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[10px] border border-[#d6dae2] bg-white px-3 text-[12.5px] font-semibold text-[#111111] hover:border-[#1959ee] hover:text-[#1959ee] transition-colors cursor-pointer"
                  >
                    <span>Mappa full</span>
                    <ArrowUpRight size={14} />
                  </button>
                </div>

                {/* Direction / platform selector */}
                {platformTabs.length > 1 && (
                  <div className="sched-dir-section">
                    <div className="sched-dir-label">Direzione / Banchina</div>
                    <div className="sched-dir-grid">
                      <button
                        type="button"
                        className={`sched-dir-btn${platformFilter === 'ALL' ? ' is-active' : ''}`}
                        onClick={() => {
                          setPlatformFilter('ALL');
                          setLineFilter('ALL');
                        }}
                      >
                        <span>Tutte le direzioni</span>
                        <small>{platformTabs.length} banchine collegate</small>
                      </button>
                      {platformTabs.map((tab) => (
                        <button
                          key={tab.stopId}
                          type="button"
                          className={`sched-dir-btn${platformFilter === tab.stopId ? ' is-active' : ''}`}
                          onClick={() => {
                            setPlatformFilter(tab.stopId);
                            setLineFilter('ALL');
                          }}
                        >
                          <span>{tab.title}</span>
                          <small>{tab.subtitle}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Arrivi / Partenze switch (for stations with both) */}
                {(arrivalsData?.arrivals || []).some((a) => a.movement === 'arrival') && (
                  <div className="sched-lines-bar">
                    {(
                      [
                        ['ALL', 'Tutti'],
                        ['departure', 'Partenze'],
                        ['arrival', 'Arrivi'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`sched-line-filter${movementFilter === val ? ' is-active' : ''}`}
                        onClick={() => setMovementFilter(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Line filter chips */}
                {availableLines.length > 1 && (
                  <div className="sched-lines-bar">
                    <button
                      type="button"
                      className={`sched-line-filter${lineFilter === 'ALL' ? ' is-active' : ''}`}
                      onClick={() => setLineFilter('ALL')}
                    >
                      Tutte
                    </button>
                    {availableLines.map((ln) => (
                      <button
                        key={ln}
                        type="button"
                        className={`sched-line-filter${lineFilter === ln ? ' is-active' : ''}`}
                        onClick={() => setLineFilter(ln)}
                      >
                        {ln}
                      </button>
                    ))}
                  </div>
                )}

                {/* Arrivals list */}
                {arrivalsLoading && visibleArrivals.length === 0 ? (
                  <div className="sched-empty">Caricamento orari in tempo reale…</div>
                ) : visibleArrivals.length === 0 ? (
                  <div className="sched-empty">
                    Nessun passaggio imminente per questo filtro. Prova a selezionare
                    &ldquo;Tutte le direzioni&rdquo;.
                  </div>
                ) : (
                  <ul className="sched-list">
                    {(() => {
                      const slice = visibleArrivals.slice(0, 35);
                      const nowDate = new Date();
                      const endOfTodayMs = new Date(
                        nowDate.getFullYear(),
                        nowDate.getMonth(),
                        nowDate.getDate() + 1,
                      ).getTime();
                      const firstTomorrowIdx = slice.findIndex((item) => {
                        const ms = item.realTimeMs ?? item.scheduledTimeMs;
                        return typeof ms === 'number' && ms >= endOfTodayMs;
                      });
                      const dividerLabel =
                        movementFilter === 'arrival' ? 'Arrivi domani' : 'Partenze domani';

                      return slice.map((a, idx) => {
                        const showTomorrowDivider = firstTomorrowIdx >= 0 && idx === firstTomorrowIdx;

                      const vis = resolveTripLegVisual({
                        mode: 'transit',
                        vehicleType: a.vehicleType,
                        operator: a.operator,
                        line: a.line,
                        source: a.source,
                        fromLat: selectedStop.lat,
                        fromLon: selectedStop.lon,
                      });
                      const eta = formatEta(a.realTimeMs, a.scheduledTimeMs);
                      const delayMin =
                        typeof a.delaySec === 'number' ? Math.round(a.delaySec / 60) : 0;
                      const isDelayed = delayMin >= 2;
                      const isLive = Boolean(a.isLive) && !a.isCancelled;
                      const isSelectedVeh = Boolean(a.vehicleId && highlightedVehicleId === a.vehicleId);
                      const rowKey = `${a.tripId || a.line}-${a.stopId || ''}-${a.scheduledTimeMs || idx}`;
                      const Icon = getStopIcon(a.vehicleType);

                      return (
                        <Fragment key={rowKey}>
                          {showTomorrowDivider && (
                            <li
                              aria-label={dividerLabel}
                              className="flex items-center gap-3 bg-[#f8fafc] px-4 py-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#475569] border-y border-[#e2e8f0]"
                            >
                              <span>{dividerLabel}</span>
                              <span className="h-px flex-1 bg-[#cbd5e1]" />
                            </li>
                          )}
                        <li
                          className={`sched-row${a.isCancelled ? ' is-cancelled' : ''}${isSelectedVeh ? ' is-selected' : ''}`}
                          onClick={() => focusArrivalVehicle(a)}
                        >
                          <span className="sched-op-box">
                            {vis.logo?.iconUrl ? (
                              <img src={vis.logo.iconUrl} alt={vis.logo.label} />
                            ) : (
                              <Icon size={16} className="text-[#1959ee]" />
                            )}
                          </span>

                          <span
                            className="sched-line-badge"
                            style={{
                              background: vis.lineBg || '#1959ee',
                              color: vis.lineFg || '#ffffff',
                            }}
                          >
                            {a.line || vis.lineCode || '—'}
                          </span>

                          <div className="sched-row-main">
                            <div className="sched-row-dest">
                              {a.movement === 'arrival'
                                ? a.origin
                                  ? `Da ${a.origin}`
                                  : a.destination || 'Capolinea'
                                : a.destination
                                  ? `${a.destination}`
                                  : vis.logo?.label || 'In transito'}
                            </div>
                            <div className="sched-row-meta">
                              {a.stopCode && <span>Ferm. {a.stopCode}</span>}
                              {(() => {
                                const rawPlat =
                                  a.confirmedPlatform || a.scheduledPlatform || a.platformLabel;
                                if (!rawPlat) return null;
                                const cleanPlat = rawPlat.replace(/^bin\.?\s*/i, '').trim();
                                const confirmed =
                                  Boolean(a.confirmedPlatform) || a.isPlatformConfirmed === true;
                                return (
                                  <span>
                                    Bin. {cleanPlat}
                                    {a.vehicleType === 'train'
                                      ? confirmed
                                        ? ' ✓'
                                        : ' (prev.)'
                                      : ''}
                                  </span>
                                );
                              })()}
                              {a.operator && <span>{a.operator}</span>}
                            </div>
                          </div>

                          <div className="sched-row-eta">
                            <div
                              className={`sched-eta-main${
                                isDelayed ? ' is-delayed' : isLive ? ' is-live' : ''
                              }`}
                            >
                              {a.isCancelled ? 'Sopp.' : eta.main}
                            </div>
                            <div
                              className={`sched-eta-sub${
                                isDelayed ? ' is-delayed' : isLive ? ' is-live' : ''
                              }`}
                            >
                              {(isLive || isDelayed) && <span className="sched-dot" />}
                              <span>
                                {a.isCancelled
                                  ? 'Cancellato'
                                  : isDelayed
                                    ? `+${delayMin} min`
                                    : isLive
                                      ? `Live · ${eta.clock}`
                                      : eta.clock}
                              </span>
                            </div>
                          </div>
                        </li>
                        </Fragment>
                        );
                      });
                    })()}
                  </ul>
                )}
              </>
            )}
          </section>

          <aside className="sched-map-col">
            <Suspense fallback={<div className="sched-map-frame" />}>
              <SchedulesMap
                center={mapCenter}
                selectedStop={mapSelectedStop}
                siblingStops={arrivalsData?.siblingStops || []}
                activeStopFilterId={platformFilter}
                onSelectPlatform={(sid) => {
                  setPlatformFilter((prev) => (prev === sid ? 'ALL' : sid));
                  setLineFilter('ALL');
                }}
                onSelectMapStop={selectStop}
                onSelectVehicle={({ id, line }) => {
                  setHighlightedVehicleId(id);
                  if (line) {
                    if (selectedStop) {
                      setLineFilter(line);
                    } else {
                      const vMatch = cityVehiclesRef.current.find((v) => v.id === id);
                      setCityLineFilter(line);
                      if (vMatch?.source) setCityLineFeedId(vMatch.source);
                    }
                  }
                }}
                onSelectLine={(line) => {
                  if (selectedStop) {
                    setLineFilter((prev) =>
                      prev.toLowerCase() === line.toLowerCase() ? 'ALL' : line,
                    );
                  } else {
                    setCityLineFilter((prev) =>
                      prev && prev.toLowerCase() === line.toLowerCase() ? null : line,
                    );
                  }
                }}
                onClearSelection={() => {
                  setSelectedStop(null);
                  setCityLineFilter(null);
                  setCityLineFeedId(null);
                  setCityLineShapes([]);
                  setPlatformFilter('ALL');
                  setLineFilter('ALL');
                  setHighlightedVehicleId(null);
                }}
                onViewportChange={setViewportBbox}
                lineShapes={
                  selectedStop
                    ? lineFilter !== 'ALL'
                      ? (() => {
                          const filtered = (arrivalsData?.lineShapes || []).filter(
                            (ls) =>
                              cleanVehicleBadgeText(ls.line, ls.vehicleType, ls.feedId).toLowerCase() ===
                              cleanVehicleBadgeText(lineFilter).toLowerCase(),
                          );
                          if (filtered.length > 0) return filtered;
                          return fallbackSelectedLineShape ? [fallbackSelectedLineShape] : [];
                        })()
                      : arrivalsData?.lineShapes || []
                    : cityLineShapes
                }
                vehicles={displayedVehicles}
                highlightedVehicleId={highlightedVehicleId}
                focusVehicleTs={focusVehicleTs}
                hideStops={Boolean(cityLineFilter && !selectedStop)}
                fitLineKey={cityLineFilter && !selectedStop ? `${city.id}:${cityLineFilter}` : null}
              />
            </Suspense>
          </aside>
        </div>
      </main>
    </div>
  );
}
