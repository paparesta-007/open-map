import { useEffect, useState } from 'react';
import {
  Bike,
  ChevronRight,
  Fuel,
  LocateFixed,
  Navigation,
  Plane,
  RefreshCw,
  SquareParking,
  X,
} from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  AirportPin,
  FuelStationRecord,
  MapStopPin,
  MicromobilityRecord,
  NearbyHubResponse,
  ParkingRecord,
  TripPlannerPoint,
  VehicleType,
} from '../types';
import { formatCompactMinutes } from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { ResponsiveSheet } from './ResponsiveSheet';

interface NearbyHubPanelProps {
  center: { lat: number; lon: number };
  onSelectStop: (stop: MapStopPin) => void;
  onSelectFuel: (station: FuelStationRecord) => void;
  onSelectParking: (parking: ParkingRecord) => void;
  onSelectMicromobility: (item: MicromobilityRecord) => void;
  onSelectAirport: (airport: AirportPin) => void;
  onPlanTo: (pt: TripPlannerPoint) => void;
  onClose: () => void;
}

type NearbyTab = 'stops' | 'services';
type FuelOption = 'Benzina' | 'Gasolio' | 'GPL' | 'Metano';

const FUEL_OPTIONS: Array<{ id: FuelOption; label: string }> = [
  { id: 'Benzina', label: 'Benzina' },
  { id: 'Gasolio', label: 'Diesel' },
  { id: 'GPL', label: 'GPL' },
  { id: 'Metano', label: 'Metano' },
];

const MODE_SHORT_LABEL: Record<VehicleType, string> = {
  metro: 'Metro',
  tram: 'Tram',
  train: 'Treno',
  bus: 'Bus',
  ship: 'Nave',
  aircraft: 'Aereo',
};

const STOP_MODE_ORDER: VehicleType[] = ['metro', 'tram', 'train', 'bus', 'ship', 'aircraft'];

function resolveStopModes(st: NearbyHubResponse['stops'][number]): VehicleType[] {
  const seen = new Set<VehicleType>();
  if (Array.isArray(st.vehicleTypes)) {
    for (const t of st.vehicleTypes) {
      if (t in CATEGORY_THEMES) seen.add(t);
    }
  }
  if (st.vehicleType && st.vehicleType in CATEGORY_THEMES) {
    seen.add(st.vehicleType);
  }
  if (Array.isArray(st.nextArrivals)) {
    for (const arr of st.nextArrivals) {
      if (arr.vehicleType && arr.vehicleType in CATEGORY_THEMES) {
        seen.add(arr.vehicleType);
      }
    }
  }
  const ordered = STOP_MODE_ORDER.filter((m) => seen.has(m));
  return ordered.length > 0 ? ordered : ['bus'];
}

