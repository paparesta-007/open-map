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
import { formatEtaLabel } from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';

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
  const [data, setData] = useState<NearbyHubResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const activeCoords = sourceMode === 'gps' && gpsCoords ? gpsCoords : center;

  const fetchNearby = async (coords: { lat: number; lon: number }, rad: number) => {
    setLoading(true);
    try {
      const res = await fetch(
        `${API_HTTP_BASE}/api/nearby?lat=${coords.lat}&lon=${coords.lon}&radius=${rad}`,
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
    void fetchNearby(activeCoords, radiusMeters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Math.round(activeCoords.lat * 250), Math.round(activeCoords.lon * 250), radiusMeters, sourceMode]);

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
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[392px] max-w-[100vw] flex-col border-l border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-2xl shadow-black/10">
      {/* Header */}
      <div className="shrink-0 border-b border-neutral-200 px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-sky-600 text-white">
              <Compass className="h-3.5 w-3.5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-neutral-900 leading-tight">
                Intorno a te
              </h2>
              <p className="text-[10px] text-neutral-500">
                Mezzi in arrivo, benzina più economica, parcheggi e sharing vicini
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi pannello intorno a te"
            className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSourceMode('map')}
              className={`rounded-full px-2.5 py-0.5 font-semibold cursor-pointer ${
                sourceMode === 'map'
                  ? 'bg-neutral-900 text-white'
                  : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-100'
              }`}
            >
              Centro mappa
            </button>
            <button
              type="button"
              onClick={handleUseGps}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold cursor-pointer ${
                sourceMode === 'gps'
                  ? 'bg-sky-600 text-white'
                  : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-100'
              }`}
            >
              <LocateFixed className="h-2.5 w-2.5" />
              GPS
            </button>
          </div>

          <div className="flex items-center gap-1">
            {[500, 1000, 2000].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRadiusMeters(r)}
                className={`rounded-md px-1.5 py-0.5 font-mono font-medium cursor-pointer ${
                  radiusMeters === r
                    ? 'bg-neutral-200 text-neutral-900 font-bold'
                    : 'text-neutral-500 hover:bg-neutral-100'
                }`}
              >
                {r >= 1000 ? `${r / 1000}km` : `${r}m`}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void fetchNearby(activeCoords, radiusMeters)}
              title="Aggiorna"
              className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 text-xs">
        {loading && !data ? (
          <div className="py-8 text-center text-neutral-500 animate-pulse">
            Scansione servizi intorno al punto...
          </div>
        ) : !data ? null : (
          <>
            {/* Quick Highlight Cards */}
            <div className="grid grid-cols-1 gap-2">
              {data.cheapestFuel && (
                <div className="rounded-xl border border-yellow-300 bg-yellow-50/75 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-yellow-900">
                      <Fuel className="h-3.5 w-3.5 text-yellow-700" />
                      Benzina più economica vicina
                    </div>
                    <span className="font-mono text-xs font-extrabold text-yellow-950">
                      {data.cheapestFuel.bestPrice.toFixed(3)} €/L
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-neutral-900">
                        {data.cheapestFuel.station.brand} · {data.cheapestFuel.station.name}
                      </div>
                      <div className="text-[10px] text-neutral-600">
                        A {data.cheapestFuel.distanceMeters} m · {data.cheapestFuel.station.city}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectFuel(data.cheapestFuel!.station)}
                        className="rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-neutral-800 border border-neutral-200 hover:bg-neutral-100 cursor-pointer"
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
                        className="rounded-lg bg-neutral-900 p-1 text-white hover:bg-neutral-800 cursor-pointer"
                        title="Portami qui"
                      >
                        <Navigation className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {data.bestParking && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/75 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-blue-900">
                      <SquareParking className="h-3.5 w-3.5 text-blue-600" />
                      Parcheggio libero vicino
                    </div>
                    <span className="font-mono text-xs font-extrabold text-emerald-700">
                      {data.bestParking.parking.freeSpots} posti
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-neutral-900">
                        {data.bestParking.parking.name}
                      </div>
                      <div className="text-[10px] text-neutral-600">
                        A {data.bestParking.distanceMeters} m · {data.bestParking.parking.city}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectParking(data.bestParking!.parking)}
                        className="rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-neutral-800 border border-neutral-200 hover:bg-neutral-100 cursor-pointer"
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
                        className="rounded-lg bg-neutral-900 p-1 text-white hover:bg-neutral-800 cursor-pointer"
                        title="Portami qui"
                      >
                        <Navigation className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {data.nearestSharing && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/75 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-emerald-900">
                      <Bike className="h-3.5 w-3.5 text-emerald-700" />
                      Sharing più vicino
                    </div>
                    <span className="font-mono text-[11px] font-bold text-emerald-800">
                      {data.nearestSharing.distanceMeters} m
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-neutral-900">
                        {data.nearestSharing.item.operator} ·{' '}
                        {data.nearestSharing.item.name || data.nearestSharing.item.category}
                      </div>
                      <div className="text-[10px] text-neutral-600">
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
                      className="rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-neutral-800 border border-neutral-200 hover:bg-neutral-100 cursor-pointer"
                    >
                      Apri
                    </button>
                  </div>
                </div>
              )}

              {data.nearestAirport && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/50 px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Plane className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-neutral-900">
                        {data.nearestAirport.airport.name} ({data.nearestAirport.airport.iata})
                      </div>
                      <div className="text-[10px] text-neutral-500">
                        {(data.nearestAirport.distanceMeters / 1000).toFixed(1)} km di distanza
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectAirport(data.nearestAirport!.airport)}
                    className="rounded-lg border border-neutral-200 bg-white px-2 py-1 text-[10px] font-semibold text-neutral-800 hover:bg-neutral-100 cursor-pointer"
                  >
                    Voli
                  </button>
                </div>
              )}
            </div>

            {/* Nearest Stops & Live Next Arrivals */}
            <div>
              <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                Fermate & Stazioni vicine ({data.stops.length})
              </h3>
              {data.stops.length === 0 ? (
                <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-center text-neutral-500">
                  Nessuna fermata rilevata nel raggio selezionato.
                </div>
              ) : (
                <div className="space-y-2">
                  {data.stops.map((st) => (
                    <div
                      key={`${st.feedId}:${st.stopId}`}
                      className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectStop(st)}
                          className="flex min-w-0 items-center gap-1.5 text-left hover:underline cursor-pointer"
                        >
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#EA580C]" />
                          <span className="truncate font-semibold text-neutral-900">
                            {st.stopName}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[10px] text-neutral-500">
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
                            className="rounded-md bg-white border border-neutral-200 p-1 text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                          >
                            <Navigation className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      </div>

                      {st.nextArrivals && st.nextArrivals.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {st.nextArrivals.map((arr, aIdx) => {
                            const theme = CATEGORY_THEMES[arr.vehicleType];
                            const eta = formatEtaLabel(arr.realTimeMs ?? arr.scheduledTimeMs);
                            return (
                              <span
                                key={`${arr.line}-${aIdx}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-1.5 py-0.5 text-[10px]"
                              >
                                <span
                                  className={`inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[9px] font-bold ${theme.badgeClass}`}
                                >
                                  <VehicleGlyph type={arr.vehicleType} inverted className="h-2.5 w-3" />
                                  {arr.line}
                                </span>
                                {arr.destination && (
                                  <span className="max-w-[95px] truncate text-neutral-600">
                                    {arr.destination}
                                  </span>
                                )}
                                {eta && (
                                  <span className="font-mono font-bold text-neutral-900">{eta}</span>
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
    </aside>
  );
}
