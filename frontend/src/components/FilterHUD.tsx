import { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Fuel,
  Layers,
  LocateFixed,
  MapPin,
  Plane,
  Bike,
  Search,
  SlidersHorizontal,
  SquareParking,
  X,
} from 'lucide-react';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  REGION_PRESETS,
} from '../config/theme';
import { searchAirports } from '../hooks/useAirportBoard';
import type { ConnectionStatus } from '../hooks/useLiveStream';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  AirportPin,
  FuelStationRecord,
  MapStopPin,
  MapStyle,
  ParkingRecord,
  RegionPreset,
  StoreStats,
  VehicleRecord,
  VehicleType,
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
  const [stopResults, setStopResults] = useState<MapStopPin[]>([]);
  const [airportResults, setAirportResults] = useState<AirportPin[]>([]);
  const [fuelResults, setFuelResults] = useState<FuelStationRecord[]>([]);
  const [parkingResults, setParkingResults] = useState<ParkingRecord[]>([]);
  const [optionsOpen, setOptionsOpen] = useState(false);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setStopResults([]);
      setAirportResults([]);
      setFuelResults([]);
      setParkingResults([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q });
        if (viewportCenter) {
          params.set('lat', String(viewportCenter.lat));
          params.set('lon', String(viewportCenter.lon));
        }
        const [stopsRes, apList, fuelRes, parkRes] = await Promise.all([
          fetch(`${API_HTTP_BASE}/api/stops/search?${params.toString()}`, {
            signal: controller.signal,
          }),
          searchAirports(q, controller.signal),
          showFuel
            ? fetch(`${API_HTTP_BASE}/api/fuel/search?${params.toString()}`, {
                signal: controller.signal,
              }).catch(() => null)
            : Promise.resolve(null),
          showParkings
            ? fetch(`${API_HTTP_BASE}/api/parkings/search?${params.toString()}`, {
                signal: controller.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (!controller.signal.aborted) {
          setAirportResults(apList);
          if (stopsRes.ok) {
            const json = (await stopsRes.json()) as { stops?: MapStopPin[] };
            setStopResults(json.stops ?? []);
          }
          if (fuelRes?.ok) {
            const fjson = (await fuelRes.json()) as { stations?: FuelStationRecord[] };
            setFuelResults(fjson.stations ?? []);
          } else if (!showFuel) {
            setFuelResults([]);
          }
          if (parkRes?.ok) {
            const pjson = (await parkRes.json()) as { parkings?: ParkingRecord[] };
            setParkingResults(pjson.parkings ?? []);
          } else if (!showParkings) {
            setParkingResults([]);
          }
        }
      } catch {
        // Ignore abort / transient errors
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [search, showFuel, showParkings, viewportCenter?.lat, viewportCenter?.lon]);

  const quickResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return vehicles.slice(0, 5);
  }, [search, vehicles]);

  return (
    <>
      {/* Minimal Top-Left Search & Category Strip */}
      <div className="pointer-events-none fixed top-4 left-4 z-20 flex flex-col gap-2 max-w-[calc(100vw-2rem)]">
        {/* Search Bar */}
        <div className="pointer-events-auto relative flex w-[320px] max-w-full items-center rounded-2xl border border-neutral-200 bg-[#ffffff] shadow-sm transition focus-within:border-neutral-400">
          <Search className="ml-3.5 h-3.5 w-3.5 shrink-0 text-neutral-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Cerca linea, volo, aeroporto o fermata..."
            className="w-full bg-transparent py-2.5 pr-2 pl-2.5 text-xs text-neutral-900 placeholder-neutral-400 outline-none"
          />
          {search ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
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

        {/* Search Dropdown (Airports + Stops + Fuel Stations + Parkings + Live Vehicles) */}
        {search.trim() && (airportResults.length > 0 || quickResults.length > 0 || stopResults.length > 0 || fuelResults.length > 0 || parkingResults.length > 0) && (
          <div className="pointer-events-auto w-[320px] max-w-full max-h-[55vh] overflow-y-auto rounded-2xl border border-neutral-200 bg-[#ffffff] shadow-md divide-y divide-neutral-100">
            {airportResults.map((ap) => (
              <button
                key={`ap-res-${ap.iata}`}
                type="button"
                onClick={() => onSelectAirportFromSearch?.(ap)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Plane className="h-3.5 w-3.5 shrink-0 text-[#E11D48]" />
                  <span className="truncate text-xs font-medium text-neutral-900">
                    {ap.name}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] font-semibold text-neutral-500">
                  {ap.iata}
                </span>
              </button>
            ))}

            {stopResults.map((s) => (
              <button
                key={`stop-res-${s.feedId}-${s.stopId}`}
                type="button"
                onClick={() => onSelectStopFromSearch?.(s)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 transition cursor-pointer"
              >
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
                  <span className="truncate text-xs font-medium text-neutral-900">
                    {s.stopName}
                  </span>
                </div>
                <span className="shrink-0 text-[10px] text-neutral-500">
                  {formatStopCityLabel(s.feedId)}
                  {s.stopCode ? ` · #${s.stopCode}` : ''}
                </span>
              </button>
            ))}

            {fuelResults.map((st) => {
              const best = st.prices.find((p) =>
                p.fuel.toLowerCase().includes((fuelType || 'benzina').toLowerCase()),
              ) ?? st.prices[0];
              return (
                <button
                  key={`fuel-res-${st.id}`}
                  type="button"
                  onClick={() => onSelectFuelFromSearch?.(st)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 transition cursor-pointer"
                >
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
            })}

            {parkingResults.map((pk) => (
              <button
                key={`pk-res-${pk.id}`}
                type="button"
                onClick={() => onSelectParkingFromSearch?.(pk)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 transition cursor-pointer"
              >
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
            ))}

            {quickResults.map((v) => {
              const opLogo = resolveOperatorLogo({
                vehicleType: v.type,
                operator: v.meta?.operator,
                callsign: v.callsign,
                line: v.meta?.routeId,
                routeId: v.meta?.rawRouteId,
                source: v.meta?.source,
              });
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onSelectFromSearch(v)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 transition cursor-pointer"
                >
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
                    <span className="truncate text-xs font-medium text-neutral-900">
                      {v.callsign}
                    </span>
                  </div>
                  <span className="shrink-0 text-[10px] text-neutral-500">
                    {v.meta?.city || v.meta?.operator || SHORT_LABELS[v.type]}
                  </span>
                </button>
              );
            })}
          </div>
        )}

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
