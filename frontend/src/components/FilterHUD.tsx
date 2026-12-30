import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  Activity,
  AlertTriangle,
  Bike,
  Briefcase,
  CalendarClock,
  Camera,
  Clock,
  Compass,
  Fuel,
  HeartPulse,
  Home,
  Keyboard,
  Layers,
  LocateFixed,
  MapPin,
  Package,
  Plane,
  RotateCcw,
  Route,
  Search,
  SlidersHorizontal,
  SquareParking,
  Star,
  TrainFront,
  Trash2,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
} from '../config/theme';
import {
  isDuplicateStationPlace,
  scoreUnifiedSearchCandidate,
} from '../../../shared/utils/searchRanking';
import type { ConnectionStatus } from '../hooks/useLiveStream';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  AirportPin,
  EverydayEssentialsSubfilter,
  EverydayLayerKey,
  FavoriteItem,
  FuelStationRecord,
  LineSearchResult,
  MapStopPin,
  MapStyle,
  MicromobilityRecord,
  ParkingRecord,
  PlaceSearchResult,
  RegionPreset,
  StoreStats,
  TripPlannerPoint,
  UnifiedSearchResponse,
  VehicleRecord,
  VehicleTrackingMode,
  VehicleType,
  WebcamRecord,
} from '../types';
import { MetroLineBadge, resolveMetroLineVisual } from '../utils/metroIcons';
import { OperatorBadge, resolveOperatorLogo, resolveRoadmapColor } from '../utils/operatorLogos';
import { ItalianMetroBadge, VehicleGlyph } from '../utils/vehicleIcons';

const FEED_CITY_LABELS: Record<string, string> = {
  'torino-gtt': 'Torino',
  'torino-metro': 'Torino Metro',
  'genova-amt': 'Genova',
  'milano-atm': 'Milano',
  'milano-autoguidovie': 'Milano Autoguidovie',
  'roma-atac': 'Roma',
  'roma-metro': 'Roma Metro',
  'lazio-cotral': 'Cotral Lazio',
  'napoli-anm': 'Napoli',
  'bologna-tper': 'Bologna',
  'firenze-toscana': 'Toscana',
  'venezia-actv-terra': 'Venezia',
  'venezia-vaporetti': 'Vaporetti Venezia',
  'bari-amtab': 'Bari',
  'fvg-tplfvg': 'Friuli VG',
  'trentino-trasporti': 'Trentino',
  'altoadige-sta': 'Alto Adige',
  'veneto-busitalia': 'Veneto Busitalia',
  'verona-atv': 'Verona',
  'brescia-trasporti': 'Brescia',
  'arriva-italia': 'Arriva Italia',
  'parma-tep': 'Parma',
  'modena-seta': 'Modena',
  'reggio-seta': 'Reggio Emilia',
  'piacenza-seta': 'Piacenza',
  'romagna-start': 'Romagna',
  'catania-amts': 'Catania',
  'cagliari-ctm': 'Cagliari',
  'valledaosta-aosta': "Valle d'Aosta",
  'mantova-apam': 'Mantova',
  'cuneo-grandabus': 'Cuneo',
  'piemonte-giachino': 'Piemonte Sud',
  'marche-contram': 'Marche',
  'calabria-tpl': 'Calabria',
  'messina-atm': 'Messina',
  'puglia-miccolis': 'Puglia',
  'como-asf': 'Como',
  'europa-flixbus': 'FlixBus',
  'italia-trenitalia': 'Treni',
  'italia-italo': 'Italo',
  trenitalia: 'Treni',
  rfi: 'Stazione RFI',
  'helsinki-hsl': 'Helsinki',
  'boston-mbta': 'Boston',
  'boston-mbta-bus': 'Boston',
  'london-tfl': 'Londra',
};

function formatStopCityLabel(feedId?: string): string {
  if (!feedId) return 'Fermata';
  return FEED_CITY_LABELS[feedId] ?? feedId;
}

interface FilterHUDProps {
  status: ConnectionStatus;
  activeFilters: VehicleType[];
  onToggleFilter: (type: VehicleType) => void;
  onResetFilters: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  vehicles: VehicleRecord[];
  onSelectFromSearch: (vehicle: VehicleRecord) => void;
  onSelectStopFromSearch?: (stop: MapStopPin) => void;
  onSelectAirportFromSearch?: (airport: AirportPin) => void;
  onSelectFuelFromSearch?: (station: FuelStationRecord) => void;
  onSelectParkingFromSearch?: (parking: ParkingRecord) => void;
  onSelectLineFromSearch?: (line: LineSearchResult) => void;
  onSelectPlaceFromSearch?: (place: PlaceSearchResult) => void;
  onSelectMicromobilityFromSearch?: (item: MicromobilityRecord) => void;
  onSelectWebcamFromSearch?: (cam: WebcamRecord) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onOpenPlanner?: () => void;
  plannerOpen?: boolean;
  onOpenNearby?: () => void;
  nearbyOpen?: boolean;
  onOpenTimetable?: () => void;
  timetableOpen?: boolean;
  trackingMode?: VehicleTrackingMode;
  onChangeTrackingMode?: (mode: VehicleTrackingMode) => void;
  liveSimEnabled?: boolean;
  onToggleLiveSim?: () => void;
  favorites?: FavoriteItem[];
  recentSearches?: FavoriteItem[];
  homePlace?: TripPlannerPoint | null;
  workPlace?: TripPlannerPoint | null;
  onSelectFavorite?: (fav: FavoriteItem) => void;
  onSelectSavedPlace?: (point: TripPlannerPoint) => void;
  onClearRecentSearches?: () => void;
  onResetPreferences?: () => void;
  showFuel?: boolean;
  showParkings?: boolean;
  showMicromobility?: boolean;
  showWebcams?: boolean;
  fuelType?: string;
  fuelSelfOnly?: boolean;
  onToggleFuel?: () => void;
  onToggleParkings?: () => void;
  onToggleMicromobility?: () => void;
  onToggleWebcams?: () => void;
  onFuelTypeChange?: (fuelType: string) => void;
  onToggleFuelSelf?: () => void;
  onToggleFuelTypeChange?: never;
  everydayLayers?: EverydayLayerKey[];
  essentialsSubfilter?: EverydayEssentialsSubfilter;
  onToggleEverydayLayer?: (layer: EverydayLayerKey) => void;
  onEssentialsSubfilterChange?: (sub: EverydayEssentialsSubfilter) => void;
  viewportCenter?: { lat: number; lon: number };
  cameraAltitude?: number;
  stats: StoreStats;
  mapStyle: MapStyle;
  hasRightDrawer?: boolean;
  onMapStyleChange: (style: MapStyle) => void;
  onFlyToPreset: (preset: RegionPreset) => void;
  show3dModels?: boolean;
  showMapLabels?: boolean;
  onToggle3dModels?: () => void;
  onToggleMapLabels?: () => void;
  onLocateMe?: () => void;
  locatingUser?: boolean;
  onNavigateHome?: () => void;
  onNavigate?: (to: string) => void;
}

const MAP_STYLE_OPTIONS: Array<{ id: MapStyle; label: string }> = [
  { id: 'normal', label: 'Normale' },
  { id: 'satellite', label: 'Satellite' },
  { id: '3d', label: '3D' },
];

const SHORT_LABELS: Record<VehicleType, string> = {
  aircraft: 'Aerei',
  train: 'Treni',
  tram: 'Tram',
  metro: 'Metro',
  bus: 'Bus',
  ship: 'Navi',
};

type SearchTabId = 'all' | 'stops' | 'vehicles' | 'routes' | 'places' | 'parkings' | 'fuel' | 'more';

type UnifiedDropdownItem =
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'airport'; item: AirportPin }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'stop'; item: MapStopPin }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'route'; item: LineSearchResult }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'place'; item: PlaceSearchResult }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'vehicle'; item: VehicleRecord }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'parking'; item: ParkingRecord }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'fuel'; item: FuelStationRecord }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'micromobility'; item: MicromobilityRecord }
  | { key: string; group: Exclude<SearchTabId, 'all'>; kind: 'webcam'; item: WebcamRecord };

const SEARCH_TABS: Array<{ id: SearchTabId; label: string }> = [
  { id: 'all', label: 'Tutti' },
  { id: 'stops', label: 'Fermate' },
  { id: 'vehicles', label: 'Live' },
  { id: 'routes', label: 'Linee' },
  { id: 'places', label: 'Luoghi' },
  { id: 'parkings', label: 'Parcheggi' },
  { id: 'fuel', label: 'Benzina' },
  { id: 'more', label: 'Altro' },
];

