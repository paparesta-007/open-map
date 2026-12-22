import { useEffect, useState } from 'react';
import {
  Bike,
  Compass,
  Fuel,
  LocateFixed,
  MapPin,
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
  const [sourceMode, setSourceMode] = useState<'map' | 'gps'>('map');
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [radiusMeters, setRadiusMeters] = useState<number>(850);
  const [fuelType, setFuelType] = useState<'Benzina' | 'Gasolio' | 'GPL' | 'Metano'>('Benzina');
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
      {/* Header */}
      <div
        data-sheet-header
        className="shrink-0 border-b border-black/[0.06] px-3.5 pt-2.5 pb-2 sm:px-5 sm:pt-4 sm:pb-3.5 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Compass className="h-4.5 w-4.5 text-[#007AFF]" />
            <h2 className="text-[18px] font-semibold tracking-tight text-[#1D1D1F]">
              Vicino a te
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi pannello intorno a te"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.05] text-[#6E6E73] hover:bg-black/[0.09] hover:text-[#1D1D1F] transition cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-0.5 rounded-xl bg-black/[0.05] p-1 text-[12px]">
            <button
              type="button"
              onClick={() => setSourceMode('map')}
              className={`rounded-[9px] px-2.5 py-1 font-medium cursor-pointer transition ${
                sourceMode === 'map'
                  ? 'liquid-glass-active-seg text-[#1D1D1F]'
                  : 'text-[#6E6E73] hover:text-[#1D1D1F]'
              }`}
            >
              Centro mappa
            </button>
            <button
              type="button"
              onClick={handleUseGps}
              className={`inline-flex items-center gap-1 rounded-[9px] px-2.5 py-1 font-medium cursor-pointer transition ${
                sourceMode === 'gps'
                  ? 'bg-[#007AFF] text-white shadow-xs'
                  : 'text-[#6E6E73] hover:text-[#1D1D1F]'
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5" />
              GPS
            </button>
          </div>

          <div className="flex items-center gap-1 text-[12px]">
            {[500, 1000, 2000].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRadiusMeters(r)}
                className={`tabular-nums rounded-full px-2.5 py-1 font-medium cursor-pointer transition ${
                  radiusMeters === r
                    ? 'bg-[#1D1D1F] text-white'
                    : 'bg-black/[0.05] text-[#6E6E73] hover:bg-black/[0.09] hover:text-[#1D1D1F]'
                }`}
              >
                {r >= 1000 ? `${r / 1000} km` : `${r} m`}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void fetchNearby(activeCoords, radiusMeters, fuelType)}
              title="Aggiorna"
              className="flex h-7 w-7 items-center justify-center rounded-full text-[#6E6E73] hover:bg-black/[0.06] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {loading && !data ? (
          <div className="py-10 text-center text-[13px] text-[#6E6E73] animate-pulse">
            Scansione servizi nella zona...
          </div>
        ) : !data ? null : (
          <>
            {/* Quick Highlight Cards */}
            <div className="grid grid-cols-1 gap-2.5">
              <div className="rounded-2xl border border-amber-200/90 bg-amber-50/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-amber-900">
                    <Fuel className="h-3.5 w-3.5 text-amber-700" />
                    {fuelType === 'Gasolio' ? 'Diesel' : fuelType} più conveniente
                  </div>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'Benzina', label: 'Benzina' },
                        { id: 'Gasolio', label: 'Diesel' },
                        { id: 'GPL', label: 'GPL' },
                        { id: 'Metano', label: 'Metano' },
                      ] as const
                    ).map((ft) => (
                      <button
                        key={ft.id}
                        type="button"
                        onClick={() => setFuelType(ft.id)}
                        className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold transition cursor-pointer ${
                          fuelType === ft.id
                            ? 'bg-amber-800 text-white'
                            : 'bg-white/80 text-amber-900 hover:bg-white'
                        }`}
                      >
                        {ft.label}
                      </button>
                    ))}
                  </div>
                </div>
                {data.cheapestFuel ? (
                  <>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold text-[#1D1D1F]">
                          {data.cheapestFuel.station.brand} · {data.cheapestFuel.station.name}
                        </div>
                        <div className="mt-0.5 text-[12px] text-[#6E6E73]">
                          A {data.cheapestFuel.distanceMeters} m · {data.cheapestFuel.station.city}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums text-[14px] font-bold text-amber-950">
                          {data.cheapestFuel.bestPrice.toFixed(3)} {fuelType === 'Metano' ? '€/kg' : '€/L'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onSelectFuel(data.cheapestFuel!.station)}
                          className="rounded-xl border border-neutral-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-neutral-50 cursor-pointer"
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
                          className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#007AFF] text-white hover:bg-[#0066D6] cursor-pointer"
                          title="Portami qui"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-[12px] text-amber-900/80">
                    Nessun distributore con {fuelType === 'Gasolio' ? 'Diesel' : fuelType} trovato nel raggio selezionato.
                  </div>
                )}
              </div>

              {data.bestParking && (
                <div className="rounded-2xl border border-sky-200/90 bg-sky-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-sky-900">
                      <SquareParking className="h-3.5 w-3.5 text-[#007AFF]" />
                      Parcheggio libero vicino
                    </div>
                    <span className="tabular-nums text-[14px] font-bold text-[#15803D]">
                      {data.bestParking.parking.freeSpots} posti
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-semibold text-[#1D1D1F]">
                        {data.bestParking.parking.name}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#6E6E73]">
                        A {data.bestParking.distanceMeters} m · {data.bestParking.parking.city}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectParking(data.bestParking!.parking)}
                        className="rounded-xl border border-neutral-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-neutral-50 cursor-pointer"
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
                        className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#007AFF] text-white hover:bg-[#0066D6] cursor-pointer"
                        title="Portami qui"
                      >
                        <Navigation className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {data.nearestSharing && (
                <div className="rounded-2xl border border-emerald-200/90 bg-emerald-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-emerald-900">
                      <Bike className="h-3.5 w-3.5 text-[#15803D]" />
                      Sharing più vicino
                    </div>
                    <span className="tabular-nums text-[13px] font-semibold text-[#15803D]">
                      {data.nearestSharing.distanceMeters} m
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-semibold text-[#1D1D1F]">
                        {data.nearestSharing.item.operator} ·{' '}
                        {data.nearestSharing.item.name || data.nearestSharing.item.category}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#6E6E73]">
                        {data.nearestSharing.item.batteryPct !== null
                          ? `Batteria ${data.nearestSharing.item.batteryPct}%`
                          : data.nearestSharing.item.freeBikes !== null
                            ? `${data.nearestSharing.item.freeBikes} bici disponibili`
                            : 'Disponibile ora'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectMicromobility(data.nearestSharing!.item)}
                      className="rounded-xl border border-neutral-200 bg-white px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-neutral-50 cursor-pointer"
                    >
                      Apri
                    </button>
                  </div>
                </div>
              )}

              {data.nearestAirport && (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200/90 bg-rose-50/60 px-3.5 py-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Plane className="h-4 w-4 shrink-0 text-[#E11D48]" />
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-semibold text-[#1D1D1F]">
                        {data.nearestAirport.airport.name} ({data.nearestAirport.airport.iata})
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#6E6E73]">
                        {(data.nearestAirport.distanceMeters / 1000).toFixed(1)} km di distanza
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectAirport(data.nearestAirport!.airport)}
                    className="shrink-0 rounded-xl border border-neutral-200 bg-white px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-neutral-50 cursor-pointer"
                  >
                    Voli
                  </button>
                </div>
              )}
            </div>

            {/* Nearest Stops & Live Next Arrivals */}
            <div>
              <h3 className="mb-2 text-[12px] font-medium text-[#6E6E73]">
                Fermate e stazioni vicine ({data.stops.length})
              </h3>
              {data.stops.length === 0 ? (
                <div className="rounded-2xl border border-black/[0.06] bg-black/[0.03] p-4 text-center text-[13px] text-[#6E6E73]">
                  Nessuna fermata rilevata nel raggio selezionato.
                </div>
              ) : (
                <div className="liquid-glass-card overflow-hidden rounded-2xl divide-y divide-black/[0.06]">
                  {data.stops.map((st) => (
                    <div key={`${st.feedId}:${st.stopId}`} className="px-4 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectStop(st)}
                          className="flex min-w-0 items-center gap-2 text-left hover:underline cursor-pointer"
                        >
                          <MapPin className="h-4 w-4 shrink-0 text-[#EA580C]" />
                          <span className="truncate text-[13.5px] font-semibold text-[#1D1D1F]">
                            {st.stopName}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="tabular-nums text-[12px] text-[#6E6E73]">
                            {st.distanceMeters} m · {Math.max(1, Math.round(st.distanceMeters / 76))} min
                          </span>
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
                            title="Calcola rotta fino a questa fermata"
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-neutral-100 text-[#1D1D1F] hover:bg-neutral-200/80 cursor-pointer"
                          >
                            <Navigation className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {st.nextArrivals && st.nextArrivals.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {st.nextArrivals.map((arr, aIdx) => {
                            const theme = CATEGORY_THEMES[arr.vehicleType];
                            const eta = formatCompactMinutes(arr.realTimeMs ?? arr.scheduledTimeMs);
                            return (
                              <span
                                key={`${arr.line}-${aIdx}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200/80 bg-neutral-50/70 px-2 py-1 text-[12px]"
                              >
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${theme.badgeClass}`}
                                >
                                  <VehicleGlyph type={arr.vehicleType} inverted className="h-3 w-3" />
                                  {arr.line}
                                </span>
                                {arr.destination && (
                                  <span className="max-w-[110px] truncate text-[#6E6E73]">
                                    {arr.destination}
                                  </span>
                                )}
                                {eta && (
                                  <span className="tabular-nums font-semibold text-[#1D1D1F]">
                                    {eta}
                                  </span>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </ResponsiveSheet>
  );
}
