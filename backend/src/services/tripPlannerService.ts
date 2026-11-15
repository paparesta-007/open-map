import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  AirportPin,
  FuelStationRecord,
  MicromobilityRecord,
  NearbyHubResponse,
  ParkingRecord,
  RouteStepInstruction,
  TripLeg,
  TripOption,
  TripOptionSummaryMode,
  TripPlanResponse,
  TripPlannerPoint,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';
import type { AirportService } from './airportService.js';
import type { FuelPriceService } from './fuelPriceService.js';
import type { GbfsService } from './gbfsService.js';
import type { ParkingService } from './parkingService.js';
import type { RouteService } from './routeService.js';

interface OsrmRouteResult {
  distanceMeters: number;
  durationSec: number;
  shape: Array<[number, number]>;
  steps: RouteStepInstruction[];
}

/**
 * Estimates extra circling/maneuvering time inside a live public car park
 * based on remaining free spots (fewer free spots = noticeably longer search).
 */
export function estimateParkingSearchSec(freeSpots: number): number {
  if (freeSpots <= 5) return 420; // ~7 min
  if (freeSpots <= 10) return 300; // 5 min
  if (freeSpots <= 25) return 180; // 3 min
  if (freeSpots <= 60) return 120; // 2 min
  if (freeSpots <= 120) return 60; // 1 min
  return 45;
}

function buildCurvedOrDirectLine(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lat = fromLat + (toLat - fromLat) * t;
    const lon = fromLon + (toLon - fromLon) * t;
    pts.push([lat, lon]);
  }
  return pts;
}

function buildFlightArc(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const steps = 28;
  const distKm = haversineDistanceMeters(fromLat, fromLon, toLat, toLon) / 1000;
  const archOffset = Math.min(4.5, Math.max(0.15, distKm / 650));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lat = fromLat + (toLat - fromLat) * t + Math.sin(Math.PI * t) * archOffset;
    const lon = fromLon + (toLon - fromLon) * t;
    pts.push([lat, lon]);
  }
  return pts;
}

function translateOsrmStep(step: any): RouteStepInstruction {
  const rawType = String(step?.maneuver?.type || 'continue');
  const mod = String(step?.maneuver?.modifier || '');
  const street = String(step?.name || '').trim();
  const dist = Math.round(Number(step?.distance || 0));
  const dur = Math.round(Number(step?.duration || 0));

  const dirIt: Record<string, string> = {
    left: 'a sinistra',
    right: 'a destra',
    'slight left': 'leggermente a sinistra',
    'slight right': 'leggermente a destra',
    'sharp left': 'stretto a sinistra',
    'sharp right': 'stretto a destra',
    straight: 'dritto',
    uturn: 'inversione a U',
  };
  const dirLabel = dirIt[mod] || '';

  let action = 'Prosegui';
  if (rawType === 'depart') action = 'Parti';
  else if (rawType === 'arrive') action = 'Arrivo a destinazione';
  else if (rawType === 'turn') action = `Svolta ${dirLabel}`.trim();
  else if (rawType === 'roundabout' || rawType === 'rotary') action = 'Alla rotonda imbocca';
  else if (rawType === 'merge') action = 'Immettiti';
  else if (rawType === 'fork') action = `Tieni ${dirLabel || 'la corsia'}`;
  else if (rawType === 'new name' || rawType === 'continue') action = 'Continua';

  const instruction = street ? `${action} su ${street}` : action;
  return {
    instruction,
    distanceMeters: dist,
    durationSec: dur,
    streetName: street || undefined,
  };
}

export class TripPlannerService {
  private readonly store: InMemorySpatialStore;
  private readonly routeService: RouteService;
  private readonly airportService: AirportService;
  private readonly fuelPriceService: FuelPriceService;
  private readonly gbfsService: GbfsService;
  private readonly parkingService: ParkingService;
  private readonly allowRemoteOsrm: boolean;

  constructor(deps: {
    store: InMemorySpatialStore;
    routeService: RouteService;
    airportService: AirportService;
    fuelPriceService: FuelPriceService;
    gbfsService: GbfsService;
    parkingService: ParkingService;
    allowRemoteOsrm?: boolean;
  }) {
    this.store = deps.store;
    this.routeService = deps.routeService;
    this.airportService = deps.airportService;
    this.fuelPriceService = deps.fuelPriceService;
    this.gbfsService = deps.gbfsService;
    this.parkingService = deps.parkingService;
    this.allowRemoteOsrm = deps.allowRemoteOsrm ?? !process.env.VITEST;
  }