function FilterHUDImpl({
  status,
  activeFilters,
  onToggleFilter,
  onResetFilters,
  search,
  onSearchChange,
  vehicles,
  onSelectFromSearch,
  onSelectStopFromSearch,
  onSelectAirportFromSearch,
  onSelectFuelFromSearch,
  onSelectParkingFromSearch,
  onSelectLineFromSearch,
  onSelectPlaceFromSearch,
  onSelectMicromobilityFromSearch,
  onSelectWebcamFromSearch,
  searchInputRef,
  onOpenPlanner,
  plannerOpen = false,
  onOpenNearby,
  nearbyOpen = false,
  onOpenTimetable,
  timetableOpen = false,
  trackingMode,
  onChangeTrackingMode,
  liveSimEnabled = false,
  onToggleLiveSim,
  favorites = [],
  recentSearches = [],
  homePlace,
  workPlace,
  onSelectFavorite,
  onSelectSavedPlace,
  onClearRecentSearches,
  onResetPreferences,
  showFuel = false,
  showParkings = true,
  showMicromobility = false,
  showWebcams = false,
  fuelType = 'Benzina',
  fuelSelfOnly = true,
  onToggleFuel,
  onToggleParkings,
  onToggleMicromobility,
  onToggleWebcams,
  onFuelTypeChange,
  onToggleFuelSelf,
  everydayLayers = [],
  essentialsSubfilter = 'all',
  onToggleEverydayLayer,
  onEssentialsSubfilterChange,
  viewportCenter,
  cameraAltitude: _cameraAltitude = 0,
  stats,
  mapStyle,
  hasRightDrawer = false,
  onMapStyleChange,
  onFlyToPreset: _onFlyToPreset,
  show3dModels = true,
  showMapLabels = true,
  onToggle3dModels,
  onToggleMapLabels,
  onLocateMe,
  locatingUser = false,
  onNavigateHome,
  onNavigate,
}: FilterHUDProps) {
  const [searchResults, setSearchResults] = useState<UnifiedSearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchTab, setSearchTab] = useState<SearchTabId>('all');
  const [activeResultIdx, setActiveResultIdx] = useState(0);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [filtersModalOpen, setFiltersModalOpen] = useState(false);
  const [liveSimInfoOpen, setLiveSimInfoOpen] = useState(false);

  useEffect(() => {
    if (!liveSimInfoOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLiveSimInfoOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [liveSimInfoOpen]);

  const localInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = searchInputRef ?? localInputRef;
  const searchBoxContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (
        searchBoxContainerRef.current &&
        !searchBoxContainerRef.current.contains(e.target as Node)
      ) {
        setSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setSearchResults(null);
      setSearchLoading(false);
      setActiveResultIdx(0);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q, limit: '8' });
        if (viewportCenter) {
          params.set('lat', String(viewportCenter.lat));
          params.set('lon', String(viewportCenter.lon));
        }
        const res = await fetch(`${API_HTTP_BASE}/api/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && res.ok) {
          const json = (await res.json()) as UnifiedSearchResponse;
          setSearchResults(json);
          setActiveResultIdx(0);
        }
      } catch {
        // Ignore abort / transient errors
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 170);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [search, viewportCenter?.lat, viewportCenter?.lon]);

  const mergedItems = useMemo<UnifiedDropdownItem[]>(() => {
    const q = search.trim().toLowerCase();
    if (q.length < 2) return [];
    const items: UnifiedDropdownItem[] = [];
    const res = searchResults;

    const isExplicitLineQuery =
      /^(?:linea|line|bus|tram|metro|rv|fr|fa|fb|ic|icn|ec|sfm|ter|tgv|av|m\d+)\b/i.test(q) ||
      /^\d{1,3}[a-z]?$/i.test(q);

    const stopTypeRank = (vType?: VehicleType): number =>
      vType === 'train' ? 0 : vType === 'metro' ? 1 : vType === 'tram' ? 2 : 3;

    const sortedStops = [...(res?.stops ?? [])].sort((a, b) => {
      const ra = stopTypeRank(a.vehicleType);
      const rb = stopTypeRank(b.vehicleType);
      return ra - rb;
    });

    if (res) {
      if (isExplicitLineQuery) {
        for (const ap of res.airports ?? []) {
          items.push({ key: `ap-${ap.iata}`, group: 'places', kind: 'airport', item: ap });
        }
        for (const rt of res.routes ?? []) {
          items.push({ key: `rt-${rt.feedId}-${rt.routeId}`, group: 'routes', kind: 'route', item: rt });
        }
        for (const st of sortedStops) {
          items.push({ key: `st-${st.feedId}-${st.stopId}`, group: 'stops', kind: 'stop', item: st });
        }
      } else {
        const rankedEntries: Array<{ entry: UnifiedDropdownItem; score: number }> = [];
        sortedStops.forEach((st, idx) => {
          rankedEntries.push({
            entry: { key: `st-${st.feedId}-${st.stopId}`, group: 'stops', kind: 'stop', item: st },
            score: scoreUnifiedSearchCandidate(q, {
              kind: 'stop',
              name: st.stopName,
              subtitle: [st.city || formatStopCityLabel(st.feedId), st.operator, st.desc]
                .filter(Boolean)
                .join(' · '),
              vehicleType: st.vehicleType,
              originalIndex: idx,
            }),
          });
        });
        (res.airports ?? []).forEach((ap, idx) => {
          rankedEntries.push({
            entry: { key: `ap-${ap.iata}`, group: 'places', kind: 'airport', item: ap },
            score: scoreUnifiedSearchCandidate(q, {
              kind: 'airport',
              name: ap.name,
              subtitle: `Aeroporto ${ap.iata || ap.icao || ''}`,
              originalIndex: idx,
            }),
          });
        });
        (res.places ?? []).forEach((pl, idx) => {
          if (isDuplicateStationPlace(pl, sortedStops)) return;
          rankedEntries.push({
            entry: { key: `pl-${pl.id}`, group: 'places', kind: 'place', item: pl },
            score: scoreUnifiedSearchCandidate(q, {
              kind: 'place',
              name: pl.name,
              subtitle: pl.subtitle,
              placeKind: pl.kind,
              originalIndex: idx,
            }),
          });
        });
        rankedEntries.sort((a, b) => b.score - a.score);
        for (const r of rankedEntries) items.push(r.entry);
        for (const rt of res.routes ?? []) {
          items.push({ key: `rt-${rt.feedId}-${rt.routeId}`, group: 'routes', kind: 'route', item: rt });
        }
      }
    }

    // Merge server vehicles + viewport local matches without duplicates
    const seenVehicleIds = new Set<string>();
    for (const v of res?.vehicles ?? []) {
      seenVehicleIds.add(v.id);
      items.push({ key: `veh-${v.id}`, group: 'vehicles', kind: 'vehicle', item: v });
    }
    for (const v of vehicles) {
      if (seenVehicleIds.size >= 8) break;
      if (seenVehicleIds.has(v.id)) continue;
      if (
        v.callsign.toLowerCase().includes(q) ||
        (v.meta?.routeId ?? '').toLowerCase().includes(q) ||
        (v.meta?.destination ?? '').toLowerCase().includes(q)
      ) {
        seenVehicleIds.add(v.id);
        items.push({ key: `veh-${v.id}`, group: 'vehicles', kind: 'vehicle', item: v });
      }
    }

    if (res) {
      for (const pk of res.parkings ?? []) {
        items.push({ key: `pk-${pk.id}`, group: 'parkings', kind: 'parking', item: pk });
      }
      for (const fs of res.fuelStations ?? []) {
        items.push({ key: `fs-${fs.id}`, group: 'fuel', kind: 'fuel', item: fs });
      }
      if (isExplicitLineQuery) {
        for (const pl of res.places ?? []) {
          items.push({ key: `pl-${pl.id}`, group: 'places', kind: 'place', item: pl });
        }
      }
      for (const mm of res.micromobility ?? []) {
        items.push({ key: `mm-${mm.id}`, group: 'more', kind: 'micromobility', item: mm });
      }
      for (const wc of res.webcams ?? []) {
        items.push({ key: `wc-${wc.id}`, group: 'more', kind: 'webcam', item: wc });
      }
    }
    return items;
  }, [search, searchResults, vehicles]);

  const tabCounts = useMemo(() => {
    const counts: Record<SearchTabId, number> = {
      all: mergedItems.length,
      stops: 0,
      vehicles: 0,
      routes: 0,
      places: 0,
      parkings: 0,
      fuel: 0,
      more: 0,
    };
    for (const item of mergedItems) {
      counts[item.group] += 1;
    }
    return counts;
  }, [mergedItems]);

  const visibleItems = useMemo(() => {
    if (searchTab === 'all') return mergedItems;
    return mergedItems.filter((item) => item.group === searchTab);
  }, [mergedItems, searchTab]);

  const triggerItem = (entry: UnifiedDropdownItem) => {
    setSearchFocused(false);
    switch (entry.kind) {
      case 'airport':
        onSelectAirportFromSearch?.(entry.item);
        break;
      case 'stop':
        onSelectStopFromSearch?.(entry.item);
        break;
      case 'route':
        onSelectLineFromSearch?.(entry.item);
        break;
      case 'place':
        onSelectPlaceFromSearch?.(entry.item);
        break;
      case 'vehicle':
        onSelectFromSearch(entry.item);
        break;
      case 'parking':
        onSelectParkingFromSearch?.(entry.item);
        break;
      case 'fuel':
        onSelectFuelFromSearch?.(entry.item);
        break;
      case 'micromobility':
        onSelectMicromobilityFromSearch?.(entry.item);
        break;
      case 'webcam':
        onSelectWebcamFromSearch?.(entry.item);
        break;
    }
  };

  const totalActiveLayers =
    activeFilters.length +
    (showFuel ? 1 : 0) +
    (showParkings ? 1 : 0) +
    (showMicromobility ? 1 : 0) +
    (showWebcams ? 1 : 0) +
    everydayLayers.length;

  const primaryTabs = useMemo(
    () =>
      [
        onOpenPlanner
          ? {
              id: 'planner',
              label: 'Percorsi',
              icon: Route,
              active: Boolean(plannerOpen),
              onClick: onOpenPlanner,
              title: 'Pianifica percorso (Tasto P)',
            }
          : null,
        onOpenNearby
          ? {
              id: 'nearby',
              label: 'Vicino',
              icon: Compass,
              active: Boolean(nearbyOpen),
              onClick: onOpenNearby,
              title: 'Vicino a te (Tasto N)',
            }
          : null,
        onOpenTimetable
          ? {
              id: 'timetable',
              label: 'Orari',
              icon: CalendarClock,
              active: Boolean(timetableOpen),
              onClick: onOpenTimetable,
              title: 'Orari completi linee (Tasto O)',
            }
          : null,
      ].filter((x): x is NonNullable<typeof x> => x !== null),
    [onOpenPlanner, onOpenNearby, onOpenTimetable, plannerOpen, nearbyOpen, timetableOpen],
  );

  const activePrimaryIndex = primaryTabs.findIndex((t) => t.active);
  const activeMapStyleIndex = Math.max(
    0,
    MAP_STYLE_OPTIONS.findIndex((o) => o.id === mapStyle),
  );

  const mobileDockTabs = useMemo(() => {
    const mapOptionActive = optionsOpen;
    const anyPanelActive = Boolean(plannerOpen || nearbyOpen || timetableOpen);
    const tabs = [
      onNavigateHome
        ? {
            id: 'home',
            label: 'Home',
            icon: Home,
            active: false,
            onClick: () => {
              setOptionsOpen(false);
              onNavigateHome();
            },
            title: 'Torna alla home',
          }
        : null,
      {
        id: 'map-options',
        label: 'Mappa',
        icon: SlidersHorizontal,
        active: mapOptionActive || !anyPanelActive,
        onClick: () => setOptionsOpen((prev) => !prev),
        title: 'Opzioni mappa',
      },
      onOpenPlanner
        ? {
            id: 'planner',
            label: 'Percorsi',
            icon: Route,
            active: !mapOptionActive && Boolean(plannerOpen),
            onClick: () => {
              setOptionsOpen(false);
              onOpenPlanner();
            },
            title: 'Pianifica percorso (Tasto P)',
          }
        : null,
      onNavigate
        ? {
            id: 'stations',
            label: 'Stazioni',
            icon: TrainFront,
            active: false,
            onClick: () => {
              setOptionsOpen(false);
              onNavigate('/stazione');
            },
            title: 'Tabellone Stazioni RFI',
          }
        : onOpenNearby
          ? {
              id: 'nearby',
              label: 'Vicino',
              icon: Compass,
              active: !mapOptionActive && Boolean(nearbyOpen),
              onClick: () => {
                setOptionsOpen(false);
                onOpenNearby();
              },
              title: 'Vicino a te (Tasto N)',
            }
          : null,
      onOpenTimetable
        ? {
            id: 'timetable',
            label: 'Orari',
            icon: CalendarClock,
            active: !mapOptionActive && Boolean(timetableOpen),
            onClick: () => {
              setOptionsOpen(false);
              onOpenTimetable();
            },
            title: 'Orari completi linee (Tasto O)',
          }
        : null,
    ].filter((x): x is NonNullable<typeof x> => x !== null);
    return tabs;
  }, [
    onNavigateHome,
    onNavigate,
    onOpenPlanner,
    onOpenNearby,
    onOpenTimetable,
    plannerOpen,
    nearbyOpen,
    timetableOpen,
    optionsOpen,
  ]);
  const activeMobileDockIndex = mobileDockTabs.findIndex((t) => t.active);

  useEffect(() => {
    if (!filtersModalOpen && !optionsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFiltersModalOpen(false);
        setOptionsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtersModalOpen, optionsOpen]);

  return (
    <>
      {/* Top-Left Apple Liquid Glass Command Strip */}
      <div
        className={`pointer-events-none fixed top-[max(0.75rem,env(safe-area-inset-top))] left-3 right-3 ${
          searchFocused ? 'z-40' : 'z-20'
        } flex flex-col gap-2 md:right-auto md:top-3.5 md:left-4 md:max-w-[calc(100vw-2rem)]`}
      >
        <div className="flex flex-wrap items-center gap-1.5 md:flex-nowrap md:gap-2">
          {onNavigateHome && (
            <button
              type="button"
              onClick={onNavigateHome}
              title="Torna alla home"
              aria-label="Torna alla home"
              className="pointer-events-auto liquid-glass-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#636366] transition hover:text-[#1D1D1F] md:h-9 md:w-9 cursor-pointer"
            >
              <Home className="h-4 w-4 md:h-3.5 md:w-3.5" />
            </button>
          )}
          {/* Search Bar + Floating Dropdown */}
          <div ref={searchBoxContainerRef} className="pointer-events-auto relative flex-1 md:flex-none">
            <div className="liquid-glass-pill relative z-40 flex h-10 w-full items-center rounded-full transition focus-within:ring-2 focus-within:ring-[#007AFF]/45 md:h-9 md:w-[272px]">
              <Search className="ml-3.5 h-4 w-4 shrink-0 text-[#636366] md:ml-3 md:h-3.5 md:w-3.5" />
              <input
                ref={inputRef}
                type="text"
                value={search}
                onFocus={() => setSearchFocused(true)}
                onChange={(e) => {
                  onSearchChange(e.target.value);
                  setSearchFocused(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' && visibleItems.length > 0) {
                    e.preventDefault();
                    setActiveResultIdx((idx) => (idx + 1) % visibleItems.length);
                  } else if (e.key === 'ArrowUp' && visibleItems.length > 0) {
                    e.preventDefault();
                    setActiveResultIdx((idx) => (idx - 1 + visibleItems.length) % visibleItems.length);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    if (visibleItems[activeResultIdx]) {
                      triggerItem(visibleItems[activeResultIdx]);
                      return;
                    }
                    const qNow = search.trim();
                    if (qNow.length >= 2) {
                      setSearchLoading(true);
                      const params = new URLSearchParams({ q: qNow, limit: '8' });
                      if (viewportCenter) {
                        params.set('lat', String(viewportCenter.lat));
                        params.set('lon', String(viewportCenter.lon));
                      }
                      fetch(`${API_HTTP_BASE}/api/search?${params.toString()}`)
                        .then((r) => (r.ok ? (r.json() as Promise<UnifiedSearchResponse>) : null))
                        .then((json) => {
                          if (!json) return;
                          setSearchResults(json);
                          const firstPlace = json.places?.[0];
                          const firstStop = json.stops?.[0];
                          const firstRoute = json.routes?.[0];
                          const firstVeh = json.vehicles?.[0];
                          if (firstPlace) {
                            setSearchFocused(false);
                            onSelectPlaceFromSearch?.(firstPlace);
                          } else if (firstStop) {
                            setSearchFocused(false);
                            onSelectStopFromSearch?.(firstStop);
                          } else if (firstRoute) {
                            setSearchFocused(false);
                            onSelectLineFromSearch?.(firstRoute);
                          } else if (firstVeh) {
                            setSearchFocused(false);
                            onSelectFromSearch(firstVeh);
                          }
                        })
                        .catch(() => {
                          // ignore transient search errors
                        })
                        .finally(() => setSearchLoading(false));
                    }
                  } else if (e.key === 'Escape') {
                    setSearchFocused(false);
                    if (search) onSearchChange('');
                    inputRef.current?.blur();
                  }
                }}
                placeholder="Cerca fermate, linee, vie, negozi..."
                className="w-full bg-transparent py-2 pr-2 pl-2 text-[15px] text-[#14171C] placeholder-[#8E96A4] outline-none md:text-xs"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => {
                    onSearchChange('');
                    setSearchTab('all');
                    inputRef.current?.focus();
                  }}
                  className="mr-2 rounded-lg p-1 text-[#5C6573] hover:bg-[#F7F8FA] hover:text-[#14171C] cursor-pointer"
                  aria-label="Cancella ricerca"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <div
                  className="mr-3 flex shrink-0 items-center gap-1.5 text-[11px] text-[#5C6573]"
                  title={`${stats.total.toLocaleString('it-IT')} mezzi attivi totali`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      status === 'connected' ? 'bg-[#15803D]' : 'bg-[#B45309] animate-pulse'
                    }`}
                  />
                  <span className="tnum text-[11px] font-medium text-[#14171C]">
                    {vehicles.length.toLocaleString('it-IT')}
                  </span>
                </div>
              )}
            </div>

            {searchFocused && (
              <div
                className="fixed inset-0 z-30 bg-black/15 md:hidden"
                onClick={() => setSearchFocused(false)}
                aria-hidden="true"
              />
            )}

            {/* Empty-focus Quick Access Panel */}
            {searchFocused && !search.trim() && (
              <div className="liquid-glass-sheet fixed inset-x-3 top-[calc(max(0.75rem,env(safe-area-inset-top))+3.25rem)] z-40 max-h-[68dvh] overflow-y-auto drawer-scroll rounded-[22px] border p-3.5 shadow-2xl md:absolute md:inset-x-auto md:top-full md:left-0 md:mt-2 md:w-[390px] md:max-h-[60vh]">
                <div className="mb-2.5 flex items-center justify-between md:hidden">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                    Accesso rapido
                  </span>
                  <button
                    type="button"
                    onClick={() => setSearchFocused(false)}
                    aria-label="Chiudi pannello ricerca"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {(homePlace || workPlace) && (
                  <div className="mb-3 flex flex-wrap gap-2">
                    {homePlace && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onSelectSavedPlace?.(homePlace);
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/75 px-3 py-1 text-xs font-medium text-[#1D1D1F] hover:bg-white cursor-pointer"
                      >
                        <Home className="h-3.5 w-3.5 text-[#15803D]" />
                        Casa
                      </button>
                    )}
                    {workPlace && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onSelectSavedPlace?.(workPlace);
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/75 px-3 py-1 text-xs font-medium text-[#1D1D1F] hover:bg-white cursor-pointer"
                      >
                        <Briefcase className="h-3.5 w-3.5 text-[#007AFF]" />
                        Lavoro
                      </button>
                    )}
                  </div>
                )}

                {favorites.length > 0 && (
                  <div className="mb-3">
                    <div className="px-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                      Preferiti ({favorites.length})
                    </div>
                    <div className="mt-1.5 divide-y divide-black/[0.06]">
                      {favorites.slice(0, 5).map((fav) => (
                        <button
                          key={fav.id}
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            onSelectFavorite?.(fav);
                          }}
                          className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2 py-2 text-left transition hover:bg-white/60 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-500" />
                            <span className="truncate text-[13px] font-medium text-[#1D1D1F]">
                              {fav.title}
                            </span>
                          </div>
                          {fav.subtitle && (
                            <span className="shrink-0 text-[11px] text-[#636366] truncate max-w-[105px]">
                              {fav.subtitle}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {recentSearches.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between px-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                        Recenti
                      </span>
                      {onClearRecentSearches && (
                        <button
                          type="button"
                          onClick={onClearRecentSearches}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#636366] hover:text-[#1D1D1F] cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          Cancella
                        </button>
                      )}
                    </div>
                    <div className="mt-1.5 divide-y divide-black/[0.06]">
                      {recentSearches.slice(0, 5).map((rec) => (
                        <button
                          key={rec.id}
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            onSelectFavorite?.(rec);
                          }}
                          className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2 py-2 text-left transition hover:bg-white/60 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Clock className="h-3.5 w-3.5 shrink-0 text-[#8E8E93]" />
                            <span className="truncate text-[13px] text-[#1D1D1F]">{rec.title}</span>
                          </div>
                          {rec.subtitle && (
                            <span className="shrink-0 text-[11px] text-[#636366] truncate max-w-[105px]">
                              {rec.subtitle}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {favorites.length === 0 && recentSearches.length === 0 && !homePlace && !workPlace && (
                  <p className="px-1 text-xs leading-relaxed text-[#636366]">
                    Digita almeno 2 caratteri per cercare negozi, locali, fermate, linee, targhe, parcheggi o indirizzi.
                  </p>
                )}
              </div>
            )}

            {/* Unified Multi-Category Search Dropdown */}
            {searchFocused && search.trim().length >= 2 && (
              <div className="liquid-glass-sheet fixed inset-x-3 top-[calc(max(0.75rem,env(safe-area-inset-top))+3.25rem)] z-40 flex max-h-[68dvh] flex-col overflow-hidden rounded-[22px] border shadow-2xl md:absolute md:inset-x-auto md:top-full md:left-0 md:mt-2 md:w-[390px] md:max-h-[60vh]">
                <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] bg-white/45 px-3.5 py-2 md:hidden">
                  <span className="text-[11.5px] font-semibold text-[#5C6573] tnum">
                    {searchLoading && visibleItems.length === 0
                      ? 'Ricerca in corso…'
                      : `${visibleItems.length} risultati`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSearchFocused(false)}
                    aria-label="Chiudi risultati ricerca"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {searchLoading && visibleItems.length > 0 && (
                  <div className="h-0.5 w-full shrink-0 overflow-hidden bg-black/[0.04]">
                    <div className="h-full w-2/5 animate-pulse rounded-full bg-[#007AFF]/70" />
                  </div>
                )}

                <div className="flex shrink-0 items-center gap-1 overflow-x-auto no-scrollbar border-b border-black/[0.06] bg-black/[0.03] px-2.5 py-2">
                  {SEARCH_TABS.map((tab) => {
                    const count = tabCounts[tab.id];
                    if (tab.id !== 'all' && count === 0) return null;
                    const active = searchTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setSearchTab(tab.id);
                          setActiveResultIdx(0);
                        }}
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[#1D1D1F] text-white'
                            : 'text-[#636366] hover:bg-white/80 hover:text-[#1D1D1F]'
                        }`}
                      >
                        {tab.label} <span className="tnum opacity-75">({count})</span>
                      </button>
                    );
                  })}
                </div>

                <div className="overflow-y-auto drawer-scroll divide-y divide-black/[0.06]">
                  {searchLoading && visibleItems.length === 0 && (
                    <div className="divide-y divide-black/[0.05]">
                      {[0, 1, 2].map((sk) => (
                        <div key={sk} className="flex min-h-[52px] items-center gap-3 px-3.5 py-2.5 animate-pulse">
                          <div className="h-8 w-8 shrink-0 rounded-xl bg-black/[0.08]" />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="h-3 w-3/5 rounded-full bg-black/[0.09]" />
                            <div className="h-2.5 w-2/5 rounded-full bg-black/[0.06]" />
                          </div>
                          <div className="h-5 w-14 shrink-0 rounded-full bg-black/[0.07]" />
                        </div>
                      ))}
                    </div>
                  )}

                  {!searchLoading && visibleItems.length === 0 && (
                    <div className="px-4 py-6 text-center text-xs text-[#636366]">
                      Nessun risultato per «{search.trim()}».
                    </div>
                  )}

                  {visibleItems.map((entry, idx) => {
                    const isHighlighted = idx === activeResultIdx;
                    const rowCls = `flex w-full min-h-[48px] items-center justify-between gap-2.5 px-3.5 py-2.5 text-left transition cursor-pointer ${
                      isHighlighted ? 'bg-white/80' : 'hover:bg-white/60'
                    }`;

                    if (entry.kind === 'airport') {
                      const ap = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/12 text-[#E11D48]">
                              <Plane className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">{ap.name}</div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">Aeroporto</div>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-rose-500/10 px-2 py-0.5 tnum text-[11px] font-semibold text-[#E11D48]">
                            {ap.iata}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'route') {
                      const rt = entry.item;
                      const metroVis =
                        rt.vehicleType === 'metro'
                          ? resolveMetroLineVisual({
                              line: rt.line,
                              vehicleType: 'metro',
                              operator: rt.operator,
                              feedId: rt.feedId,
                              city: rt.city,
                            })
                          : null;
                      const lineColor = resolveRoadmapColor({
                        vehicleType: rt.vehicleType,
                        operator: rt.operator,
                        line: rt.line,
                        feedId: rt.feedId,
                        city: rt.city,
                      });
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-black/[0.04]">
                              {metroVis ? (
                                <MetroLineBadge visual={metroVis} size="xs" />
                              ) : (
                                <span
                                  className="inline-flex min-w-[24px] items-center justify-center rounded-md px-1 py-0.5 text-[10.5px] font-bold border border-black/10"
                                  style={{ backgroundColor: lineColor.hex, color: lineColor.fgHex }}
                                >
                                  {rt.line}
                                </span>
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">
                                {rt.longName || `${rt.operator} ${rt.line}`}
                              </div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">
                                {[rt.operator, rt.city].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 tnum text-[11px] font-semibold ${
                              rt.liveCount > 0
                                ? 'bg-emerald-500/12 text-[#15803D]'
                                : 'bg-black/[0.06] text-[#5C6573]'
                            }`}
                          >
                            {rt.liveCount > 0 ? `${rt.liveCount} live` : rt.city}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'stop') {
                      const s = entry.item;
                      const isItalianMetro =
                        s.vehicleType === 'metro' &&
                        s.lat >= 36.4 &&
                        s.lat <= 47.2 &&
                        s.lon >= 6.5 &&
                        s.lon <= 18.8;
                      const stopTitle =
                        (s.twinCount ?? 1) > 1
                          ? s.stopName.replace(/^(?:Fermata|Stop|Palina)\s+\d+\s*[-–:]?\s*/i, '') || s.stopName
                          : s.stopName;
                      const modeTag =
                        s.vehicleType === 'train'
                          ? 'Stazione'
                          : s.vehicleType === 'metro'
                            ? 'Metro'
                            : s.vehicleType === 'tram'
                              ? 'Tram'
                              : 'Bus';
                      const cityMeta = s.city || formatStopCityLabel(s.feedId);
                      const subtitleParts = [
                        cityMeta,
                        (s.twinCount ?? 1) > 1
                          ? `${s.twinCount} fermate`
                          : s.stopCode
                            ? `#${s.stopCode}`
                            : null,
                      ].filter(Boolean);
                      const stopHex = CATEGORY_THEMES[s.vehicleType || 'bus']?.hex || '#EA580C';
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            {isItalianMetro ? (
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-red-500/10">
                                <ItalianMetroBadge className="h-4.5 w-4.5 shrink-0" />
                              </span>
                            ) : s.vehicleType ? (
                              <span
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                                style={{ backgroundColor: `${stopHex}18`, color: stopHex }}
                              >
                                <VehicleGlyph type={s.vehicleType} className="h-4 w-4" />
                              </span>
                            ) : (
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/12 text-[#EA580C]">
                                <MapPin className="h-4 w-4" />
                              </span>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">
                                {stopTitle}
                              </div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">
                                {subtitleParts.join(' · ') || 'Fermata'}
                              </div>
                            </div>
                          </div>
                          <span
                            className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                            style={{ backgroundColor: `${stopHex}14`, color: stopHex }}
                          >
                            {modeTag}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'place') {
                      const pl = entry.item;
                      const kindText =
                        pl.kind === 'address'
                          ? 'Indirizzo'
                          : pl.kind === 'coordinate'
                            ? 'Coordinate'
                            : pl.kind === 'city'
                              ? 'Città'
                              : pl.kind === 'poi'
                                ? 'Luogo'
                                : 'Posizione';
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-500/12 text-[#007AFF]">
                              <MapPin className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">{pl.name}</div>
                              {pl.subtitle && (
                                <div className="truncate text-[11.5px] text-[#5C6573]">{pl.subtitle}</div>
                              )}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-[#1D4ED8]">
                            {kindText}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'fuel') {
                      const st = entry.item;
                      const best =
                        st.prices.find((p) =>
                          p.fuel.toLowerCase().includes((fuelType || 'benzina').toLowerCase()),
                        ) ?? st.prices[0];
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-[#B45309]">
                              <Fuel className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">
                                {st.brand || st.name}
                              </div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">
                                {[st.city, st.address || st.name].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          </div>
                          {best && (
                            <span className="shrink-0 rounded-full bg-amber-500/12 px-2 py-0.5 tnum text-[11px] font-semibold text-[#B45309]">
                              {best.price.toFixed(3)} €
                            </span>
                          )}
                        </button>
                      );
                    }

                    if (entry.kind === 'parking') {
                      const pk = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-[#1D4ED8]">
                              <SquareParking className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">{pk.name}</div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">
                                {[pk.city, 'Parcheggio'].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          </div>
                          {pk.freeSpots !== null && (
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 tnum text-[11px] font-semibold ${
                                pk.availability === 'full'
                                  ? 'bg-red-500/12 text-[#DC2626]'
                                  : pk.availability === 'low'
                                    ? 'bg-amber-500/12 text-[#B45309]'
                                    : 'bg-emerald-500/12 text-[#15803D]'
                              }`}
                            >
                              {pk.freeSpots} liberi
                            </span>
                          )}
                        </button>
                      );
                    }

                    if (entry.kind === 'micromobility') {
                      const mm = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-[#15803D]">
                              <Bike className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">
                                {mm.name || mm.operator}
                              </div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">
                                {[mm.operator, mm.city].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-emerald-500/12 px-2 py-0.5 tnum text-[11px] font-semibold text-[#15803D]">
                            {mm.batteryPct !== null ? `${mm.batteryPct}%` : mm.city}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'webcam') {
                      const wc = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-[#0284C7]">
                              <Camera className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#14171C]">{wc.title}</div>
                              <div className="truncate text-[11.5px] text-[#5C6573]">
                                {[wc.city, 'Webcam'].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-sky-500/10 px-2 py-0.5 text-[11px] font-semibold text-[#0284C7]">
                            Live
                          </span>
                        </button>
                      );
                    }

                    const v = entry.item;
                    const opLogo = resolveOperatorLogo({
                      vehicleType: v.type,
                      operator: v.meta?.operator,
                      callsign: v.callsign,
                      line: v.meta?.routeId,
                      routeId: v.meta?.rawRouteId,
                      source: v.meta?.source,
                    });
                    const vehHex = CATEGORY_THEMES[v.type]?.hex || '#007AFF';
                    return (
                      <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {opLogo ? (
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-black/[0.04]">
                              <OperatorBadge info={opLogo} size="xs" />
                            </span>
                          ) : (
                            <span
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                              style={{ backgroundColor: `${vehHex}16`, color: vehHex }}
                            >
                              <VehicleGlyph
                                type={v.type}
                                isHelicopter={v.meta?.isHelicopter}
                                className="h-4 w-4"
                              />
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-semibold text-[#14171C]">{v.callsign}</div>
                            <div className="truncate text-[11.5px] text-[#5C6573]">
                              {[v.meta?.operator, v.meta?.city].filter(Boolean).join(' · ') || SHORT_LABELS[v.type]}
                            </div>
                          </div>
                        </div>
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                          style={{ backgroundColor: `${vehHex}14`, color: vehHex }}
                        >
                          {SHORT_LABELS[v.type]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Single Unified Button for Vehicle & Layer Filters Modal */}
          <button
            type="button"
            onClick={() => {
              setOptionsOpen(false);
              setSearchFocused(false);
              setFiltersModalOpen((prev) => !prev);
            }}
            aria-expanded={filtersModalOpen}
            aria-haspopup="dialog"
            aria-label="Filtra mezzi e livelli sulla mappa"
            title="Mezzi e livelli"
            className={`liquid-glass-pill pointer-events-auto inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition active:scale-95 cursor-pointer md:h-9 md:px-3 md:text-[12px] ${
              filtersModalOpen
                ? '!bg-[#007AFF] !text-white !border-[#007AFF]'
                : 'text-[#1D1D1F] hover:bg-white/90'
            }`}
          >
            <Layers className="h-4 w-4 shrink-0 md:h-3.5 md:w-3.5" />
            <span className="hidden sm:inline">Mezzi</span>
            <span
              className={`inline-flex items-center justify-center rounded-full px-1.5 py-0.5 tnum text-[10.5px] font-semibold leading-none ${
                filtersModalOpen
                  ? 'bg-white/25 text-white'
                  : 'bg-black/[0.07] text-[#1D1D1F]'
              }`}
            >
              {totalActiveLayers}
            </span>
          </button>

          {/* Primary Action Segmented Control (Desktop) — Smooth Sliding Pill */}
          {primaryTabs.length > 0 && (
            <div
              className="liquid-glass-pill pointer-events-auto relative hidden h-9 items-center rounded-full p-0.5 md:inline-grid"
              style={{
                gridTemplateColumns: `repeat(${primaryTabs.length}, minmax(0, 1fr))`,
              }}
            >
              <span
                aria-hidden="true"
                className={`liquid-glass-active-seg pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 rounded-full transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  activePrimaryIndex >= 0 ? 'opacity-100 scale-100' : 'opacity-0 scale-95'
                }`}
                style={{
                  width: `calc((100% - 0.25rem) / ${primaryTabs.length})`,
                  transform: `translateX(${Math.max(0, activePrimaryIndex) * 100}%)`,
                }}
              />
              {primaryTabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={tab.onClick}
                    aria-pressed={tab.active}
                    title={tab.title}
                    className={`relative z-10 inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] transition-colors duration-150 focus:outline-none cursor-pointer ${
                      tab.active
                        ? 'font-semibold text-[#1D1D1F]'
                        : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {(onChangeTrackingMode || onToggleLiveSim) && (() => {
            const activeMode: VehicleTrackingMode =
              trackingMode ?? (liveSimEnabled ? 'livesim' : 'normal');
            const selectMode = (mode: VehicleTrackingMode) => {
              if (mode === 'livesim' && activeMode !== 'livesim') {
                setLiveSimInfoOpen(true);
                return;
              }
              if (onChangeTrackingMode) {
                onChangeTrackingMode(mode);
              } else if (onToggleLiveSim && activeMode === 'livesim') {
                onToggleLiveSim();
              }
            };
            return (
              <div
                role="group"
                aria-label="Modalità tracciamento mezzi"
                className={`liquid-glass-pill pointer-events-auto hidden h-9 shrink-0 items-center gap-0.5 rounded-full p-0.5 ${
                  hasRightDrawer ? '2xl:inline-flex' : 'xl:inline-flex'
                }`}
              >
                <button
                  type="button"
                  onClick={() => selectMode('fast')}
                  aria-pressed={activeMode === 'fast'}
                  title="Modalità Fast: solo posizioni GPS dirette senza animazioni o 3D per massime prestazioni, con tutti i mezzi e tutte le info"
                  className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-all duration-150 cursor-pointer ${
                    activeMode === 'fast'
                      ? 'bg-white/95 font-semibold text-[#0F172A] shadow-xs ring-1 ring-black/10'
                      : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      activeMode === 'fast' ? 'bg-[#F59E0B]' : 'bg-[#8E8E93]/50'
                    }`}
                  />
                  <span>Fast</span>
                </button>
                <button
                  type="button"
                  onClick={() => selectMode('normal')}
                  aria-pressed={activeMode === 'normal'}
                  title="Modalità Normal: interpolazione fluida standard tra gli aggiornamenti GPS"
                  className={`inline-flex h-8 items-center rounded-full px-2.5 text-[11.5px] transition-all duration-150 cursor-pointer ${
                    activeMode === 'normal'
                      ? 'bg-white/95 font-semibold text-[#0F172A] shadow-xs ring-1 ring-black/10'
                      : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                  }`}
                >
                  Normal
                </button>
                <button
                  type="button"
                  onClick={() => selectMode('livesim')}
                  aria-pressed={activeMode === 'livesim'}
                  title={
                    activeMode === 'livesim'
                      ? 'LiveSim attivo: simula movimento continuo lungo strade e percorsi reali'
                      : 'Attiva LiveSim: stima movimento continuo lungo la mappa usando GPS, velocità e ritardi'
                  }
                  className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-all duration-150 cursor-pointer ${
                    activeMode === 'livesim'
                      ? 'bg-white/95 font-semibold text-[#065F46] shadow-xs ring-1 ring-[#10B981]/25'
                      : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      activeMode === 'livesim' ? 'bg-[#10B981] animate-pulse' : 'bg-[#8E8E93]/50'
                    }`}
                  />
                  <span>LiveSim</span>
                </button>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Unified Vehicle & Layer Filters Modal (Triggered by Single Button — No Fullscreen Blur) */}
      {filtersModalOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-transparent p-3 md:items-start md:justify-start md:pt-16 md:pl-4"
          onClick={() => setFiltersModalOpen(false)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Mezzi e livelli mappa"
            onClick={(e) => e.stopPropagation()}
            className="liquid-glass-sheet w-full max-w-[392px] max-h-[78dvh] overflow-y-auto overscroll-contain rounded-[28px] border p-4.5 shadow-[0_20px_50px_rgba(15,23,42,0.22)] mb-[env(safe-area-inset-bottom)] md:mb-0 md:rounded-[24px] md:p-4"
          >
            <div className="mb-3.5 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-[16px] font-semibold tracking-tight text-[#1D1D1F]">
                  Mezzi e livelli
                </h2>
                <p className="mt-0.5 tnum text-[12px] text-[#636366]">
                  {vehicles.length.toLocaleString('it-IT')} mezzi live · {totalActiveLayers} attivi
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFiltersModalOpen(false)}
                aria-label="Chiudi filtri mezzi"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.1] hover:text-[#1D1D1F] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Vehicle Categories — Monochrome Dark Icons */}
            <div className="mb-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[#636366]">
                  Mezzi in tempo reale
                </span>
                {activeFilters.length < ALL_VEHICLE_TYPES.length && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="text-[12px] font-medium text-[#1D1D1F] underline underline-offset-2 cursor-pointer"
                  >
                    Attiva tutti
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                {ALL_VEHICLE_TYPES.map((type) => {
                  const active = activeFilters.includes(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onToggleFilter(type)}
                      className={`flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border px-2.5 py-2 text-[13px] font-medium transition active:scale-[0.97] cursor-pointer md:min-h-[38px] md:text-[12.5px] ${
                        active
                          ? 'border-black/[0.10] bg-white/95 text-[#1D1D1F] shadow-xs'
                          : 'border-transparent bg-black/[0.045] text-[#8E8E93] hover:text-[#636366]'
                      }`}
                    >
                      <VehicleGlyph
                        type={type}
                        monochrome
                        className={`h-4 w-4 shrink-0 transition-opacity ${
                          active ? 'opacity-100' : 'opacity-35'
                        }`}
                      />
                      <span className="truncate">{SHORT_LABELS[type]}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Map Layers — Uniform High-Contrast Charcoal / White */}
            {(onToggleParkings || onToggleMicromobility || onToggleFuel || onToggleWebcams) && (
              <div className="border-t border-black/[0.07] pt-3.5">
                <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-wider text-[#636366]">
                  Servizi e livelli
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {onToggleParkings && (
                    <button
                      type="button"
                      aria-pressed={showParkings}
                      onClick={onToggleParkings}
                      className={`flex min-h-[44px] items-center gap-2.5 rounded-2xl border px-3 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[38px] md:text-[12.5px] ${
                        showParkings
                          ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white shadow-xs'
                          : 'border-transparent bg-black/[0.045] text-[#636366] hover:bg-black/[0.08] hover:text-[#1D1D1F]'
                      }`}
                    >
                      <SquareParking className="h-4 w-4 shrink-0" />
                      <span>Parcheggi</span>
                    </button>
                  )}

                  {onToggleMicromobility && (
                    <button
                      type="button"
                      aria-pressed={showMicromobility}
                      onClick={onToggleMicromobility}
                      className={`flex min-h-[44px] items-center gap-2.5 rounded-2xl border px-3 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[38px] md:text-[12.5px] ${
                        showMicromobility
                          ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white shadow-xs'
                          : 'border-transparent bg-black/[0.045] text-[#636366] hover:bg-black/[0.08] hover:text-[#1D1D1F]'
                      }`}
                    >
                      <Bike className="h-4 w-4 shrink-0" />
                      <span>Sharing</span>
                    </button>
                  )}

                  {onToggleFuel && (
                    <button
                      type="button"
                      aria-pressed={showFuel}
                      onClick={onToggleFuel}
                      className={`flex min-h-[44px] items-center gap-2.5 rounded-2xl border px-3 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[38px] md:text-[12.5px] ${
                        showFuel
                          ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white shadow-xs'
                          : 'border-transparent bg-black/[0.045] text-[#636366] hover:bg-black/[0.08] hover:text-[#1D1D1F]'
                      }`}
                    >
                      <Fuel className="h-4 w-4 shrink-0" />
                      <span>Carburanti</span>
                    </button>
                  )}

                  {onToggleWebcams && (
                    <button
                      type="button"
                      aria-pressed={showWebcams}
                      onClick={onToggleWebcams}
                      className={`flex min-h-[44px] items-center gap-2.5 rounded-2xl border px-3 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[38px] md:text-[12.5px] ${
                        showWebcams
                          ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white shadow-xs'
                          : 'border-transparent bg-black/[0.045] text-[#636366] hover:bg-black/[0.08] hover:text-[#1D1D1F]'
                      }`}
                    >
                      <Camera className="h-4 w-4 shrink-0" />
                      <span>Webcam</span>
                    </button>
                  )}

                  {onToggleEverydayLayer &&
                    (
                      [
                        { id: 'ev', label: 'Colonnine EV', icon: Zap },
                        { id: 'air', label: 'Aria & Meteo', icon: Wind },
                        { id: 'traffic', label: 'Traffico & ZTL', icon: Activity },
                        { id: 'locker', label: 'Locker Pacchi', icon: Package },
                        { id: 'alerts', label: 'Allerte & Sismi', icon: AlertTriangle },
                        { id: 'essentials', label: 'Essenziali', icon: HeartPulse },
                      ] as const
                    ).map((layerDef) => {
                      const active = everydayLayers.includes(layerDef.id);
                      const LayerIcon = layerDef.icon;
                      return (
                        <button
                          key={layerDef.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onToggleEverydayLayer(layerDef.id)}
                          className={`flex min-h-[44px] items-center gap-2.5 rounded-2xl border px-3 py-2 text-[13px] font-medium transition active:scale-[0.98] cursor-pointer md:min-h-[38px] md:text-[12.5px] ${
                            active
                              ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white shadow-xs'
                              : 'border-transparent bg-black/[0.045] text-[#636366] hover:bg-black/[0.08] hover:text-[#1D1D1F]'
                          }`}
                        >
                          <LayerIcon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{layerDef.label}</span>
                        </button>
                      );
                    })}
                </div>

                {/* Essentials Sub-selector */}
                {everydayLayers.includes('essentials') && onEssentialsSubfilterChange && (
                  <div className="mt-3 rounded-2xl bg-black/[0.045] p-2.5 space-y-2">
                    <div className="text-[11.5px] font-medium text-[#636366]">
                      Filtra servizi essenziali
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {(
                        [
                          { id: 'all', label: 'Tutti' },
                          { id: 'pharmacy', label: 'Farmacie' },
                          { id: 'aed', label: 'DAE' },
                          { id: 'water', label: 'Acqua' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onEssentialsSubfilterChange(opt.id)}
                          className={`min-h-[34px] rounded-xl px-1.5 text-[12px] font-medium transition cursor-pointer ${
                            essentialsSubfilter === opt.id
                              ? 'bg-[#1D1D1F] font-semibold text-white shadow-xs'
                              : 'text-[#636366] hover:text-[#1D1D1F]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Fuel Sub-selector integrated cleanly inside the modal */}
                {showFuel && onFuelTypeChange && (
                  <div className="mt-3 rounded-2xl bg-black/[0.045] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-medium text-[#636366]">
                        Tipo carburante
                      </span>
                      {onToggleFuelSelf && (
                        <button
                          type="button"
                          aria-pressed={fuelSelfOnly}
                          onClick={onToggleFuelSelf}
                          className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold transition cursor-pointer ${
                            fuelSelfOnly
                              ? 'bg-[#1D1D1F] text-white'
                              : 'bg-white/85 text-[#636366] hover:text-[#1D1D1F]'
                          }`}
                        >
                          Solo Self
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {(['Benzina', 'Gasolio', 'GPL', 'Metano'] as const).map((ft) => (
                        <button
                          key={ft}
                          type="button"
                          onClick={() => onFuelTypeChange(ft)}
                          className={`min-h-[34px] rounded-xl px-1.5 text-[12px] font-medium transition cursor-pointer ${
                            fuelType === ft
                              ? 'bg-[#1D1D1F] font-semibold text-white shadow-xs'
                              : 'text-[#636366] hover:text-[#1D1D1F]'
                          }`}
                        >
                          {ft}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Compact Centered Bottom Map Options Dock (Desktop — NO Cities) */}
      <div
        className={`pointer-events-none fixed bottom-4 left-4 z-20 hidden flex-col items-center gap-2 transition-all md:flex ${
          hasRightDrawer ? 'right-4 lg:right-[432px]' : 'right-4'
        }`}
      >
        {optionsOpen && (
          <div className="liquid-glass-sheet pointer-events-auto w-72 rounded-[22px] border p-3.5 shadow-xl">
            <div className="mb-2.5 flex items-center justify-between border-b border-black/[0.07] pb-2">
              <span className="text-[13px] font-semibold text-[#1D1D1F]">Opzioni mappa</span>
              <span className="tnum text-[11.5px] text-[#636366]">
                {vehicles.length.toLocaleString('it-IT')} live
              </span>
            </div>

            <div className="space-y-1 text-[12.5px] text-[#1D1D1F]">
              {(onChangeTrackingMode || onToggleLiveSim) && (() => {
                const activeMode: VehicleTrackingMode =
                  trackingMode ?? (liveSimEnabled ? 'livesim' : 'normal');
                const selectMode = (mode: VehicleTrackingMode) => {
                  if (mode === 'livesim' && activeMode !== 'livesim') {
                    setLiveSimInfoOpen(true);
                    return;
                  }
                  if (onChangeTrackingMode) {
                    onChangeTrackingMode(mode);
                  } else if (onToggleLiveSim && activeMode === 'livesim') {
                    onToggleLiveSim();
                  }
                };
                return (
                  <div className="mb-2">
                    <div className="mb-1 px-1 text-[11px] font-medium text-[#636366]">
                      Fluidità mezzi
                    </div>
                    <div
                      className="liquid-glass-well grid grid-cols-3 gap-0.5 rounded-xl p-0.5"
                      role="group"
                      aria-label="Fluidità mezzi"
                    >
                      {(
                        [
                          { id: 'fast', label: 'Fast' },
                          { id: 'normal', label: 'Normal' },
                          { id: 'livesim', label: 'LiveSim' },
                        ] as Array<{ id: VehicleTrackingMode; label: string }>
                      ).map((m) => {
                        const isActive = activeMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => selectMode(m.id)}
                            className={`rounded-lg py-1 text-[11.5px] transition cursor-pointer ${
                              isActive
                                ? 'bg-white font-semibold text-[#1D1D1F] shadow-xs'
                                : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {onToggle3dModels && (
                <button
                  type="button"
                  onClick={onToggle3dModels}
                  className="flex min-h-[36px] w-full items-center justify-between rounded-xl px-2.5 py-1.5 hover:bg-black/[0.04] transition cursor-pointer"
                >
                  <span>Modelli 3D veicoli</span>
                  <span
                    className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                      show3dModels ? 'bg-[#007AFF] justify-end' : 'bg-black/20 justify-start'
                    }`}
                  >
                    <span className="h-4 w-4 rounded-full bg-white shadow-xs" />
                  </span>
                </button>
              )}

              {onToggleMapLabels && (
                <button
                  type="button"
                  onClick={onToggleMapLabels}
                  className="flex min-h-[36px] w-full items-center justify-between rounded-xl px-2.5 py-1.5 hover:bg-black/[0.04] transition cursor-pointer"
                >
                  <span>Etichette veicoli</span>
                  <span
                    className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                      showMapLabels ? 'bg-[#007AFF] justify-end' : 'bg-black/20 justify-start'
                    }`}
                  >
                    <span className="h-4 w-4 rounded-full bg-white shadow-xs" />
                  </span>
                </button>
              )}

              <div className="pt-2 flex items-center justify-between gap-2 border-t border-black/[0.07]">
                <button
                  type="button"
                  onClick={() => {
                    onResetFilters();
                    setOptionsOpen(false);
                  }}
                  className="flex-1 rounded-xl border border-black/[0.08] bg-white/75 px-2.5 py-1.5 text-[11.5px] font-medium text-[#1D1D1F] hover:bg-white cursor-pointer"
                >
                  Attiva mezzi ({ALL_VEHICLE_TYPES.length})
                </button>
                {onResetPreferences && (
                  <button
                    type="button"
                    onClick={() => {
                      onResetPreferences();
                      setOptionsOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-black/[0.08] bg-white/75 px-2.5 py-1.5 text-[11.5px] font-medium text-[#636366] hover:bg-white hover:text-[#1D1D1F] cursor-pointer"
                    title="Cancella preferiti, recenti e Casa/Lavoro"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                )}
              </div>

              <div className="mt-2 rounded-xl bg-black/[0.04] p-2.5 text-[11px] text-[#636366]">
                <div className="mb-1 flex items-center gap-1 font-medium text-[#1D1D1F]">
                  <Keyboard className="h-3 w-3" />
                  Scorciatoie tastiera
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]">
                  <span>Ctrl+K · Cerca</span>
                  <span>P · Percorsi</span>
                  <span>N · Vicino</span>
                  <span>L · Posizione</span>
                  <span>3 · Vista 3D</span>
                  <span>Esc · Chiudi</span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="liquid-glass-pill pointer-events-auto flex items-center gap-1 rounded-full p-1">
          <div
            className="liquid-glass-well relative grid grid-cols-3 items-center rounded-full p-0.5"
            role="group"
            aria-label="Stile mappa"
          >
            <span
              aria-hidden="true"
              className="liquid-glass-active-seg pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 rounded-full transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{
                width: 'calc((100% - 0.25rem) / 3)',
                transform: `translateX(${activeMapStyleIndex * 100}%)`,
              }}
            />
            {MAP_STYLE_OPTIONS.map((opt) => {
              const active = mapStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onMapStyleChange(opt.id)}
                  className={`relative z-10 inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-[11.5px] transition-colors duration-150 focus:outline-none cursor-pointer ${
                    active
                      ? 'font-semibold text-[#1D1D1F]'
                      : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                  }`}
                >
                  {opt.id === '3d' && <Layers className="h-3 w-3 shrink-0" />}
                  {opt.label}
                </button>
              );
            })}
          </div>

          {onLocateMe && (
            <button
              type="button"
              onClick={onLocateMe}
              title="Centra sulla mia posizione"
              aria-label="Centra sulla mia posizione"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition cursor-pointer ${
                locatingUser
                  ? 'bg-[#007AFF]/15 text-[#007AFF] animate-pulse'
                  : 'text-[#636366] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setOptionsOpen((prev) => !prev)}
            title="Opzioni mappa"
            aria-label="Opzioni mappa"
            aria-expanded={optionsOpen}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium transition cursor-pointer ${
              optionsOpen
                ? 'bg-[#1D1D1F] text-white shadow-xs'
                : 'text-[#636366] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Opzioni</span>
          </button>
        </div>
      </div>

      {/* Dedicated Compact Mobile Liquid Glass Bottom Dock */}
      {!hasRightDrawer && (
        <div className="pointer-events-none fixed inset-x-4 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-20 flex flex-col gap-2 md:hidden">
          {optionsOpen && (
            <div className="liquid-glass-sheet pointer-events-auto max-h-[60dvh] overflow-y-auto overscroll-contain rounded-[26px] border p-4 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <div className="text-[15px] font-semibold text-[#1D1D1F]">Opzioni mappa</div>
                  <div className="text-[12px] tabular-nums text-[#636366]">
                    {vehicles.length.toLocaleString('it-IT')} mezzi live · {totalActiveLayers} livelli
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOptionsOpen(false)}
                  aria-label="Chiudi opzioni mappa"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* 3 Map Style Options — Smooth Sliding Pill */}
              <div
                className="liquid-glass-well relative mb-3 grid grid-cols-3 items-center rounded-2xl p-1"
                role="group"
                aria-label="Stile mappa"
              >
                <span
                  aria-hidden="true"
                  className="liquid-glass-active-seg pointer-events-none absolute top-1 bottom-1 left-1 rounded-xl transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  style={{
                    width: 'calc((100% - 0.5rem) / 3)',
                    transform: `translateX(${activeMapStyleIndex * 100}%)`,
                  }}
                />
                {MAP_STYLE_OPTIONS.map((opt) => {
                  const active = mapStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onMapStyleChange(opt.id)}
                      className={`relative z-10 min-h-[40px] rounded-xl px-2 py-1.5 text-[13px] transition-colors duration-150 focus:outline-none cursor-pointer ${
                        active
                          ? 'font-semibold text-[#1D1D1F]'
                          : 'font-medium text-[#636366]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Tracking Mode Selector on Mobile (Normal / Fast / LiveSim) */}
              {(onChangeTrackingMode || onToggleLiveSim) && (() => {
                const activeMode: VehicleTrackingMode =
                  trackingMode ?? (liveSimEnabled ? 'livesim' : 'normal');
                const selectMode = (mode: VehicleTrackingMode) => {
                  if (mode === 'livesim' && activeMode !== 'livesim') {
                    setLiveSimInfoOpen(true);
                  }
                  if (onChangeTrackingMode) {
                    onChangeTrackingMode(mode);
                  } else if (onToggleLiveSim && activeMode === 'livesim') {
                    onToggleLiveSim();
                  }
                };
                return (
                  <div className="mb-3">
                    <div className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                      Modalità mappa e fluidità
                    </div>
                    <div className="liquid-glass-well grid grid-cols-3 gap-1 rounded-2xl p-1" role="group" aria-label="Modalità tracciamento">
                      {(
                        [
                          { id: 'normal', label: 'Normale' },
                          { id: 'fast', label: 'Fast' },
                          { id: 'livesim', label: 'LiveSim' },
                        ] as Array<{ id: VehicleTrackingMode; label: string }>
                      ).map((m) => {
                        const isActive = activeMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => selectMode(m.id)}
                            className={`min-h-[40px] rounded-xl px-2 py-1.5 text-[13px] transition cursor-pointer ${
                              isActive
                                ? 'bg-white font-semibold text-[#1D1D1F] shadow-xs'
                                : 'font-medium text-[#636366]'
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* Accessible Toggles */}
              <div className="space-y-1 border-t border-black/[0.07] pt-2.5 text-[13.5px] text-[#1D1D1F]">
                {onToggle3dModels && (
                  <button
                    type="button"
                    onClick={onToggle3dModels}
                    className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-2.5 py-1.5 active:bg-black/[0.05] cursor-pointer"
                  >
                    <span>Modelli 3D veicoli</span>
                    <span
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                        show3dModels ? 'bg-[#007AFF] justify-end' : 'bg-black/20 justify-start'
                      }`}
                    >
                      <span className="h-4 w-4 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>
                )}

                {onToggleMapLabels && (
                  <button
                    type="button"
                    onClick={onToggleMapLabels}
                    className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-2.5 py-1.5 active:bg-black/[0.05] cursor-pointer"
                  >
                    <span>Etichette veicoli</span>
                    <span
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                        showMapLabels ? 'bg-[#007AFF] justify-end' : 'bg-black/20 justify-start'
                      }`}
                    >
                      <span className="h-4 w-4 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>
                )}

                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setOptionsOpen(false);
                      setFiltersModalOpen(true);
                    }}
                    className="min-h-[42px] flex-1 rounded-2xl border border-black/[0.08] bg-white/75 px-3 text-[13px] font-medium text-[#1D1D1F] cursor-pointer"
                  >
                    Filtra mezzi e livelli
                  </button>
                  {onResetPreferences && (
                    <button
                      type="button"
                      onClick={() => {
                        onResetPreferences();
                        setOptionsOpen(false);
                      }}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-black/[0.08] bg-white/75 px-3.5 text-[13px] font-medium text-[#636366] cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Apple iOS 26 Floating Liquid Glass Capsule Dock + Separated GPS Island */}
          <div className="flex items-center gap-2">
            <nav
              aria-label="Azioni rapide mappa"
              className="liquid-glass-floating pointer-events-auto relative grid flex-1 items-center rounded-full p-1"
              style={{
                gridTemplateColumns: `repeat(${mobileDockTabs.length}, minmax(0, 1fr))`,
              }}
            >
              <span
                aria-hidden="true"
                className={`liquid-glass-active-seg pointer-events-none absolute top-1 bottom-1 left-1 rounded-full transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  activeMobileDockIndex >= 0 ? 'opacity-100 scale-100' : 'opacity-0 scale-95'
                }`}
                style={{
                  width: `calc((100% - 0.5rem) / ${mobileDockTabs.length})`,
                  transform: `translateX(${Math.max(0, activeMobileDockIndex) * 100}%)`,
                }}
              />
              {mobileDockTabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={tab.onClick}
                    aria-pressed={tab.active}
                    aria-expanded={tab.id === 'map-options' ? optionsOpen : undefined}
                    className={`relative z-10 flex min-h-[42px] flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1 text-[10.5px] leading-tight transition-colors duration-150 active:scale-95 focus:outline-none cursor-pointer ${
                      tab.active
                        ? 'font-semibold text-[#1D1D1F]'
                        : 'font-medium text-[#636366]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            {onLocateMe && (
              <button
                type="button"
                onClick={onLocateMe}
                title="Centra sulla mia posizione"
                aria-label="Centra sulla mia posizione"
                className={`liquid-glass-floating pointer-events-auto flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-full transition active:scale-95 cursor-pointer ${
                  locatingUser
                    ? '!bg-[#007AFF] !text-white animate-pulse'
                    : 'text-[#1D1D1F]'
                }`}
              >
                <LocateFixed className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>
      )}

      {liveSimInfoOpen && (onChangeTrackingMode || onToggleLiveSim) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4 backdrop-blur-[2px]"
          onClick={() => setLiveSimInfoOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="livesim-modal-title"
        >
          <div
            className="liquid-glass-sheet w-full max-w-[352px] rounded-[28px] border border-white/60 p-6 text-center shadow-[0_24px_60px_rgba(15,23,42,0.22)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#10B981]/12 text-[#059669]">
              <Route className="h-6 w-6" />
            </div>
            <h2
              id="livesim-modal-title"
              className="text-[18px] font-semibold tracking-tight text-[#1D1D1F]"
            >
              Cos’è LiveSim
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-[#48484A]">
              Quando un mezzo invia il GPS ogni pochi minuti, LiveSim lo muove sulla mappa
              stimando velocità, percorso stradale e fermate tra un aggiornamento e l’altro.
            </p>
            <div className="mt-3.5 rounded-2xl border border-[#FF9F0A]/25 bg-[#FF9F0A]/10 px-3.5 py-2.5 text-left">
              <p className="text-[12px] font-semibold text-[#9A3412]">
                Stima visiva · Non è attendibile
              </p>
              <p className="mt-0.5 text-[12px] leading-snug text-[#7C2D12]/90">
                Non tiene conto di semafori, traffico o soste reali: il mezzo può trovarsi altrove.
                Per salire a bordo affidati sempre all’orario e al GPS reale.
              </p>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setLiveSimInfoOpen(false)}
                className="h-10 rounded-full bg-black/[0.06] text-[13px] font-medium text-[#1D1D1F] transition-colors hover:bg-black/[0.10] cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                onClick={() => {
                  setLiveSimInfoOpen(false);
                  if (onChangeTrackingMode) {
                    onChangeTrackingMode('livesim');
                  } else if (!liveSimEnabled && onToggleLiveSim) {
                    onToggleLiveSim();
                  }
                }}
                className="h-10 rounded-full bg-[#10B981] text-[13px] font-semibold text-white shadow-xs transition-colors hover:bg-[#059669] cursor-pointer"
              >
                Attiva LiveSim
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export const FilterHUD = memo(FilterHUDImpl);
