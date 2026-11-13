import { useEffect, useMemo, useState } from 'react';
import { Layers, MapPin, Plane, Search, X } from 'lucide-react';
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
  MapStopPin,
  MapStyle,
  RegionPreset,
  StoreStats,
  VehicleRecord,
  VehicleType,
} from '../types';
import { VehicleGlyph } from '../utils/vehicleIcons';

const FEED_CITY_LABELS: Record<string, string> = {
  'torino-gtt': 'Torino',
  'torino-metro': 'Torino Metro',
  'milano-atm': 'Milano',
  'roma-atac': 'Roma',
  'roma-metro': 'Roma Metro',
  trenitalia: 'Treni',
  rfi: 'Stazione RFI',
  'helsinki-hsl': 'Helsinki',
  'boston-mbta': 'Boston',
  'boston-mbta-bus': 'Boston',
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
  viewportCenter?: { lat: number; lon: number };
  stats: StoreStats;
  mapStyle: MapStyle;
  hasRightDrawer?: boolean;
  onMapStyleChange: (style: MapStyle) => void;
  onFlyToPreset: (preset: RegionPreset) => void;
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
  viewportCenter,
  stats,
  mapStyle,
  hasRightDrawer = false,
  onMapStyleChange,
  onFlyToPreset,
}: FilterHUDProps) {
  const [stopResults, setStopResults] = useState<MapStopPin[]>([]);
  const [airportResults, setAirportResults] = useState<AirportPin[]>([]);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setStopResults([]);
      setAirportResults([]);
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
        const [stopsRes, apList] = await Promise.all([
          fetch(`${API_HTTP_BASE}/api/stops/search?${params.toString()}`, {
            signal: controller.signal,
          }),
          searchAirports(q, controller.signal),
        ]);
        if (!controller.signal.aborted) {
          setAirportResults(apList);
          if (stopsRes.ok) {
            const json = (await stopsRes.json()) as { stops?: MapStopPin[] };
            setStopResults(json.stops ?? []);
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
  }, [search, viewportCenter?.lat, viewportCenter?.lon]);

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

        {/* Search Dropdown (Airports + Stops + Live Vehicles) */}
        {search.trim() && (airportResults.length > 0 || quickResults.length > 0 || stopResults.length > 0) && (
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
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-[#EA580C]" />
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

            {quickResults.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => onSelectFromSearch(v)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <VehicleGlyph
                    type={v.type}
                    isHelicopter={v.meta?.isHelicopter}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="truncate text-xs font-medium text-neutral-900">
                    {v.callsign}
                  </span>
                </div>
                <span className="shrink-0 text-[10px] text-neutral-500">
                  {v.meta?.city || v.meta?.operator || SHORT_LABELS[v.type]}
                </span>
              </button>
            ))}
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
        </div>
      </div>

      {/* Minimal Centered Bottom City & Layer Dock */}
      <div
        className={`pointer-events-none fixed bottom-4 left-4 z-20 flex justify-center transition-all ${
          hasRightDrawer ? 'right-4 lg:right-[392px]' : 'right-4'
        }`}
      >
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
        </div>
      </div>
    </>
  );
}