  private async fetchOsrmRoute(
    profile: 'driving' | 'cycling' | 'foot',
    from: TripPlannerPoint,
    to: TripPlannerPoint,
  ): Promise<OsrmRouteResult | null> {
    if (!this.allowRemoteOsrm) return null;
    try {
      const coords = `${from.lon.toFixed(6)},${from.lat.toFixed(6)};${to.lon.toFixed(6)},${to.lat.toFixed(6)}`;
      // Use dedicated OSM bicycle/pedestrian graphs so bikes and pedestrians never get routed on motorways or expressways
      const url =
        profile === 'cycling'
          ? `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`
          : profile === 'foot'
            ? `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`
            : `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'LiveTracking/1.0 (+planner)' },
        signal: AbortSignal.timeout(2_600),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as any;
      const route = json?.routes?.[0];
      if (!route?.geometry?.coordinates?.length) return null;

      const shape: Array<[number, number]> = route.geometry.coordinates.map(
        ([lon, lat]: [number, number]) => [lat, lon],
      );
      const rawSteps = route.legs?.[0]?.steps ?? [];
      const steps: RouteStepInstruction[] = rawSteps
        .slice(0, 28)
        .map(translateOsrmStep)
        .filter((s: RouteStepInstruction) => s.distanceMeters > 0 || s.instruction.includes('Arrivo'));

      const distanceMeters = Math.round(Number(route.distance || 0));
      let durationSec = Math.round(Number(route.duration || 0));
      // Public OSRM demo serves car speeds on /cycling and /foot; enforce realistic human pace.
      if (profile === 'cycling') {
        const realisticBikeSec = Math.max(120, Math.round(distanceMeters / 4.03) + 60);
        durationSec = Math.max(durationSec, realisticBikeSec);
      } else if (profile === 'foot') {
        const realisticWalkSec = Math.max(60, Math.round(distanceMeters / 1.32));
        durationSec = Math.max(durationSec, realisticWalkSec);
      }

      return {
        distanceMeters,
        durationSec,
        shape,
        steps,
      };
    } catch {
      return null;
    }
  }

  async planTrip(
    from: TripPlannerPoint,
    to: TripPlannerPoint,
    options?: { departureMs?: number; arriveByMs?: number },
  ): Promise<TripPlanResponse> {
    const arriveByMs =
      typeof options?.arriveByMs === 'number' && Number.isFinite(options.arriveByMs)
        ? options.arriveByMs
        : undefined;
    const departureMs =
      options?.departureMs ??
      (arriveByMs !== undefined ? Math.max(Date.now(), arriveByMs - 90 * 60_000) : Date.now());
    const straightDistanceMeters = Math.round(
      haversineDistanceMeters(from.lat, from.lon, to.lat, to.lon),
    );
    const warnings: string[] = [];

    if (straightDistanceMeters < 35) {
      return {
        from,
        to,
        departureMs,
        arriveByMs,
        computedAtMs: Date.now(),
        straightDistanceMeters,
        options: [],
        warnings: ['Origine e destinazione coincidono quasi sullo stesso punto.'],
      };
    }

    const fromLabel = from.name || 'Partenza';
    const toLabel = to.name || 'Destinazione';

    const distKm = straightDistanceMeters / 1000;

    // Fetch public transit, OSRM profiles, parkings, fuel, micromobility in parallel
    const [
      transitRes,
      driveRes,
      bikeRes,
      walkRes,
      destParkingsRes,
      originSharingRes,
      nearestFuelRes,
    ] = await Promise.allSettled([
      this.routeService.queryTransitItineraries(from, to, departureMs, {
        maxOptions: 16,
        arriveByMs,
      }),
      this.fetchOsrmRoute('driving', from, to),
      distKm <= 30 ? this.fetchOsrmRoute('cycling', from, to) : Promise.resolve(null),
      distKm <= 15 ? this.fetchOsrmRoute('foot', from, to) : Promise.resolve(null),
      Promise.resolve(
        this.parkingService.getParkingsInBounds(
          {
            minLat: to.lat - 0.014,
            maxLat: to.lat + 0.014,
            minLon: to.lon - 0.018,
            maxLon: to.lon + 0.018,
          },
          40,
        ),
      ),
      distKm <= 25
        ? this.gbfsService.getMicromobilityInBounds(
            {
              minLat: from.lat - 0.008,
              maxLat: from.lat + 0.008,
              minLon: from.lon - 0.011,
              maxLon: from.lon + 0.011,
            },
            30,
          )
        : Promise.resolve(null),
      Promise.resolve(this.fuelPriceService.findNearestStation(from.lat, from.lon, 8_000)),
    ]);

    const allOptions: TripOption[] = [];

    // 1. Public Transit + Rail options
    if (transitRes.status === 'fulfilled' && transitRes.value.length > 0) {
      allOptions.push(...transitRes.value);
    }

    // 2. Car + Parking + MIMIT fuel cost estimate
    const driveFallbackDist = Math.round(straightDistanceMeters * (distKm < 10 ? 1.32 : 1.22));
    const driveSpeedMs = distKm > 40 ? 23.5 : distKm > 10 ? 13.5 : 8.2; // ~85 / ~49 / ~30 km/h
    const driveData: OsrmRouteResult =
      driveRes.status === 'fulfilled' && driveRes.value
        ? driveRes.value
        : {
            distanceMeters: driveFallbackDist,
            durationSec: Math.max(120, Math.round(driveFallbackDist / driveSpeedMs)),
            shape: buildCurvedOrDirectLine(from.lat, from.lon, to.lat, to.lon),
            steps: [
              {
                instruction: `Percorso stradale stimato verso ${toLabel}`,
                distanceMeters: driveFallbackDist,
                durationSec: Math.max(120, Math.round(driveFallbackDist / driveSpeedMs)),
              },
            ],
          };

    const driveKm = driveData.distanceMeters / 1000;
    const fuelStation: FuelStationRecord | null =
      nearestFuelRes.status === 'fulfilled' ? (nearestFuelRes.value ?? null) : null;
    const benzinaEntry = fuelStation?.prices.find((p) =>
      p.fuel.toLowerCase().includes('benzina'),
    );
    const avgPricePerLiter = benzinaEntry?.price ?? 1.829;
    const litersUsed = Number(((driveKm / 100) * 6.4).toFixed(2));
    const fuelCostEur = Number((litersUsed * avgPricePerLiter).toFixed(2));

    const nearbyParkings: ParkingRecord[] =
      destParkingsRes.status === 'fulfilled'
        ? destParkingsRes.value.parkings
            .filter((p) => p.freeSpots !== null && p.freeSpots > 0)
            .sort(
              (a, b) =>
                haversineDistanceMeters(to.lat, to.lon, a.lat, a.lon) -
                haversineDistanceMeters(to.lat, to.lon, b.lat, b.lon),
            )
            .slice(0, 3)
        : [];

    allOptions.push({
      id: 'car-direct',
      modeSummary: 'car',
      title: 'In Auto',
      subtitle: `${(driveData.distanceMeters / 1000).toFixed(1)} km · Carburante ~${fuelCostEur.toFixed(2)} €`,
      totalDurationSec: driveData.durationSec,
      totalDistanceMeters: driveData.distanceMeters,
      walkingDistanceMeters: 0,
      transfers: 0,
      departureMs,
      arrivalMs: departureMs + driveData.durationSec * 1000,
      estimatedCostEur: fuelCostEur,
      co2Grams: Math.round(driveKm * 138),
      hasLiveData: Boolean(fuelStation),
      tags: ['direct'],
      parkingSuggestions: nearbyParkings.length > 0 ? nearbyParkings : undefined,
      fuelEstimate: {
        fuelType: 'Benzina',
        liters: litersUsed,
        estimatedEur: fuelCostEur,
        avgPricePerLiter,
      },
      legs: [
        {
          mode: 'car',
          fromName: fromLabel,
          toName: toLabel,
          fromLat: from.lat,
          fromLon: from.lon,
          toLat: to.lat,
          toLon: to.lon,
          distanceMeters: driveData.distanceMeters,
          durationSec: driveData.durationSec,
          departureMs,
          arrivalMs: departureMs + driveData.durationSec * 1000,
          shape: driveData.shape,
          steps: driveData.steps,
        },
      ],
    });

    // Dedicated Car + Live Public Parking option ONLY when live real-time spots are available near destination
    if (nearbyParkings.length > 0) {
      const bestP = nearbyParkings[0];
      const freeSpots = bestP.freeSpots ?? 0;
      const walkFromP = Math.round(haversineDistanceMeters(bestP.lat, bestP.lon, to.lat, to.lon));
      if (freeSpots > 0 && walkFromP <= 1400) {
        const parkDrive =
          (await this.fetchOsrmRoute('driving', from, {
            lat: bestP.lat,
            lon: bestP.lon,
            name: bestP.name,
          })) ?? {
            distanceMeters: driveData.distanceMeters,
            durationSec: driveData.durationSec + 60,
            shape: buildCurvedOrDirectLine(from.lat, from.lon, bestP.lat, bestP.lon),
            steps: driveData.steps,
          };
        const parkingSearchSec = estimateParkingSearchSec(freeSpots);
        const searchMin = Math.max(1, Math.round(parkingSearchSec / 60));
        const finalWalkSec = walkFromP >= 25 ? Math.max(30, Math.round(walkFromP / 1.32)) : 0;
        const totalParkDur = parkDrive.durationSec + parkingSearchSec + finalWalkSec;
        const parkLegs: TripLeg[] = [
          {
            mode: 'car',
            fromName: fromLabel,
            toName: bestP.name,
            fromLat: from.lat,
            fromLon: from.lon,
            toLat: bestP.lat,
            toLon: bestP.lon,
            distanceMeters: parkDrive.distanceMeters,
            durationSec: parkDrive.durationSec,
            departureMs,
            arrivalMs: departureMs + parkDrive.durationSec * 1000,
            shape: parkDrive.shape,
            steps: parkDrive.steps,
          },
        ];
        if (finalWalkSec > 0) {
          parkLegs.push({
            mode: 'walk',
            fromName: bestP.name,
            toName: toLabel,
            fromLat: bestP.lat,
            fromLon: bestP.lon,
            toLat: to.lat,
            toLon: to.lon,
            distanceMeters: walkFromP,
            durationSec: finalWalkSec,
            departureMs: departureMs + (parkDrive.durationSec + parkingSearchSec) * 1000,
            arrivalMs: departureMs + totalParkDur * 1000,
            shape: [
              [bestP.lat, bestP.lon],
              [to.lat, to.lon],
            ],
          });
        }
        allOptions.push({
          id: `car-park-${bestP.id}`,
          modeSummary: 'car_park',
          title: `Auto + Parcheggio ${bestP.name}`,
          subtitle: `${freeSpots} posti liberi · +${searchMin} min ricerca posto${walkFromP >= 25 ? ` · ${walkFromP}m a piedi` : ''}`,
          totalDurationSec: totalParkDur,
          totalDistanceMeters: parkDrive.distanceMeters + walkFromP,
          walkingDistanceMeters: walkFromP,
          transfers: 1,
          departureMs,
          arrivalMs: departureMs + totalParkDur * 1000,
          estimatedCostEur: fuelCostEur,
          co2Grams: Math.round((parkDrive.distanceMeters / 1000) * 138),
          hasLiveData: true,
          tags: ['live'],
          parkingSearchSec,
          selectedParking: bestP,
          parkingSuggestions: nearbyParkings,
          fuelEstimate: {
            fuelType: 'Benzina',
            liters: litersUsed,
            estimatedEur: fuelCostEur,
            avgPricePerLiter,
          },
          legs: parkLegs,
        });
      }
    }

    // 3. Bike & Live GBFS Sharing (Lime / Dott / Bird / Cooltra / BikeMi)
    if (distKm <= 25) {
      const bikeFallbackDist = Math.round(straightDistanceMeters * 1.24);
      const bikeData: OsrmRouteResult =
        bikeRes.status === 'fulfilled' && bikeRes.value
          ? bikeRes.value
          : {
              distanceMeters: bikeFallbackDist,
              durationSec: Math.max(120, Math.round(bikeFallbackDist / 4.03) + 60), // ~14.5 km/h urban bike pace
              shape: buildCurvedOrDirectLine(from.lat, from.lon, to.lat, to.lon),
              steps: [],
            };

      allOptions.push({
        id: 'bike-direct',
        modeSummary: 'bike',
        title: 'In Bicicletta',
        subtitle: `${(bikeData.distanceMeters / 1000).toFixed(1)} km · 0 emissioni CO₂`,
        totalDurationSec: bikeData.durationSec,
        totalDistanceMeters: bikeData.distanceMeters,
        walkingDistanceMeters: 0,
        transfers: 0,
        departureMs,
        arrivalMs: departureMs + bikeData.durationSec * 1000,
        estimatedCostEur: 0,
        co2Grams: 0,
        tags: ['greenest', 'direct'],
        legs: [
          {
            mode: 'bike',
            fromName: fromLabel,
            toName: toLabel,
            fromLat: from.lat,
            fromLon: from.lon,
            toLat: to.lat,
            toLon: to.lon,
            distanceMeters: bikeData.distanceMeters,
            durationSec: bikeData.durationSec,
            departureMs,
            arrivalMs: departureMs + bikeData.durationSec * 1000,
            shape: bikeData.shape,
            steps: bikeData.steps,
          },
        ],
      });

      const sharingItems: MicromobilityRecord[] =
        originSharingRes.status === 'fulfilled' && originSharingRes.value
          ? originSharingRes.value.items
              .filter(
                (it) =>
                  (it.category !== 'station' || (it.freeBikes ?? 0) > 0) &&
                  haversineDistanceMeters(from.lat, from.lon, it.lat, it.lon) <= 750,
              )
              .sort(
                (a, b) =>
                  haversineDistanceMeters(from.lat, from.lon, a.lat, a.lon) -
                  haversineDistanceMeters(from.lat, from.lon, b.lat, b.lon),
              )
          : [];

      if (sharingItems.length > 0 && distKm <= 12) {
        const sItem = sharingItems[0];
        const walkToVehicleM = Math.round(
          haversineDistanceMeters(from.lat, from.lon, sItem.lat, sItem.lon),
        );
        const walkSec = walkToVehicleM > 25 ? Math.round(walkToVehicleM / 1.32) : 0;
        const rideDistM = Math.round(
          haversineDistanceMeters(sItem.lat, sItem.lon, to.lat, to.lon) * 1.24,
        );
        const rideSec = Math.max(120, Math.round(rideDistM / 4.45) + 60); // ~16.0 km/h + unlock overhead
        const totalSharingSec = walkSec + rideSec;
        const estCost = Number((1.0 + (rideSec / 60) * 0.25).toFixed(2));
        const batLabel = sItem.batteryPct !== null ? ` · batteria ${sItem.batteryPct}%` : '';
        const sharingLegs: TripLeg[] = [];
        if (walkSec > 0) {
          sharingLegs.push({
            mode: 'walk',
            fromName: fromLabel,
            toName: `${sItem.operator} (${walkToVehicleM}m)`,
            fromLat: from.lat,
            fromLon: from.lon,
            toLat: sItem.lat,
            toLon: sItem.lon,
            distanceMeters: walkToVehicleM,
            durationSec: walkSec,
            departureMs,
            arrivalMs: departureMs + walkSec * 1000,
            shape: [
              [from.lat, from.lon],
              [sItem.lat, sItem.lon],
            ],
          });
        }
        sharingLegs.push({
          mode: 'micromobility',
          fromName: sItem.name || sItem.operator,
          toName: toLabel,
          fromLat: sItem.lat,
          fromLon: sItem.lon,
          toLat: to.lat,
          toLon: to.lon,
          distanceMeters: rideDistM,
          durationSec: rideSec,
          departureMs: departureMs + walkSec * 1000,
          arrivalMs: departureMs + totalSharingSec * 1000,
          operator: sItem.operator,
          shape: buildCurvedOrDirectLine(sItem.lat, sItem.lon, to.lat, to.lon),
        });

        allOptions.push({
          id: `sharing-${sItem.id}`,
          modeSummary: 'micromobility',
          title: `${sItem.operator} Sharing`,
          subtitle: `A ${walkToVehicleM}m da te${batLabel} · ~${estCost.toFixed(2)} €`,
          totalDurationSec: totalSharingSec,
          totalDistanceMeters: walkToVehicleM + rideDistM,
          walkingDistanceMeters: walkToVehicleM,
          transfers: 0,
          departureMs,
          arrivalMs: departureMs + totalSharingSec * 1000,
          estimatedCostEur: estCost,
          co2Grams: Math.round((rideDistM / 1000) * 8),
          hasLiveData: true,
          sharingSuggestion: sItem,
          tags: ['live', 'greenest'],
          legs: sharingLegs,
        });
      }
    }

    // 4. Walking option (always up to 14 km)
    if (distKm <= 14) {
      const walkFallbackDist = Math.round(straightDistanceMeters * 1.18);
      const walkData: OsrmRouteResult =
        walkRes.status === 'fulfilled' && walkRes.value
          ? walkRes.value
          : {
              distanceMeters: walkFallbackDist,
              durationSec: Math.max(60, Math.round(walkFallbackDist / 1.32)), // ~4.75 km/h
              shape: buildCurvedOrDirectLine(from.lat, from.lon, to.lat, to.lon),
              steps: [],
            };
      allOptions.push({
        id: 'walk-direct',
        modeSummary: 'walk',
        title: 'A Piedi',
        subtitle: `${(walkData.distanceMeters / 1000).toFixed(1)} km · ~${Math.round(walkData.distanceMeters * 0.055)} kcal`,
        totalDurationSec: walkData.durationSec,
        totalDistanceMeters: walkData.distanceMeters,
        walkingDistanceMeters: walkData.distanceMeters,
        transfers: 0,
        departureMs,
        arrivalMs: departureMs + walkData.durationSec * 1000,
        estimatedCostEur: 0,
        co2Grams: 0,
        tags: ['greenest', 'cheapest', 'direct'],
        legs: [
          {
            mode: 'walk',
            fromName: fromLabel,
            toName: toLabel,
            fromLat: from.lat,
            fromLon: from.lon,
            toLat: to.lat,
            toLon: to.lon,
            distanceMeters: walkData.distanceMeters,
            durationSec: walkData.durationSec,
            departureMs,
            arrivalMs: departureMs + walkData.durationSec * 1000,
            shape: walkData.shape,
            steps: walkData.steps,
          },
        ],
      });
    }

    // 5. Flight option (medium/long haul > 160 km)
    if (distKm >= 160) {
      const findNearestAp = (lat: number, lon: number): AirportPin | null => {
        const box = this.airportService.getAirportsInBounds({
          minLat: lat - 1.35,
          maxLat: lat + 1.35,
          minLon: lon - 1.85,
          maxLon: lon + 1.85,
        });
        if (box.length === 0) return null;
        return [...box].sort(
          (a, b) =>
            haversineDistanceMeters(lat, lon, a.lat, a.lon) -
            haversineDistanceMeters(lat, lon, b.lat, b.lon),
        )[0];
      };

      const apFrom = findNearestAp(from.lat, from.lon);
      const apTo = findNearestAp(to.lat, to.lon);
      if (apFrom && apTo && apFrom.iata !== apTo.iata) {
        const airDistM = Math.round(haversineDistanceMeters(apFrom.lat, apFrom.lon, apTo.lat, apTo.lon));
        const flySec = Math.round(airDistM / 215) + 1_200; // ~775 km/h + taxiing
        const checkInMarginSec = 4_500; // 75m airport transfer/check-in overhead
        const apTransfer1Sec = Math.max(
          900,
          Math.round(haversineDistanceMeters(from.lat, from.lon, apFrom.lat, apFrom.lon) / 14),
        );
        const apTransfer2Sec = Math.max(
          900,
          Math.round(haversineDistanceMeters(apTo.lat, apTo.lon, to.lat, to.lon) / 14),
        );
        const totalAirSec = apTransfer1Sec + checkInMarginSec + flySec + apTransfer2Sec;

        // Check if any live flight is currently flying that corridor
        const liveMatch = this.store
          .queryBBox({ minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 }, ['aircraft'], 10_000)
          .find(
            (v) =>
              v.type === 'aircraft' &&
              v.meta?.origin?.toUpperCase() === apFrom.iata.toUpperCase() &&
              v.meta?.destination?.toUpperCase() === apTo.iata.toUpperCase(),
          );

        allOptions.push({
          id: `flight-${apFrom.iata}-${apTo.iata}`,
          modeSummary: 'flight',
          title: `Aereo ${apFrom.iata} → ${apTo.iata}`,
          subtitle: liveMatch
            ? `Volo attivo ${liveMatch.callsign} · ~${Math.round(flySec / 60)}m di volo`
            : `Volo stimato ${apFrom.city} → ${apTo.city} (+75m imbarco)`,
          totalDurationSec: totalAirSec,
          totalDistanceMeters: airDistM,
          walkingDistanceMeters: 0,
          transfers: 2,
          departureMs,
          arrivalMs: departureMs + totalAirSec * 1000,
          estimatedCostEur: Math.round(Math.max(45, Math.min(220, (airDistM / 1000) * 0.19))),
          co2Grams: Math.round((airDistM / 1000) * 165),
          hasLiveData: Boolean(liveMatch),
          tags: liveMatch ? ['live'] : [],
          legs: [
            {
              mode: 'car',
              fromName: fromLabel,
              toName: `${apFrom.name} (${apFrom.iata})`,
              fromLat: from.lat,
              fromLon: from.lon,
              toLat: apFrom.lat,
              toLon: apFrom.lon,
              distanceMeters: Math.round(haversineDistanceMeters(from.lat, from.lon, apFrom.lat, apFrom.lon)),
              durationSec: apTransfer1Sec,
              shape: [
                [from.lat, from.lon],
                [apFrom.lat, apFrom.lon],
              ],
            },
            {
              mode: 'flight',
              vehicleType: 'aircraft',
              fromName: `${apFrom.city} (${apFrom.iata})`,
              toName: `${apTo.city} (${apTo.iata})`,
              fromLat: apFrom.lat,
              fromLon: apFrom.lon,
              toLat: apTo.lat,
              toLon: apTo.lon,
              distanceMeters: airDistM,
              durationSec: flySec,
              line: liveMatch?.callsign || `${apFrom.iata}-${apTo.iata}`,
              operator: liveMatch?.meta?.operator,
              isLive: Boolean(liveMatch),
              vehicleId: liveMatch?.id,
              shape: buildFlightArc(apFrom.lat, apFrom.lon, apTo.lat, apTo.lon),
            },
            {
              mode: 'car',
              fromName: `${apTo.name} (${apTo.iata})`,
              toName: toLabel,
              fromLat: apTo.lat,
              fromLon: apTo.lon,
              toLat: to.lat,
              toLon: to.lon,
              distanceMeters: Math.round(haversineDistanceMeters(apTo.lat, apTo.lon, to.lat, to.lon)),
              durationSec: apTransfer2Sec,
              shape: [
                [apTo.lat, apTo.lon],
                [to.lat, to.lon],
              ],
            },
          ],
        });
      }
    }

    // Apply best KPI tags cleanly across all computed options
    if (allOptions.length > 0) {
      const fastestOpt = [...allOptions].sort((a, b) => a.totalDurationSec - b.totalDurationSec)[0];
      if (!fastestOpt.tags.includes('fastest')) fastestOpt.tags.push('fastest');

      const paidOptions = allOptions.filter(
        (o) => typeof o.estimatedCostEur === 'number' && o.estimatedCostEur > 0,
      );
      const cheapPool =
        paidOptions.length > 0
          ? paidOptions
          : allOptions.filter((o) => typeof o.estimatedCostEur === 'number');
      if (cheapPool.length > 0) {
        const cheapestOpt = [...cheapPool].sort(
          (a, b) => (a.estimatedCostEur ?? 999) - (b.estimatedCostEur ?? 999),
        )[0];
        if (!cheapestOpt.tags.includes('cheapest')) cheapestOpt.tags.push('cheapest');
      }

      const greenCandidates = allOptions.filter((o) => typeof o.co2Grams === 'number');
      if (greenCandidates.length > 0) {
        const greenestOpt = [...greenCandidates].sort(
          (a, b) => (a.co2Grams ?? 99999) - (b.co2Grams ?? 99999),
        )[0];
        if (!greenestOpt.tags.includes('greenest')) greenestOpt.tags.push('greenest');
      }
    }

    const tierRank = (mode: TripOptionSummaryMode): number =>
      mode === 'bike' || mode === 'micromobility' ? 1 : 0;
    allOptions.sort(
      (a, b) =>
        tierRank(a.modeSummary) - tierRank(b.modeSummary) ||
        a.totalDurationSec - b.totalDurationSec,
    );

    if (transitRes.status === 'fulfilled' && transitRes.value.length === 0) {
      warnings.push(
        'Nessuna corsa TPL/treno compatibile trovata nella finestra selezionata; mostrate tutte le altre opzioni.',
      );
    }

    return {
      from,
      to,
      departureMs,
      arriveByMs,
      computedAtMs: Date.now(),
      straightDistanceMeters,
      options: allOptions,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  async getNearbyHub(lat: number, lon: number, radiusMeters = 850): Promise<NearbyHubResponse> {
    const clampedRadius = Math.min(3_500, Math.max(150, radiusMeters));
    const degLat = clampedRadius / 111_000;
    const degLon = clampedRadius / 75_000;

    const [stops, parkingsRes, sharingRes] = await Promise.all([
      this.routeService.findStopsNear(lat, lon, clampedRadius, 6, { includeNationalRail: true }),
      Promise.resolve(
        this.parkingService.getParkingsInBounds(
          {
            minLat: lat - degLat * 2,
            maxLat: lat + degLat * 2,
            minLon: lon - degLon * 2,
            maxLon: lon + degLon * 2,
          },
          40,
        ),
      ),
      this.gbfsService
        .getMicromobilityInBounds(
          {
            minLat: lat - degLat,
            maxLat: lat + degLat,
            minLon: lon - degLon,
            maxLon: lon + degLon,
          },
          25,
        )
        .catch(() => ({ items: [] as MicromobilityRecord[] })),
    ]);

    // Fetch next 3 live/upcoming arrivals for top 4 closest stops in parallel
    const enrichedStops = await Promise.all(
      stops.slice(0, 5).map(async (st, idx) => {
        if (idx >= 4) return st;
        try {
          const board = await this.routeService.getStopArrivals(st.stopId, {
            feedId: st.feedId,
            lat: st.lat,
            lon: st.lon,
            name: st.stopName,
          });
          return {
            ...st,
            nextArrivals: board.arrivals.filter((a) => !a.isPassed).slice(0, 3),
          };
        } catch {
          return st;
        }
      }),
    );

    // Cheapest fuel station within radius * 2.5
    const fuelBox = this.fuelPriceService.getStationsInBounds(
      {
        minLat: lat - degLat * 2.5,
        maxLat: lat + degLat * 2.5,
        minLon: lon - degLon * 2.5,
        maxLon: lon + degLon * 2.5,
      },
      { maxStations: 60, selfOnly: true, fuelType: 'Benzina' },
    );
    let cheapestFuel: NearbyHubResponse['cheapestFuel'];
    for (const st of fuelBox.stations) {
      const priceEntry =
        st.prices.find((p) => p.fuel.toLowerCase().includes('benzina') && p.isSelf) ??
        st.prices.find((p) => p.fuel.toLowerCase().includes('benzina')) ??
        st.prices[0];
      if (!priceEntry) continue;
      if (!cheapestFuel || priceEntry.price < cheapestFuel.bestPrice) {
        cheapestFuel = {
          station: st,
          bestPrice: priceEntry.price,
          fuelType: priceEntry.fuel,
          distanceMeters: Math.round(haversineDistanceMeters(lat, lon, st.lat, st.lon)),
        };
      }
    }

    // Best free parking
    let bestParking: NearbyHubResponse['bestParking'];
    const sortedParkings = [...parkingsRes.parkings]
      .filter((p) => (p.freeSpots ?? 0) > 0)
      .sort(
        (a, b) =>
          haversineDistanceMeters(lat, lon, a.lat, a.lon) -
          haversineDistanceMeters(lat, lon, b.lat, b.lon),
      );
    if (sortedParkings[0]) {
      bestParking = {
        parking: sortedParkings[0],
        distanceMeters: Math.round(
          haversineDistanceMeters(lat, lon, sortedParkings[0].lat, sortedParkings[0].lon),
        ),
      };
    }

    // Nearest available micromobility vehicle/station
    let nearestSharing: NearbyHubResponse['nearestSharing'];
    const availSharing = sharingRes.items
      .filter((it) => it.category !== 'station' || (it.freeBikes ?? 0) > 0)
      .sort(
        (a, b) =>
          haversineDistanceMeters(lat, lon, a.lat, a.lon) -
          haversineDistanceMeters(lat, lon, b.lat, b.lon),
      );
    if (availSharing[0]) {
      nearestSharing = {
        item: availSharing[0],
        distanceMeters: Math.round(
          haversineDistanceMeters(lat, lon, availSharing[0].lat, availSharing[0].lon),
        ),
      };
    }

    // Nearest airport within 60km
    const airports = this.airportService.getAirportsInBounds({
      minLat: lat - 0.65,
      maxLat: lat + 0.65,
      minLon: lon - 0.9,
      maxLon: lon + 0.9,
    });
    let nearestAirport: NearbyHubResponse['nearestAirport'];
    if (airports.length > 0) {
      const closestAp = [...airports].sort(
        (a, b) =>
          haversineDistanceMeters(lat, lon, a.lat, a.lon) -
          haversineDistanceMeters(lat, lon, b.lat, b.lon),
      )[0];
      nearestAirport = {
        airport: closestAp,
        distanceMeters: Math.round(
          haversineDistanceMeters(lat, lon, closestAp.lat, closestAp.lon),
        ),
      };
    }

    return {
      lat,
      lon,
      stops: enrichedStops,
      cheapestFuel,
      bestParking,
      nearestSharing,
      nearestAirport,
    };
  }
}