function formatStopModesLabel(modes: VehicleType[]): string {
  const labels = modes.map((m) => MODE_SHORT_LABEL[m] ?? m);
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} e ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`;
}

export function NearbyHubPanel({
  center,
  onSelectStop,
  onSelectFuel,
  onSelectParking,
  onSelectMicromobility,
  onSelectAirport,
  onPlanTo,
  onClose,
}: NearbyHubPanelProps) {
  const [activeTab, setActiveTab] = useState<NearbyTab>('stops');
  const [sourceMode, setSourceMode] = useState<'map' | 'gps'>('map');
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [radiusMeters, setRadiusMeters] = useState<number>(1000);
  const [fuelType, setFuelType] = useState<FuelOption>('Benzina');
  const [data, setData] = useState<NearbyHubResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const activeCoords = sourceMode === 'gps' && gpsCoords ? gpsCoords : center;

  const fetchNearby = async (coords: { lat: number; lon: number }, rad: number, fuel: string) => {
    setLoading(true);
    try {
      const res = await fetch(
        `${API_HTTP_BASE}/api/nearby?lat=${coords.lat}&lon=${coords.lon}&radius=${rad}&fuelType=${encodeURIComponent(fuel)}`,
      );
      if (res.ok) {
        const json = (await res.json()) as NearbyHubResponse;
        setData(json);
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchNearby(activeCoords, radiusMeters, fuelType);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Math.round(activeCoords.lat * 250), Math.round(activeCoords.lon * 250), radiusMeters, sourceMode, fuelType]);

  const handleUseGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        setSourceMode('gps');
      },
      () => {
        setSourceMode('map');
      },
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 60_000 },
    );
  };

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel="Punti vicini a te">
      {/* Compact Liquid Glass Header */}
      <div
        data-sheet-header
        className="shrink-0 border-b border-black/[0.06] px-3.5 pt-2.5 pb-2.5 sm:px-5 sm:pt-4 sm:pb-3.5 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[18px] font-semibold tracking-tight text-[#1D1D1F]">
            Vicino a te
          </h2>

          <div className="flex items-center gap-1.5">
            <div className="liquid-glass-well inline-flex items-center gap-0.5 rounded-xl p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setSourceMode('map')}
                className={`rounded-[9px] px-2 py-1 font-medium cursor-pointer transition ${
                  sourceMode === 'map'
                    ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                Mappa
              </button>
              <button
                type="button"
                onClick={handleUseGps}
                className={`inline-flex items-center gap-1 rounded-[9px] px-2 py-1 font-medium cursor-pointer transition ${
                  sourceMode === 'gps'
                    ? 'bg-[#007AFF] text-white shadow-xs'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                <LocateFixed className="h-3 w-3" />
                GPS
              </button>
            </div>

            <button
              type="button"
              onClick={() => void fetchNearby(activeCoords, radiusMeters, fuelType)}
              title="Aggiorna"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi pannello intorno a te"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-[#636366] hover:bg-black/[0.1] hover:text-[#1D1D1F] transition cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Row 2: Tab switcher (Fermate | Servizi) + Radius segmented well */}
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div className="liquid-glass-well inline-flex items-center gap-0.5 rounded-xl p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setActiveTab('stops')}
              className={`rounded-[9px] px-3 py-1 transition cursor-pointer ${
                activeTab === 'stops'
                  ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                  : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
              }`}
            >
              Fermate
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('services')}
              className={`rounded-[9px] px-3 py-1 transition cursor-pointer ${
                activeTab === 'services'
                  ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                  : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
              }`}
            >
              Servizi
            </button>
          </div>

          <div className="liquid-glass-well inline-flex items-center gap-0.5 rounded-xl p-0.5 text-[11.5px] tabular-nums">
            {[500, 1000, 2000].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRadiusMeters(r)}
                className={`rounded-[9px] px-2 py-1 transition cursor-pointer ${
                  radiusMeters === r
                    ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                    : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                {r >= 1000 ? `${r / 1000}km` : `${r}m`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 sm:px-5 sm:py-3.5 space-y-2.5">
        {loading && !data ? (
          <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
            Scansione zona in corso…
          </div>
        ) : !data ? null : activeTab === 'stops' ? (
          /* Tab 1: Stops-First */
          data.stops.length === 0 ? (
            <div className="rounded-2xl border border-black/[0.06] bg-white/75 backdrop-blur-md p-5 text-center space-y-3">
              <p className="text-[13px] text-[#6E6E73]">
                Nessuna fermata rilevata entro {radiusMeters >= 1000 ? `${radiusMeters / 1000} km` : `${radiusMeters} m`}.
              </p>
              {radiusMeters < 2000 && (
                <button
                  type="button"
                  onClick={() => setRadiusMeters(2000)}
                  className="inline-flex items-center rounded-full bg-[#007AFF] px-4 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#0066D6] transition cursor-pointer"
                >
                  Amplia a 2 km
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {data.stops.map((st) => {
                const walkMin = Math.max(1, Math.round(st.distanceMeters / 76));
                const nextRows = st.nextArrivals ? st.nextArrivals.slice(0, 4) : [];
                const stopModes = resolveStopModes(st);
                const modesLabel = formatStopModesLabel(stopModes);
                return (
                  <div
                    key={`${st.feedId}:${st.stopId}`}
                    className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md"
                  >
                    {/* Stop Header */}
                    <div className="flex items-center justify-between gap-2 px-3.5 py-3">
                      <button
                        type="button"
                        onClick={() => onSelectStop(st)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer group"
                      >
                        {stopModes.length === 1 ? (
                          <span
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl shadow-2xs"
                            style={{
                              backgroundColor: CATEGORY_THEMES[stopModes[0]].hex,
                              color: '#FFFFFF',
                            }}
                            title={modesLabel}
                          >
                            <VehicleGlyph type={stopModes[0]} inverted className="h-4 w-4" />
                          </span>
                        ) : (
                          <span
                            className="flex shrink-0 items-center gap-1"
                            title={modesLabel}
                          >
                            {stopModes.slice(0, 2).map((mode) => (
                              <span
                                key={mode}
                                className="flex h-7 w-7 items-center justify-center rounded-lg shadow-2xs"
                                style={{
                                  backgroundColor: CATEGORY_THEMES[mode].hex,
                                  color: '#FFFFFF',
                                }}
                              >
                                <VehicleGlyph type={mode} inverted className="h-3.5 w-3.5" />
                              </span>
                            ))}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold text-[#1D1D1F] group-hover:text-[#007AFF] transition">
                            {st.stopName}
                          </div>
                          <div className="mt-0.5 truncate text-[12px] tabular-nums text-[#6E6E73]">
                            <span className="font-medium text-[#3A3A3C]">{modesLabel}</span>
                            {' · '}
                            {walkMin} min a piedi · {st.distanceMeters} m
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onPlanTo({
                              lat: st.lat,
                              lon: st.lon,
                              name: st.stopName,
                              stopId: st.stopId,
                              feedId: st.feedId,
                            })
                          }
                          title="Calcola percorso fino alla fermata"
                          aria-label={`Vai a ${st.stopName}`}
                          className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.05] text-[#1D1D1F] hover:bg-[#007AFF] hover:text-white transition cursor-pointer"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectStop(st)}
                          aria-label={`Apri arrivi ${st.stopName}`}
                          className="flex h-6 w-5 items-center justify-center text-[#C7C7CC] hover:text-[#6E6E73] cursor-pointer"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Aligned Next Departures */}
                    {nextRows.length > 0 && (
                      <div className="border-t border-black/[0.05] divide-y divide-black/[0.04]">
                        {nextRows.map((arr, aIdx) => {
                          const theme = CATEGORY_THEMES[arr.vehicleType];
                          const isLive = arr.realTimeMs != null;
                          const eta = formatCompactMinutes(arr.realTimeMs ?? arr.scheduledTimeMs);
                          return (
                            <button
                              key={`${arr.line}-${aIdx}`}
                              type="button"
                              onClick={() => onSelectStop(st)}
                              className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2 text-left hover:bg-black/[0.025] transition cursor-pointer"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span
                                  className="inline-flex min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-[11px] font-bold leading-none whitespace-nowrap"
                                  style={{
                                    backgroundColor: theme.hex,
                                    color: '#FFFFFF',
                                    borderColor: theme.strokeHex,
                                  }}
                                >
                                  <VehicleGlyph type={arr.vehicleType} inverted className="h-3 w-3 shrink-0" />
                                  <span>{arr.line}</span>
                                </span>
                                <span className="truncate text-[12.5px] text-[#3A3A3C]">
                                  {arr.destination || 'In servizio'}
                                </span>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                {isLive && (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full bg-[#15803D]"
                                    title="Tempo reale"
                                  />
                                )}
                                {eta && (
                                  <span className="text-[13px] font-semibold tabular-nums text-[#1D1D1F]">
                                    {eta}
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          /* Tab 2: Uniform Calm Liquid Glass Services */
          <div className="space-y-2.5">
            {data.bestParking && (
              <div className="rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md p-3.5">
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-[#007AFF]">
                    <SquareParking className="h-4.5 w-4.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[11.5px] font-medium text-[#6E6E73]">
                        Parcheggio
                      </span>
                      <span className="shrink-0 text-[13.5px] font-bold tabular-nums text-[#15803D]">
                        {data.bestParking.parking.freeSpots} posti
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[14px] font-semibold text-[#1D1D1F]">
                      {data.bestParking.parking.name}
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#6E6E73] tabular-nums">
                      {data.bestParking.distanceMeters} m · {data.bestParking.parking.city}
                    </div>
                    <div className="mt-2.5 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectParking(data.bestParking!.parking)}
                        className="rounded-full border border-black/[0.08] bg-white px-3 py-1 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                      >
                        Dettagli
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onPlanTo({
                            lat: data.bestParking!.parking.lat,
                            lon: data.bestParking!.parking.lon,
                            name: data.bestParking!.parking.name,
                          })
                        }
                        aria-label="Vai al parcheggio"
                        title="Portami qui"
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-[#007AFF] text-white hover:bg-[#0066D6] cursor-pointer"
                      >
                        <Navigation className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Carburante (always visible with fuel selector) */}
            <div className="rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md p-3.5">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-700">
                  <Fuel className="h-4.5 w-4.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[#6E6E73]">
                      Carburante
                    </span>
                    {data.cheapestFuel && (
                      <span className="shrink-0 text-[13.5px] font-bold tabular-nums text-[#1D1D1F]">
                        {data.cheapestFuel.bestPrice.toFixed(3)}{' '}
                        {fuelType === 'Metano' ? '€/kg' : '€/L'}
                      </span>
                    )}
                  </div>

                  <div className="liquid-glass-well mt-2 grid grid-cols-4 gap-0.5 rounded-xl p-0.5 text-[11px]">
                    {FUEL_OPTIONS.map((ft) => (
                      <button
                        key={ft.id}
                        type="button"
                        onClick={() => setFuelType(ft.id)}
                        className={`rounded-[8px] py-1 transition cursor-pointer ${
                          fuelType === ft.id
                            ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                            : 'font-medium text-[#6E6E73] hover:text-[#1D1D1F]'
                        }`}
                      >
                        {ft.label}
                      </button>
                    ))}
                  </div>

                  {data.cheapestFuel ? (
                    <>
                      <div className="mt-2.5 truncate text-[14px] font-semibold text-[#1D1D1F]">
                        {data.cheapestFuel.station.brand} · {data.cheapestFuel.station.name}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#6E6E73] tabular-nums">
                        {data.cheapestFuel.distanceMeters} m · {data.cheapestFuel.station.city}
                      </div>
                      <div className="mt-2.5 flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectFuel(data.cheapestFuel!.station)}
                          className="rounded-full border border-black/[0.08] bg-white px-3 py-1 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                        >
                          Prezzi
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onPlanTo({
                              lat: data.cheapestFuel!.station.lat,
                              lon: data.cheapestFuel!.station.lon,
                              name: `${data.cheapestFuel!.station.brand} ${data.cheapestFuel!.station.name}`,
                            })
                          }
                          aria-label="Vai al distributore"
                          title="Portami qui"
                          className="flex h-7 w-7 items-center justify-center rounded-full bg-[#007AFF] text-white hover:bg-[#0066D6] cursor-pointer"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="mt-2 text-[12.5px] text-[#6E6E73]">
                      Nessun distributore con {fuelType === 'Gasolio' ? 'Diesel' : fuelType} nel raggio selezionato.
                    </div>
                  )}
                </div>
              </div>
            </div>

            {data.nearestSharing && (
              <div className="rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md p-3.5">
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-[#15803D]">
                    <Bike className="h-4.5 w-4.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[11.5px] font-medium text-[#6E6E73]">
                        Sharing
                      </span>
                      <span className="shrink-0 text-[13px] font-semibold tabular-nums text-[#15803D]">
                        {data.nearestSharing.distanceMeters} m
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[14px] font-semibold text-[#1D1D1F]">
                      {data.nearestSharing.item.operator} ·{' '}
                      {data.nearestSharing.item.name || data.nearestSharing.item.category}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="text-[12px] text-[#6E6E73]">
                        {data.nearestSharing.item.batteryPct !== null
                          ? `Batteria ${data.nearestSharing.item.batteryPct}%`
                          : data.nearestSharing.item.freeBikes !== null
                            ? `${data.nearestSharing.item.freeBikes} bici disponibili`
                            : 'Disponibile ora'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectMicromobility(data.nearestSharing!.item)}
                        className="rounded-full border border-black/[0.08] bg-white px-3 py-1 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                      >
                        Apri
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {data.nearestAirport && (
              <div className="rounded-2xl border border-black/[0.06] bg-white/78 backdrop-blur-md p-3.5">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/12 text-[#E11D48]">
                    <Plane className="h-4.5 w-4.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-medium text-[#6E6E73]">
                      Aeroporto
                    </div>
                    <div className="truncate text-[14px] font-semibold text-[#1D1D1F]">
                      {data.nearestAirport.airport.name} ({data.nearestAirport.airport.iata})
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#6E6E73] tabular-nums">
                      {(data.nearestAirport.distanceMeters / 1000).toFixed(1)} km di distanza
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectAirport(data.nearestAirport!.airport)}
                    className="shrink-0 rounded-full border border-black/[0.08] bg-white px-3 py-1 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                  >
                    Voli
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </ResponsiveSheet>
  );
}
