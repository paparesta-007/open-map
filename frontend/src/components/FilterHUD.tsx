import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  Bike,
  Briefcase,
  CalendarClock,
  Camera,
  Clock,
  Compass,
  Fuel,
  Home,
  Keyboard,
  Layers,
  LocateFixed,
  MapPin,
  Navigation,
  Plane,
  RotateCcw,
  Route,
  Search,
  SlidersHorizontal,
  SquareParking,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  REGION_PRESETS,
} from '../config/theme';
import type { ConnectionStatus } from '../hooks/useLiveStream';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  AirportPin,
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
  VehicleType,
  WebcamRecord,
} from '../types';
import { OperatorBadge, resolveOperatorLogo } from '../utils/operatorLogos';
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
}

const MAP_STYLE_OPTIONS: Array<{ id: MapStyle; label: string }> = [
  { id: 'normal', label: 'Normale' },
  { id: 'satellite', label: 'Satellitare' },
  { id: '3d', label: 'Edifici 3D' },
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

export function FilterHUD({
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
  showMicromobility = true,
  showWebcams = false,
  fuelType = 'Benzina',
  fuelSelfOnly = true,
  onToggleFuel,
  onToggleParkings,
  onToggleMicromobility,
  onToggleWebcams,
  onFuelTypeChange,
  onToggleFuelSelf,
  viewportCenter,
  cameraAltitude = 0,
  stats,
  mapStyle,
  hasRightDrawer = false,
  onMapStyleChange,
  onFlyToPreset,
  show3dModels = true,
  showMapLabels = true,
  onToggle3dModels,
  onToggleMapLabels,
  onLocateMe,
  locatingUser = false,
}: FilterHUDProps) {
  const [searchResults, setSearchResults] = useState<UnifiedSearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchTab, setSearchTab] = useState<SearchTabId>('all');
  const [activeResultIdx, setActiveResultIdx] = useState(0);
  const [optionsOpen, setOptionsOpen] = useState(false);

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

    if (res) {
      for (const ap of res.airports ?? []) {
        items.push({ key: `ap-${ap.iata}`, group: 'places', kind: 'airport', item: ap });
      }
      for (const rt of res.routes ?? []) {
        items.push({ key: `rt-${rt.feedId}-${rt.routeId}`, group: 'routes', kind: 'route', item: rt });
      }
      for (const st of res.stops ?? []) {
        items.push({ key: `st-${st.feedId}-${st.stopId}`, group: 'stops', kind: 'stop', item: st });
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
      for (const pl of res.places ?? []) {
        items.push({ key: `pl-${pl.id}`, group: 'places', kind: 'place', item: pl });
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
    (showWebcams ? 1 : 0);

  return (
    <>
      {/* Top-Left Swiss Cartographic Command Strip (Full-Width Touch Bar on Mobile) */}
      <div className="pointer-events-none fixed top-[max(0.75rem,env(safe-area-inset-top))] left-3 right-3 z-20 flex flex-col gap-1.5 md:right-auto md:top-3.5 md:left-4 md:max-w-[calc(100vw-2rem)]">
        <div className="flex items-center gap-2">
          {/* Search Bar + Dropdown */}
          <div ref={searchBoxContainerRef} className="pointer-events-auto relative flex flex-1 flex-col gap-1.5 md:flex-none">
            <div className="flex h-11 w-full items-center rounded-2xl border border-[#E5E7EB] bg-white/95 shadow-sm backdrop-blur-md transition focus-within:border-[#1D4ED8] md:h-9 md:w-[296px] md:rounded-xl md:bg-white md:shadow-xs">
              <Search className="ml-3.5 h-4 w-4 shrink-0 text-[#5C6573] md:ml-3 md:h-3.5 md:w-3.5" />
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
                placeholder="Cerca fermate, linee, targhe, indirizzi..."
                className="w-full bg-transparent py-2 pr-2 pl-2.5 text-[15px] text-[#14171C] placeholder-[#9CA3AF] outline-none md:pl-2 md:text-xs"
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

            {/* Empty-focus Quick Access Panel */}
            {searchFocused && !search.trim() && (
              <div className="w-full max-h-[60dvh] overflow-y-auto drawer-scroll rounded-2xl border border-[#E5E7EB] bg-white p-3 shadow-xl md:w-[320px] md:max-h-[58vh] md:rounded-xl md:p-2.5 md:shadow-lg">
                {(onOpenPlanner || onOpenNearby || onOpenTimetable) && (
                  <div className="flex flex-wrap gap-1.5 pb-2 border-b border-[#E5E7EB]">
                    {onOpenPlanner && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onOpenPlanner();
                        }}
                        className="flex flex-1 min-w-[92px] items-center justify-center gap-1.5 rounded-lg bg-[#14171C] px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-[#1D4ED8] cursor-pointer"
                      >
                        <Navigation className="h-3 w-3" />
                        Percorsi
                      </button>
                    )}
                    {onOpenNearby && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onOpenNearby();
                        }}
                        className="flex flex-1 min-w-[92px] items-center justify-center gap-1.5 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA] px-2.5 py-1.5 text-[11px] font-medium text-[#14171C] transition hover:bg-white cursor-pointer"
                      >
                        <Compass className="h-3 w-3 text-[#1D4ED8]" />
                        Vicino a te
                      </button>
                    )}
                    {onOpenTimetable && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onOpenTimetable();
                        }}
                        className="flex flex-1 min-w-[92px] items-center justify-center gap-1.5 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA] px-2.5 py-1.5 text-[11px] font-medium text-[#14171C] transition hover:bg-white cursor-pointer"
                      >
                        <CalendarClock className="h-3 w-3 text-[#5C6573]" />
                        Orari linee
                      </button>
                    )}
                  </div>
                )}

                {(homePlace || workPlace) && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {homePlace && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onSelectSavedPlace?.(homePlace);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA] px-2.5 py-1 text-[11px] font-medium text-[#14171C] hover:bg-white cursor-pointer"
                      >
                        <Home className="h-3 w-3 text-[#15803D]" />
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
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA] px-2.5 py-1 text-[11px] font-medium text-[#14171C] hover:bg-white cursor-pointer"
                      >
                        <Briefcase className="h-3 w-3 text-[#1D4ED8]" />
                        Lavoro
                      </button>
                    )}
                  </div>
                )}

                {favorites.length > 0 && (
                  <div className="mt-2.5">
                    <div className="px-1 text-[11px] font-medium text-[#5C6573]">
                      Preferiti ({favorites.length})
                    </div>
                    <div className="mt-1 divide-y divide-[#E5E7EB]/60">
                      {favorites.slice(0, 5).map((fav) => (
                        <button
                          key={fav.id}
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            onSelectFavorite?.(fav);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-1.5 py-1.5 text-left hover:bg-[#F7F8FA] cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />
                            <span className="truncate text-xs font-medium text-[#14171C]">
                              {fav.title}
                            </span>
                          </div>
                          {fav.subtitle && (
                            <span className="shrink-0 text-[11px] text-[#5C6573] truncate max-w-[100px]">
                              {fav.subtitle}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {recentSearches.length > 0 && (
                  <div className="mt-2.5">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[11px] font-medium text-[#5C6573]">Recenti</span>
                      {onClearRecentSearches && (
                        <button
                          type="button"
                          onClick={onClearRecentSearches}
                          className="inline-flex items-center gap-0.5 text-[11px] text-[#5C6573] hover:text-[#14171C] cursor-pointer"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                          Cancella
                        </button>
                      )}
                    </div>
                    <div className="mt-1 divide-y divide-[#E5E7EB]/60">
                      {recentSearches.slice(0, 5).map((rec) => (
                        <button
                          key={rec.id}
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            onSelectFavorite?.(rec);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-1.5 py-1.5 text-left hover:bg-[#F7F8FA] cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Clock className="h-3 w-3 shrink-0 text-[#9CA3AF]" />
                            <span className="truncate text-xs text-[#14171C]">{rec.title}</span>
                          </div>
                          {rec.subtitle && (
                            <span className="shrink-0 text-[11px] text-[#5C6573] truncate max-w-[100px]">
                              {rec.subtitle}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {favorites.length === 0 && recentSearches.length === 0 && !homePlace && !workPlace && (
                  <p className="mt-2 px-1 text-[11px] text-[#5C6573]">
                    Digita almeno 2 caratteri per cercare fermate, linee, voli, targhe, parcheggi o indirizzi.
                  </p>
                )}
              </div>
            )}

            {/* Unified Multi-Category Search Dropdown */}
            {searchFocused && search.trim().length >= 2 && (
              <div className="flex w-full max-h-[60dvh] flex-col overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white shadow-xl md:w-[340px] md:max-h-[58vh] md:rounded-xl md:shadow-lg">
                <div className="flex shrink-0 items-center gap-1 overflow-x-auto no-scrollbar border-b border-[#E5E7EB] bg-[#F7F8FA] px-2 py-1.5">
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
                        className={`shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[#14171C] text-white'
                            : 'text-[#5C6573] hover:bg-white hover:text-[#14171C]'
                        }`}
                      >
                        {tab.label} <span className="tnum opacity-75">({count})</span>
                      </button>
                    );
                  })}
                </div>

                <div className="overflow-y-auto drawer-scroll divide-y divide-[#E5E7EB]">
                  {searchLoading && visibleItems.length === 0 && (
                    <div className="px-3 py-4 text-center text-xs text-[#5C6573]">
                      Ricerca in corso...
                    </div>
                  )}

                  {!searchLoading && visibleItems.length === 0 && (
                    <div className="px-3 py-4 text-center text-xs text-[#5C6573]">
                      Nessun risultato per «{search.trim()}».
                    </div>
                  )}

                  {visibleItems.map((entry, idx) => {
                    const isHighlighted = idx === activeResultIdx;
                    const rowCls = `flex w-full items-center justify-between gap-2 px-3 py-2.5 md:py-2 text-left transition cursor-pointer ${
                      isHighlighted ? 'bg-[#F7F8FA]' : 'hover:bg-[#F7F8FA]/70'
                    }`;

                    if (entry.kind === 'airport') {
                      const ap = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2 min-w-0">
                            <Plane className="h-3.5 w-3.5 shrink-0 text-[#E11D48]" />
                            <span className="truncate text-xs font-medium text-[#14171C]">{ap.name}</span>
                          </div>
                          <span className="shrink-0 tnum text-[11px] font-medium text-[#5C6573]">
                            {ap.iata}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'route') {
                      const rt = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-semibold border ${CATEGORY_THEMES[rt.vehicleType].badgeClass}`}
                            >
                              {rt.line}
                            </span>
                            <span className="truncate text-xs font-medium text-[#14171C]">
                              {rt.longName || `${rt.operator} ${rt.line}`}
                            </span>
                          </div>
                          <span className="shrink-0 text-[11px] text-[#5C6573]">
                            {rt.city}
                            {rt.liveCount > 0 ? ` (${rt.liveCount} live)` : ''}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'stop') {
                      const s = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2 min-w-0">
                            {s.vehicleType === 'metro' &&
                            s.lat >= 36.4 &&
                            s.lat <= 47.2 &&
                            s.lon >= 6.5 &&
                            s.lon <= 18.8 ? (
                              <ItalianMetroBadge className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#EA580C]" />
                            )}
                            <span className="truncate text-xs font-medium text-[#14171C]">{s.stopName}</span>
                          </div>
                          <span className="shrink-0 text-[11px] text-[#5C6573]">
                            {formatStopCityLabel(s.feedId)}
                            {s.stopCode ? ` #${s.stopCode}` : ''}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'place') {
                      const pl = entry.item;
                      const kindText =
                        pl.kind === 'address'
                          ? 'Via / Indirizzo'
                          : pl.kind === 'coordinate'
                            ? 'Coordinate'
                            : pl.kind === 'city'
                              ? 'Città'
                              : 'Posizione';
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2 min-w-0">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#007AFF]" />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-[#14171C]">{pl.name}</div>
                              {pl.subtitle && (
                                <div className="truncate text-[11px] text-[#5C6573]">{pl.subtitle}</div>
                              )}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-md bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-medium text-[#1D4ED8]">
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
                          <div className="flex items-center gap-2 min-w-0">
                            <Fuel className="h-3.5 w-3.5 shrink-0 text-[#B45309]" />
                            <span className="truncate text-xs font-medium text-[#14171C]">
                              {st.brand} ({st.city || st.name})
                            </span>
                          </div>
                          {best && (
                            <span className="shrink-0 tnum text-[11px] font-semibold text-[#B45309]">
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
                          <div className="flex items-center gap-2 min-w-0">
                            <SquareParking className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8]" />
                            <span className="truncate text-xs font-medium text-[#14171C]">
                              {pk.name} ({pk.city})
                            </span>
                          </div>
                          {pk.freeSpots !== null && (
                            <span
                              className={`shrink-0 tnum text-[11px] font-semibold ${
                                pk.availability === 'full'
                                  ? 'text-[#DC2626]'
                                  : pk.availability === 'low'
                                    ? 'text-[#B45309]'
                                    : 'text-[#15803D]'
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
                          <div className="flex items-center gap-2 min-w-0">
                            <Bike className="h-3.5 w-3.5 shrink-0 text-[#15803D]" />
                            <span className="truncate text-xs font-medium text-[#14171C]">
                              {mm.operator} {mm.name || mm.city}
                            </span>
                          </div>
                          <span className="shrink-0 tnum text-[11px] font-medium text-[#15803D]">
                            {mm.batteryPct !== null ? `${mm.batteryPct}%` : mm.city}
                          </span>
                        </button>
                      );
                    }

                    if (entry.kind === 'webcam') {
                      const wc = entry.item;
                      return (
                        <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                          <div className="flex items-center gap-2 min-w-0">
                            <Camera className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8]" />
                            <span className="truncate text-xs font-medium text-[#14171C]">{wc.title}</span>
                          </div>
                          <span className="shrink-0 text-[11px] text-[#5C6573]">{wc.city}</span>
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
                    return (
                      <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                        <div className="flex items-center gap-2 min-w-0">
                          {opLogo ? (
                            <OperatorBadge info={opLogo} size="xs" />
                          ) : (
                            <VehicleGlyph
                              type={v.type}
                              isHelicopter={v.meta?.isHelicopter}
                              className="h-3.5 w-3.5 shrink-0"
                            />
                          )}
                          <span className="truncate text-xs font-medium text-[#14171C]">{v.callsign}</span>
                        </div>
                        <span className="shrink-0 text-[11px] text-[#5C6573]">
                          {v.meta?.city || v.meta?.operator || SHORT_LABELS[v.type]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Mobile Quick GPS Locate Button */}
          {onLocateMe && (
            <button
              type="button"
              onClick={onLocateMe}
              title="Centra sulla mia posizione"
              aria-label="Centra sulla mia posizione"
              className={`pointer-events-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[#E5E7EB] bg-white/95 shadow-sm backdrop-blur-md transition cursor-pointer md:hidden ${
                locatingUser
                  ? 'border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8] animate-pulse'
                  : 'text-[#14171C] active:scale-95'
              }`}
            >
              <LocateFixed className="h-4.5 w-4.5" />
            </button>
          )}

          {/* Primary Action Segmented Control (Desktop) */}
          {(onOpenPlanner || onOpenNearby || onOpenTimetable) && (
            <div className="pointer-events-auto hidden h-9 items-center gap-0.5 rounded-xl border border-neutral-200/90 bg-white/95 p-0.5 shadow-xs backdrop-blur-md md:inline-flex">
              {onOpenPlanner && (
                <button
                  type="button"
                  onClick={onOpenPlanner}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] px-2.5 text-[12px] font-medium transition cursor-pointer ${
                    plannerOpen
                      ? 'bg-[#007AFF] text-white shadow-xs'
                      : 'text-[#1D1D1F] hover:bg-neutral-100'
                  }`}
                  title="Pianifica percorso (Tasto P)"
                >
                  <Route className="h-3.5 w-3.5" />
                  <span>Percorsi</span>
                </button>
              )}
              {onOpenNearby && (
                <button
                  type="button"
                  onClick={onOpenNearby}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] px-2.5 text-[12px] font-medium transition cursor-pointer ${
                    nearbyOpen
                      ? 'bg-[#007AFF] text-white shadow-xs'
                      : 'text-[#6E6E73] hover:bg-neutral-100 hover:text-[#1D1D1F]'
                  }`}
                  title="Vicino a te (Tasto N)"
                >
                  <Compass className="h-3.5 w-3.5" />
                  <span>Vicino</span>
                </button>
              )}
              {onOpenTimetable && (
                <button
                  type="button"
                  onClick={onOpenTimetable}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] px-2.5 text-[12px] font-medium transition cursor-pointer ${
                    timetableOpen
                      ? 'bg-[#007AFF] text-white shadow-xs'
                      : 'text-[#6E6E73] hover:bg-neutral-100 hover:text-[#1D1D1F]'
                  }`}
                  title="Orari completi linee (Tasto O)"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  <span>Orari</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Compact Single-Line Layer & Mode Strip */}
        <div className="pointer-events-auto inline-flex w-full items-center gap-1 overflow-x-auto no-scrollbar rounded-2xl border border-neutral-200/90 bg-white/95 px-1.5 py-1 shadow-xs backdrop-blur-md md:w-fit md:max-w-full md:gap-0.5 md:rounded-xl md:px-1 md:py-0.5">
          {ALL_VEHICLE_TYPES.map((type) => {
            const theme = CATEGORY_THEMES[type];
            const active = activeFilters.includes(type);
            return (
              <button
                key={type}
                type="button"
                onClick={() => onToggleFilter(type)}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium transition cursor-pointer md:h-6 md:gap-1 md:rounded-lg md:px-1.5 md:text-[11px] ${
                  active
                    ? 'bg-neutral-100/90 text-[#1D1D1F]'
                    : 'text-neutral-400 hover:text-[#6E6E73]'
                }`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full transition-opacity"
                  style={{
                    backgroundColor: theme.hex,
                    opacity: active ? 1 : 0.3,
                  }}
                />
                <span>{SHORT_LABELS[type]}</span>
              </button>
            );
          })}

          {activeFilters.length < ALL_VEHICLE_TYPES.length && (
            <button
              type="button"
              onClick={onResetFilters}
              className="shrink-0 rounded-lg px-1.5 py-0.5 text-[11px] font-medium text-[#007AFF] hover:bg-neutral-100 cursor-pointer"
            >
              Tutti
            </button>
          )}

          {(onToggleFuel || onToggleParkings || onToggleMicromobility || onToggleWebcams) && (
            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-neutral-200" />
          )}

          {onToggleParkings && (
            <button
              type="button"
              onClick={onToggleParkings}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium transition cursor-pointer md:h-6 md:gap-1 md:rounded-lg md:px-1.5 md:text-[11px] ${
                showParkings
                  ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                  : 'text-neutral-400 hover:text-[#6E6E73]'
              }`}
              title="Parcheggi pubblici live"
            >
              <SquareParking className="h-3.5 w-3.5 md:h-3 md:w-3" />
              <span>Park</span>
            </button>
          )}

          {onToggleMicromobility && (
            <button
              type="button"
              onClick={onToggleMicromobility}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium transition cursor-pointer md:h-6 md:gap-1 md:rounded-lg md:px-1.5 md:text-[11px] ${
                showMicromobility
                  ? 'bg-[#ECFDF5] text-[#15803D]'
                  : 'text-neutral-400 hover:text-[#6E6E73]'
              }`}
              title="Sharing bici e monopattini"
            >
              <Bike className="h-3.5 w-3.5 md:h-3 md:w-3" />
              <span>Sharing</span>
            </button>
          )}

          {onToggleFuel && (
            <button
              type="button"
              onClick={onToggleFuel}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium transition cursor-pointer md:h-6 md:gap-1 md:rounded-lg md:px-1.5 md:text-[11px] ${
                showFuel
                  ? 'bg-[#FEF3C7] text-[#B45309]'
                  : 'text-neutral-400 hover:text-[#6E6E73]'
              }`}
              title="Prezzi carburanti MIMIT"
            >
              <Fuel className="h-3.5 w-3.5 md:h-3 md:w-3" />
              <span>Carb.</span>
            </button>
          )}

          {onToggleWebcams && (
            <button
              type="button"
              onClick={onToggleWebcams}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium transition cursor-pointer md:h-6 md:gap-1 md:rounded-lg md:px-1.5 md:text-[11px] ${
                showWebcams
                  ? 'bg-[#F0F9FF] text-[#0369A1]'
                  : 'text-neutral-400 hover:text-[#6E6E73]'
              }`}
              title="Webcam Live"
            >
              <Camera className="h-3.5 w-3.5 md:h-3 md:w-3" />
              <span>Cam</span>
            </button>
          )}
        </div>

        {/* Fuel Sub-selector only when Fuel layer enabled */}
        {showFuel && onFuelTypeChange && (
          <div className="pointer-events-auto inline-flex w-fit items-center gap-0.5 rounded-xl border border-neutral-200/90 bg-white/95 px-1 py-0.5 shadow-xs backdrop-blur-md">
            {(['Benzina', 'Gasolio', 'GPL', 'Metano'] as const).map((ft) => (
              <button
                key={ft}
                type="button"
                onClick={() => onFuelTypeChange(ft)}
                className={`h-6 rounded-lg px-2 text-[11px] font-medium transition cursor-pointer ${
                  fuelType === ft
                    ? 'bg-[#FEF3C7] text-[#92400E]'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                {ft}
              </button>
            ))}
            {onToggleFuelSelf && (
              <>
                <div className="mx-0.5 h-3.5 w-px bg-[#E5E7EB]" />
                <button
                  type="button"
                  onClick={onToggleFuelSelf}
                  className={`rounded-lg px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                    fuelSelfOnly
                      ? 'bg-[#ECFDF5] text-[#15803D]'
                      : 'text-[#5C6573] hover:text-[#14171C]'
                  }`}
                >
                  Self
                </button>
              </>
            )}
          </div>
        )}

        {cameraAltitude > 65_000 && (
          <div className="pointer-events-none inline-flex w-fit items-center rounded-lg border border-[#E5E7EB] bg-white/90 px-2.5 py-0.5 text-[11px] text-[#5C6573]">
            Avvicina la mappa per vedere bus urbani, fermate e carburanti
          </div>
        )}
      </div>

      {/* Centered Bottom City & Style Dock (Desktop) */}
      <div
        className={`pointer-events-none fixed bottom-4 left-4 z-20 hidden flex-col items-center gap-2 transition-all md:flex ${
          hasRightDrawer ? 'right-4 lg:right-[432px]' : 'right-4'
        }`}
      >
        {optionsOpen && (
          <div className="pointer-events-auto w-72 rounded-xl border border-[#E5E7EB] bg-white p-3 shadow-lg">
            <div className="mb-2 flex items-center justify-between border-b border-[#E5E7EB] pb-2">
              <span className="text-xs font-semibold text-[#14171C]">Impostazioni mappa</span>
              <span className="tnum text-[11px] text-[#5C6573]">
                {vehicles.length.toLocaleString('it-IT')} live ({totalActiveLayers} livelli)
              </span>
            </div>

            <div className="space-y-1 text-xs text-[#14171C]">
              {onToggle3dModels && (
                <button
                  type="button"
                  onClick={onToggle3dModels}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 hover:bg-[#F7F8FA] transition cursor-pointer"
                >
                  <span>Modelli 3D veicoli</span>
                  <span
                    className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition ${
                      show3dModels ? 'bg-[#1D4ED8] justify-end' : 'bg-[#D1D5DB] justify-start'
                    }`}
                  >
                    <span className="h-3 w-3 rounded-full bg-white shadow-2xs" />
                  </span>
                </button>
              )}

              {onToggleMapLabels && (
                <button
                  type="button"
                  onClick={onToggleMapLabels}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 hover:bg-[#F7F8FA] transition cursor-pointer"
                >
                  <span>Etichette veicoli</span>
                  <span
                    className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition ${
                      showMapLabels ? 'bg-[#1D4ED8] justify-end' : 'bg-[#D1D5DB] justify-start'
                    }`}
                  >
                    <span className="h-3 w-3 rounded-full bg-white shadow-2xs" />
                  </span>
                </button>
              )}

              <div className="pt-2 flex items-center justify-between gap-2 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => {
                    onResetFilters();
                    setOptionsOpen(false);
                  }}
                  className="flex-1 rounded-lg border border-[#E5E7EB] px-2.5 py-1 text-[11px] font-medium text-[#14171C] hover:bg-[#F7F8FA] cursor-pointer"
                >
                  Attiva tutti ({ALL_VEHICLE_TYPES.length})
                </button>
                {onResetPreferences && (
                  <button
                    type="button"
                    onClick={() => {
                      onResetPreferences();
                      setOptionsOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] px-2.5 py-1 text-[11px] font-medium text-[#5C6573] hover:bg-[#F7F8FA] hover:text-[#14171C] cursor-pointer"
                    title="Cancella preferiti, recenti e Casa/Lavoro"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                )}
              </div>

              <div className="mt-2 rounded-lg bg-[#F7F8FA] p-2 text-[11px] text-[#5C6573]">
                <div className="mb-1 flex items-center gap-1 font-medium text-[#14171C]">
                  <Keyboard className="h-3 w-3" />
                  Scorciatoie tastiera
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]">
                  <span>Ctrl+K / Cerca</span>
                  <span>P / Percorsi</span>
                  <span>N / Vicino</span>
                  <span>L / Posizione</span>
                  <span>3 / Vista 3D</span>
                  <span>Esc / Chiudi</span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto no-scrollbar rounded-xl border border-[#E5E7EB] bg-white px-2 py-1 shadow-xs">
          {REGION_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => onFlyToPreset(preset)}
              className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-[#5C6573] transition hover:bg-[#F7F8FA] hover:text-[#14171C] cursor-pointer"
            >
              {preset.label}
            </button>
          ))}

          <div className="mx-1 h-4 w-px shrink-0 bg-[#E5E7EB]" />

          <div
            className="flex shrink-0 items-center gap-0.5 rounded-lg bg-[#F7F8FA] p-0.5"
            role="group"
            aria-label="Stile mappa"
          >
            {MAP_STYLE_OPTIONS.map((opt) => {
              const active = mapStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onMapStyleChange(opt.id)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-white text-[#14171C] shadow-2xs'
                      : 'text-[#5C6573] hover:text-[#14171C]'
                  }`}
                >
                  {opt.id === '3d' && <Layers className="h-3 w-3 text-[#5C6573]" />}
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
              className={`ml-0.5 inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#E5E7EB] px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                locatingUser
                  ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#93C5FD] animate-pulse'
                  : 'text-[#5C6573] hover:bg-[#F7F8FA] hover:text-[#14171C]'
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
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
              optionsOpen
                ? 'bg-[#14171C] text-white'
                : 'text-[#5C6573] hover:bg-[#F7F8FA] hover:text-[#14171C]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Opzioni</span>
          </button>
        </div>
      </div>

      {/* Dedicated Mobile Bottom Dock & Full-Width Map/City Popover */}
      {!hasRightDrawer && (
        <div className="pointer-events-none fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 flex flex-col gap-2 md:hidden">
          {optionsOpen && (
            <div className="pointer-events-auto max-h-[62dvh] overflow-y-auto overscroll-contain rounded-2xl border border-neutral-200/90 bg-white/95 p-4 shadow-xl backdrop-blur-xl">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <div className="text-[14px] font-semibold text-[#1D1D1F]">Città e stile mappa</div>
                  <div className="text-[11.5px] tabular-nums text-[#6E6E73]">
                    {vehicles.length.toLocaleString('it-IT')} mezzi live · {totalActiveLayers} livelli attivi
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOptionsOpen(false)}
                  aria-label="Chiudi opzioni mappa"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-neutral-100 text-[#6E6E73] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Map style switcher */}
              <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-neutral-100 p-1">
                {MAP_STYLE_OPTIONS.map((opt) => {
                  const active = mapStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onMapStyleChange(opt.id)}
                      className={`min-h-[38px] rounded-lg px-2 py-1.5 text-[12.5px] font-medium transition cursor-pointer ${
                        active
                          ? 'bg-white text-[#1D1D1F] shadow-xs font-semibold'
                          : 'text-[#6E6E73]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Quick-jump city pills */}
              <div className="mb-3">
                <div className="mb-1.5 text-[11.5px] font-medium text-[#6E6E73]">Vai a una città</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {REGION_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        onFlyToPreset(preset);
                        setOptionsOpen(false);
                      }}
                      className="min-h-[36px] rounded-xl border border-neutral-200/80 bg-neutral-50 px-2 py-1.5 text-[12.5px] font-medium text-[#1D1D1F] active:bg-neutral-200/70 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Toggles */}
              <div className="space-y-1.5 border-t border-neutral-100 pt-2.5 text-[13px] text-[#1D1D1F]">
                {onToggle3dModels && (
                  <button
                    type="button"
                    onClick={onToggle3dModels}
                    className="flex min-h-[40px] w-full items-center justify-between rounded-xl px-2 py-1.5 active:bg-neutral-100 cursor-pointer"
                  >
                    <span>Modelli 3D veicoli</span>
                    <span
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                        show3dModels ? 'bg-[#007AFF] justify-end' : 'bg-neutral-300 justify-start'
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
                    className="flex min-h-[40px] w-full items-center justify-between rounded-xl px-2 py-1.5 active:bg-neutral-100 cursor-pointer"
                  >
                    <span>Etichette veicoli</span>
                    <span
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                        showMapLabels ? 'bg-[#007AFF] justify-end' : 'bg-neutral-300 justify-start'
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
                      onResetFilters();
                      setOptionsOpen(false);
                    }}
                    className="min-h-[40px] flex-1 rounded-xl border border-neutral-200 bg-neutral-50 px-3 text-[12.5px] font-medium text-[#1D1D1F] cursor-pointer"
                  >
                    Mostra tutti i mezzi
                  </button>
                  {onResetPreferences && (
                    <button
                      type="button"
                      onClick={() => {
                        onResetPreferences();
                        setOptionsOpen(false);
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-neutral-200 px-3 text-[12.5px] font-medium text-[#6E6E73] cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 4-Action Ergonomic Mobile Dock */}
          <nav
            aria-label="Azioni rapide mappa"
            className="pointer-events-auto grid grid-cols-4 gap-1 rounded-2xl border border-neutral-200/90 bg-white/95 p-1.5 shadow-[0_8px_24px_rgba(15,23,42,0.12)] backdrop-blur-xl"
          >
            {onOpenPlanner && (
              <button
                type="button"
                onClick={() => {
                  setOptionsOpen(false);
                  onOpenPlanner();
                }}
                className={`flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition cursor-pointer ${
                  plannerOpen
                    ? 'bg-[#007AFF] text-white shadow-xs'
                    : 'text-[#1D1D1F] active:bg-neutral-100'
                }`}
              >
                <Route className="h-4.5 w-4.5" />
                <span>Percorsi</span>
              </button>
            )}
            {onOpenNearby && (
              <button
                type="button"
                onClick={() => {
                  setOptionsOpen(false);
                  onOpenNearby();
                }}
                className={`flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition cursor-pointer ${
                  nearbyOpen
                    ? 'bg-[#007AFF] text-white shadow-xs'
                    : 'text-[#1D1D1F] active:bg-neutral-100'
                }`}
              >
                <Compass className="h-4.5 w-4.5" />
                <span>Vicino</span>
              </button>
            )}
            {onOpenTimetable && (
              <button
                type="button"
                onClick={() => {
                  setOptionsOpen(false);
                  onOpenTimetable();
                }}
                className={`flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition cursor-pointer ${
                  timetableOpen
                    ? 'bg-[#007AFF] text-white shadow-xs'
                    : 'text-[#1D1D1F] active:bg-neutral-100'
                }`}
              >
                <CalendarClock className="h-4.5 w-4.5" />
                <span>Orari</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setOptionsOpen((prev) => !prev)}
              className={`flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition cursor-pointer ${
                optionsOpen
                  ? 'bg-[#1D1D1F] text-white'
                  : 'text-[#1D1D1F] active:bg-neutral-100'
              }`}
            >
              <SlidersHorizontal className="h-4.5 w-4.5" />
              <span>Mappa</span>
            </button>
          </nav>
        </div>
      )}
    </>
  );
}
