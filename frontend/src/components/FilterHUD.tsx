import { useEffect, useMemo, useState } from 'react';
import { Layers, MapPin, Search, X } from 'lucide-react';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  REGION_PRESETS,
} from '../config/theme';
import type { ConnectionStatus } from '../hooks/useLiveStream';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  MapStopPin,
  MapStyle,
  RegionPreset,
  StoreStats,
  VehicleRecord,
  VehicleType,
} from '../types';
import { VehicleGlyph } from '../utils/vehicleIcons';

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
  viewportCenter?: { lat: number; lon: number };
  stats: StoreStats;
  mapStyle: MapStyle;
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
  viewportCenter,
  stats,
  mapStyle,
  onMapStyleChange,
  onFlyToPreset,
}: FilterHUDProps) {
  const [stopResults, setStopResults] = useState<MapStopPin[]>([]);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setStopResults([]);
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
        const res = await fetch(`${API_HTTP_BASE}/api/stops/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as { stops?: MapStopPin[] };
        setStopResults(json.stops ?? []);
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
        <div className="pointer-events-auto relative flex w-[320px] max-w-full items-center rounded-2xl border border-slate-200/90 bg-white/92 shadow-sm backdrop-blur-md transition focus-within:border-slate-300 focus-within:bg-white">
          <Search className="ml-3.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Cerca linea, volo, fermata o citta..."
            className="w-full bg-transparent py-2.5 pr-2 pl-2.5 text-xs text-slate-800 placeholder-slate-400 outline-none"
          />
          {search ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="mr-2.5 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              aria-label="Cancella ricerca"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <div
              className="mr-3 flex shrink-0 items-center gap-1.5 text-[11px] text-slate-400"
              title={`${stats.total.toLocaleString('it-IT')} mezzi attivi totali`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  status === 'connected' ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'
                }`}
              />
              <span className="font-mono text-[10px] text-slate-500">
                {vehicles.length.toLocaleString('it-IT')}
              </span>
            </div>
          )}
        </div>

        {/* Search Dropdown (Stops + Live Vehicles) */}
        {search.trim() && (quickResults.length > 0 || stopResults.length > 0) && (
          <div className="pointer-events-auto w-[320px] max-w-full max-h-[55vh] overflow-y-auto rounded-2xl border border-slate-200/90 bg-white/96 shadow-md backdrop-blur-md divide-y divide-slate-100">
            {stopResults.map((s) => (
              <button
                key={`stop-res-${s.feedId}-${s.stopId}`}
                type="button"
                onClick={() => onSelectStopFromSearch?.(s)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                  <span className="truncate text-xs font-medium text-slate-800">
                    {s.stopName}
                  </span>
                </div>
                <span className="shrink-0 text-[10px] text-slate-400">
                  {s.stopCode ? `#${s.stopCode}` : 'Fermata'}
                </span>
              </button>
            ))}

            {quickResults.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => onSelectFromSearch(v)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50 transition cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <VehicleGlyph
                    type={v.type}
                    isHelicopter={v.meta?.isHelicopter}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="truncate text-xs font-medium text-slate-800">
                    {v.callsign}
                  </span>
                </div>
                <span className="shrink-0 text-[10px] text-slate-400">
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
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-2xs backdrop-blur-md transition cursor-pointer ${
                  active
                    ? `${theme.pillActiveClass} bg-white/92`
                    : 'border-slate-200/80 bg-white/70 text-slate-400 hover:bg-white/90 hover:text-slate-600'
                }`}
              >
                <VehicleGlyph type={type} className="h-3.5 w-3.5 shrink-0" />
                <span>{SHORT_LABELS[type]}</span>
              </button>
            );
          })}

          {activeFilters.length < ALL_VEHICLE_TYPES.length && (
            <button
              type="button"
              onClick={onResetFilters}
              className="rounded-full border border-slate-200/80 bg-white/85 px-2.5 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 backdrop-blur-md cursor-pointer"
            >
              Tutti
            </button>
          )}
        </div>
      </div>

      {/* Minimal Centered Bottom City & Layer Dock */}
      <div className="pointer-events-none fixed bottom-4 inset-x-4 z-20 flex justify-center">
        <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-slate-200/90 bg-white/90 px-2 py-1 shadow-sm backdrop-blur-md">
          {REGION_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => onFlyToPreset(preset)}
              className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              {preset.label}
            </button>
          ))}

          <div className="mx-1 h-3.5 w-px shrink-0 bg-slate-200" />

          <div
            className="flex shrink-0 items-center gap-0.5 rounded-full bg-slate-100/80 p-0.5"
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
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {opt.id === '3d' && <Layers className="h-3 w-3 text-slate-400" />}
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
