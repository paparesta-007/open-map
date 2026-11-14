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

  return (
    <>
      {/* Minimal Top-Left Search & Category Strip */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-2 max-w-[calc(100vw-2rem)]">
        {/* Search Bar + Dropdown Container */}
        <div ref={searchBoxContainerRef} className="pointer-events-auto relative flex flex-col gap-2">
          <div className="flex w-[340px] max-w-full items-center rounded-2xl border border-neutral-200 bg-[#ffffff] shadow-sm transition focus-within:border-neutral-400">
            <Search className="ml-3.5 h-3.5 w-3.5 shrink-0 text-neutral-400" />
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
                } else if (e.key === 'Enter' && visibleItems[activeResultIdx]) {
                  e.preventDefault();
                  triggerItem(visibleItems[activeResultIdx]);
                } else if (e.key === 'Escape') {
                  setSearchFocused(false);
                  if (search) onSearchChange('');
                  inputRef.current?.blur();
                }
              }}
              placeholder="Cerca fermate, linee, targhe, indirizzi... (Ctrl+K)"
              className="w-full bg-transparent py-2.5 pr-2 pl-2.5 text-xs text-neutral-900 placeholder-neutral-400 outline-none"
            />
            {search ? (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  setSearchTab('all');
                  inputRef.current?.focus();
                }}
                className="mr-2.5 rounded-full p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800 cursor-pointer"
                aria-label="Cancella ricerca"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <div
                className="mr-3 flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-500"
                title={`${stats.total.toLocaleString('it-IT')} mezzi attivi totali`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    status === 'connected' ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
                  }`}
                />
                <span className="font-mono text-[10px] text-neutral-600">
                  {vehicles.length.toLocaleString('it-IT')}
                </span>
              </div>
            )}
          </div>

          {/* Empty-focus Quick Access Panel (A->B, Nearby, Timetable, Casa/Lavoro, Favorites, Recents) */}
          {searchFocused && !search.trim() && (
            <div className="w-[340px] max-w-full max-h-[58vh] overflow-y-auto rounded-2xl border border-neutral-200 bg-[#ffffff] p-2.5 shadow-lg">
              {(onOpenPlanner || onOpenNearby || onOpenTimetable) && (
                <div className="flex flex-wrap gap-1.5 pb-2 border-b border-neutral-100">
                  {onOpenPlanner && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchFocused(false);
                        onOpenPlanner();
                      }}
                      className="flex flex-1 min-w-[100px] items-center justify-center gap-1.5 rounded-xl bg-neutral-900 px-2.5 py-2 text-[11px] font-semibold text-white transition hover:bg-neutral-800 cursor-pointer"
                    >
                      <Navigation className="h-3 w-3" />
                      Percorso A → B
                    </button>
                  )}
                  {onOpenNearby && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchFocused(false);
                        onOpenNearby();
                      }}
                      className="flex flex-1 min-w-[95px] items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-[11px] font-semibold text-indigo-800 transition hover:bg-indigo-100 cursor-pointer"
                    >
                      <Compass className="h-3 w-3" />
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
                      className="flex flex-1 min-w-[95px] items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100 cursor-pointer"
                    >
                      <CalendarClock className="h-3 w-3" />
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
                      className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-[10px] font-semibold text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                    >
                      <Home className="h-3 w-3 text-emerald-600" />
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
                      className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-[10px] font-semibold text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                    >
                      <Briefcase className="h-3 w-3 text-blue-600" />
                      Lavoro
                    </button>
                  )}
                </div>
              )}

              {favorites.length > 0 && (
                <div className="mt-2.5">
                  <div className="px-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                    Preferiti ({favorites.length})
                  </div>
                  <div className="mt-1 space-y-0.5">
                    {favorites.slice(0, 5).map((fav) => (
                      <button
                        key={fav.id}
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onSelectFavorite?.(fav);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-neutral-50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" />
                          <span className="truncate text-xs font-medium text-neutral-800">
                            {fav.title}
                          </span>
                        </div>
                        {fav.subtitle && (
                          <span className="shrink-0 text-[10px] text-neutral-400 truncate max-w-[100px]">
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
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                      Recenti
                    </span>
                    {onClearRecentSearches && (
                      <button
                        type="button"
                        onClick={onClearRecentSearches}
                        className="inline-flex items-center gap-0.5 text-[10px] text-neutral-400 hover:text-neutral-700 cursor-pointer"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                        Cancella
                      </button>
                    )}
                  </div>
                  <div className="mt-1 space-y-0.5">
                    {recentSearches.slice(0, 5).map((rec) => (
                      <button
                        key={rec.id}
                        type="button"
                        onClick={() => {
                          setSearchFocused(false);
                          onSelectFavorite?.(rec);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-neutral-50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Clock className="h-3 w-3 shrink-0 text-neutral-400" />
                          <span className="truncate text-xs text-neutral-700">{rec.title}</span>
                        </div>
                        {rec.subtitle && (
                          <span className="shrink-0 text-[10px] text-neutral-400 truncate max-w-[100px]">
                            {rec.subtitle}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {favorites.length === 0 && recentSearches.length === 0 && !homePlace && !workPlace && (
                <p className="mt-2 px-1 text-[11px] text-neutral-500">
                  Digita almeno 2 caratteri per cercare fermate, linee GTFS, voli, targhe, parcheggi, distributori o indirizzi.
                </p>
              )}
            </div>
          )}

          {/* Unified Multi-Category Search Dropdown */}
          {searchFocused && search.trim().length >= 2 && (
            <div className="w-[340px] max-w-full max-h-[58vh] flex flex-col rounded-2xl border border-neutral-200 bg-[#ffffff] shadow-lg overflow-hidden">
              {/* Filter Tabs */}
              <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-neutral-100 bg-neutral-50/70 px-2 py-1.5">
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
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                        active
                          ? 'bg-neutral-900 text-white'
                          : 'bg-white text-neutral-600 border border-neutral-200 hover:bg-neutral-100'
                      }`}
                    >
                      {tab.label} ({count})
                    </button>
                  );
                })}
              </div>

              {/* Results List */}
              <div className="overflow-y-auto divide-y divide-neutral-100">
                {searchLoading && visibleItems.length === 0 && (
                  <div className="px-3 py-4 text-center text-xs text-neutral-500">
                    Ricerca globale in corso...
                  </div>
                )}

                {!searchLoading && visibleItems.length === 0 && (
                  <div className="px-3 py-4 text-center text-xs text-neutral-500">
                    Nessun risultato trovato per «{search.trim()}».
                  </div>
                )}

                {visibleItems.map((entry, idx) => {
                  const isHighlighted = idx === activeResultIdx;
                  const rowCls = `flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition cursor-pointer ${
                    isHighlighted ? 'bg-neutral-100' : 'hover:bg-neutral-50'
                  }`;

                  if (entry.kind === 'airport') {
                    const ap = entry.item;
                    return (
                      <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                        <div className="flex items-center gap-2 min-w-0">
                          <Plane className="h-3.5 w-3.5 shrink-0 text-[#E11D48]" />
                          <span className="truncate text-xs font-medium text-neutral-900">{ap.name}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] font-semibold text-neutral-500">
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
                            className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-bold border ${CATEGORY_THEMES[rt.vehicleType].badgeClass}`}
                          >
                            {rt.line}
                          </span>
                          <span className="truncate text-xs font-medium text-neutral-900">
                            {rt.longName || `${rt.operator} ${rt.line}`}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] text-neutral-500">
                          {rt.city}
                          {rt.liveCount > 0 ? ` · ${rt.liveCount} live` : ''}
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
                          <span className="truncate text-xs font-medium text-neutral-900">{s.stopName}</span>
                        </div>
                        <span className="shrink-0 text-[10px] text-neutral-500">
                          {formatStopCityLabel(s.feedId)}
                          {s.stopCode ? ` · #${s.stopCode}` : ''}
                        </span>
                      </button>
                    );
                  }

                  if (entry.kind === 'place') {
                    const pl = entry.item;
                    return (
                      <button key={entry.key} type="button" onClick={() => triggerItem(entry)} className={rowCls}>
                        <div className="flex items-center gap-2 min-w-0">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-neutral-900">{pl.name}</div>
                            {pl.subtitle && (
                              <div className="truncate text-[10px] text-neutral-400">{pl.subtitle}</div>
                            )}
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700">
                          Luogo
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
                          <Fuel className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
                          <span className="truncate text-xs font-medium text-neutral-900">
                            {st.brand} · {st.city || st.name}
                          </span>
                        </div>
                        {best && (
                          <span className="shrink-0 font-mono text-[10px] font-bold text-amber-800">
                            {best.price.toFixed(3)}€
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
                          <SquareParking className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                          <span className="truncate text-xs font-medium text-neutral-900">
                            {pk.name} · {pk.city}
                          </span>
                        </div>
                        {pk.freeSpots !== null && (
                          <span
                            className={`shrink-0 font-mono text-[10px] font-bold ${
                              pk.availability === 'full'
                                ? 'text-red-600'
                                : pk.availability === 'low'
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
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
                          <Bike className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <span className="truncate text-xs font-medium text-neutral-900">
                            {mm.operator} · {mm.name || mm.city}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] font-medium text-emerald-700">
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
                          <Camera className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                          <span className="truncate text-xs font-medium text-neutral-900">{wc.title}</span>
                        </div>
                        <span className="shrink-0 text-[10px] text-neutral-500">{wc.city}</span>
                      </button>
                    );
                  }

                  // Live vehicle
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
                        <span className="truncate text-xs font-medium text-neutral-900">{v.callsign}</span>
                      </div>
                      <span className="shrink-0 text-[10px] text-neutral-500">
                        {v.meta?.city || v.meta?.operator || SHORT_LABELS[v.type]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Minimal Horizontal Category Chips */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
          {ALL_VEHICLE_TYPES.map((type) => {
            const theme = CATEGORY_THEMES[type];
            const active = activeFilters.includes(type);

            return (
              <button
                key={type}
                type="button"
                onClick={() => onToggleFilter(type)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-2xs transition cursor-pointer ${
                  active
                    ? theme.pillActiveClass
                    : 'border-neutral-200 bg-[#ffffff] text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800'
                }`}
              >
                <VehicleGlyph
                  type={type}
                  inverted={active}
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span>{SHORT_LABELS[type]}</span>
              </button>
            );
          })}

          {activeFilters.length < ALL_VEHICLE_TYPES.length && (
            <button
              type="button"
              onClick={onResetFilters}
              className="rounded-full border border-neutral-200 bg-[#ffffff] px-2.5 py-1 text-[11px] font-medium text-neutral-600 hover:text-neutral-900 cursor-pointer"
            >
              Tutti
            </button>
          )}

          {onToggleFuel && (
            <button
              type="button"
              onClick={onToggleFuel}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-2xs transition cursor-pointer ${
                showFuel
                  ? 'border-[#CA8A04] bg-[#FACC15] text-neutral-950 font-semibold'
                  : 'border-neutral-200 bg-[#ffffff] text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800'
              }`}
              title="Prezzi carburanti MIMIT (zoom città)"
            >
              <Fuel className="h-3.5 w-3.5 shrink-0" />
              <span>Benzina</span>
            </button>
          )}

          {onToggleParkings && (
            <button
              type="button"
              onClick={onToggleParkings}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-2xs transition cursor-pointer ${
                showParkings
                  ? 'border-blue-700 bg-blue-600 text-white font-semibold'
                  : 'border-neutral-200 bg-[#ffffff] text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800'
              }`}
              title="Parcheggi pubblici live (posti liberi e occupati)"
            >
              <SquareParking className="h-3.5 w-3.5 shrink-0" />
              <span>Parcheggi</span>
            </button>
          )}

          {onToggleMicromobility && (
            <button
              type="button"
              onClick={onToggleMicromobility}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-2xs transition cursor-pointer ${
                showMicromobility
                  ? 'border-emerald-700 bg-emerald-600 text-white font-semibold'
                  : 'border-neutral-200 bg-[#ffffff] text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800'
              }`}
              title="Monopattini e bici in sharing live (GBFS: Lime, Dott, Bird, Cooltra, BikeMi)"
            >
              <Bike className="h-3.5 w-3.5 shrink-0" />
              <span>Sharing</span>
            </button>
          )}

          {onToggleWebcams && (
            <button
              type="button"
              onClick={onToggleWebcams}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-2xs transition cursor-pointer ${
                showWebcams
                  ? 'border-sky-600 bg-sky-600 text-white font-semibold'
                  : 'border-neutral-200 bg-[#ffffff] text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800'
              }`}
              title="Webcam Live Italia & Mondo"
            >
              <Camera className="h-3.5 w-3.5 shrink-0" />
              <span>Webcam</span>
            </button>
          )}

          {onOpenPlanner && (
            <button
              type="button"
              onClick={onOpenPlanner}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold shadow-2xs transition cursor-pointer ${
                plannerOpen
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-300 bg-[#ffffff] text-neutral-800 hover:border-neutral-500 hover:bg-neutral-50'
              }`}
              title="Pianifica percorso A→B con mezzi, auto, bici, sharing e aerei (Tasto P)"
            >
              <Route className="h-3.5 w-3.5 shrink-0" />
              <span>Percorso A→B</span>
            </button>
          )}

          {onOpenNearby && (
            <button
              type="button"
              onClick={onOpenNearby}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold shadow-2xs transition cursor-pointer ${
                nearbyOpen
                  ? 'border-indigo-700 bg-indigo-600 text-white'
                  : 'border-neutral-200 bg-[#ffffff] text-neutral-700 hover:bg-neutral-50 hover:text-indigo-700'
              }`}
              title="Fermate, parcheggi, distributori e sharing intorno al centro mappa (Tasto N)"
            >
              <Compass className="h-3.5 w-3.5 shrink-0" />
              <span>Vicino a te</span>
            </button>
          )}

          {onOpenTimetable && (
            <button
              type="button"
              onClick={onOpenTimetable}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold shadow-2xs transition cursor-pointer ${
                timetableOpen
                  ? 'border-amber-700 bg-amber-600 text-white'
                  : 'border-neutral-200 bg-[#ffffff] text-neutral-700 hover:bg-neutral-50 hover:text-amber-800'
              }`}
              title="Orari completi di tutti i mezzi: Bus, Tram, Metro, Treni e Navi (Tasto O)"
            >
              <CalendarClock className="h-3.5 w-3.5 shrink-0" />
              <span>Orari mezzi</span>
            </button>
          )}
        </div>

        {cameraAltitude > 22_000 && (
          <div className="pointer-events-none inline-flex w-fit items-center rounded-full border border-neutral-200/80 bg-[#ffffff]/90 px-2.5 py-0.5 text-[10px] font-medium text-neutral-500 shadow-2xs backdrop-blur-xs">
            Vista media: Aerei e Treni · Zooma per Bus, Navi e Benzina
          </div>
        )}

        {showFuel && onFuelTypeChange && (
          <div className="pointer-events-auto flex flex-wrap items-center gap-1">
            {(['Benzina', 'Gasolio', 'GPL', 'Metano'] as const).map((ft) => {
              const selected = fuelType === ft;
              return (
                <button
                  key={ft}
                  type="button"
                  onClick={() => onFuelTypeChange(ft)}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                    selected
                      ? 'border-yellow-600 bg-yellow-100 text-yellow-950'
                      : 'border-neutral-200 bg-[#ffffff]/95 text-neutral-600 hover:bg-neutral-50'
                  }`}
                >
                  {ft}
                </button>
              );
            })}
            {onToggleFuelSelf && (
              <button
                type="button"
                onClick={onToggleFuelSelf}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                  fuelSelfOnly
                    ? 'border-emerald-700 bg-emerald-100 text-emerald-900'
                    : 'border-neutral-200 bg-[#ffffff]/95 text-neutral-600 hover:bg-neutral-50'
                }`}
              >
                Self
              </button>
            )}
          </div>
        )}
      </div>

      {/* Minimal Centered Bottom City & Layer Dock */}
      <div
        className={`pointer-events-none fixed bottom-4 left-4 z-20 flex flex-col items-center gap-2 transition-all ${
          hasRightDrawer ? 'right-4 lg:right-[392px]' : 'right-4'
        }`}
      >
        {optionsOpen && (
          <div className="pointer-events-auto w-72 rounded-2xl border border-neutral-200 bg-[#ffffff] p-3 shadow-md">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                Opzioni mappa
              </span>
              <span className="font-mono text-[10px] font-medium text-neutral-500">
                {vehicles.length.toLocaleString('it-IT')} live
              </span>
            </div>

            <div className="space-y-1.5 text-xs text-neutral-800">
              {onToggle3dModels && (
                <button
                  type="button"
                  onClick={onToggle3dModels}
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 hover:bg-neutral-50 transition cursor-pointer"
                >
                  <span>Modelli 3D veicoli</span>
                  <span
                    className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition ${
                      show3dModels ? 'bg-neutral-900 justify-end' : 'bg-neutral-300 justify-start'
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
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 hover:bg-neutral-50 transition cursor-pointer"
                >
                  <span>Etichette veicoli</span>
                  <span
                    className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition ${
                      showMapLabels ? 'bg-neutral-900 justify-end' : 'bg-neutral-300 justify-start'
                    }`}
                  >
                    <span className="h-3 w-3 rounded-full bg-white shadow-2xs" />
                  </span>
                </button>
              )}

              <div className="pt-1 flex items-center justify-between gap-2 border-t border-neutral-100">
                <button
                  type="button"
                  onClick={() => {
                    onResetFilters();
                    setOptionsOpen(false);
                  }}
                  className="flex-1 rounded-lg border border-neutral-200 px-2.5 py-1 text-[11px] font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                >
                  Mostra tutti ({ALL_VEHICLE_TYPES.length})
                </button>
                {onResetPreferences && (
                  <button
                    type="button"
                    onClick={() => {
                      onResetPreferences();
                      setOptionsOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2 py-1 text-[11px] font-medium text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 cursor-pointer"
                    title="Cancella preferiti, recenti e Casa/Lavoro"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                )}
              </div>

              <div className="mt-2 rounded-xl border border-neutral-100 bg-neutral-50/80 p-2 text-[10px] text-neutral-600">
                <div className="mb-1 flex items-center gap-1 font-semibold text-neutral-700">
                  <Keyboard className="h-3 w-3" />
                  Scorciatoie tastiera
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[9.5px]">
                  <span>Ctrl+K / / · Cerca</span>
                  <span>P · Percorso A→B</span>
                  <span>N · Vicino a te</span>
                  <span>L · Mia posizione</span>
                  <span>3 · Modelli 3D</span>
                  <span>Esc · Chiudi tutto</span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-neutral-200 bg-[#ffffff] px-2 py-1 shadow-sm">
          {REGION_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => onFlyToPreset(preset)}
              className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 hover:text-neutral-950 cursor-pointer"
            >
              {preset.label}
            </button>
          ))}

          <div className="mx-1 h-3.5 w-px shrink-0 bg-neutral-200" />

          <div
            className="flex shrink-0 items-center gap-0.5 rounded-full bg-neutral-100 p-0.5"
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
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-[#ffffff] text-neutral-900 shadow-2xs'
                      : 'text-neutral-600 hover:text-neutral-900'
                  }`}
                >
                  {opt.id === '3d' && <Layers className="h-3 w-3 text-neutral-500" />}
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
              className={`ml-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border border-neutral-200 px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                locatingUser
                  ? 'bg-sky-50 text-sky-700 border-sky-300 animate-pulse'
                  : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950'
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
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              optionsOpen
                ? 'bg-neutral-900 text-white'
                : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Opzioni</span>
          </button>
        </div>
      </div>
    </>
  );
}
