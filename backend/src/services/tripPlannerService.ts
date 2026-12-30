import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  AirportPin,
  FuelStationRecord,
  MicromobilityRecord,
  NearbyHubResponse,
  ParkingRecord,
  RouteStepInstruction,
  TripLeg,
  TripModeFilter,
  TripOption,
  TripOptionSummaryMode,
  TripPlanResponse,
  TripPlannerPoint,
  TripSafetyLevel,
  TripSortMode,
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

export const TRIP_SORT_TABS: Array<{ id: TripSortMode; label: string }> = [
  { id: 'recommended', label: 'Consigliato' },
  { id: 'fastest', label: 'Più veloce' },
  { id: 'safest', label: 'Assicurato' },
  { id: 'fewest_transfers', label: 'Meno cambi' },
  { id: 'cheapest', label: 'Economico' },
  { id: 'departure', label: 'Partenza' },
];

const SCHEDULED_SUMMARY_MODES = new Set<TripOptionSummaryMode>([
  'transit',
  'train',
  'multimodal',
  'flight',
]);

function hasCarLeg(opt: TripOption): boolean {
  return (
    opt.modeSummary === 'car' ||
    opt.modeSummary === 'car_park' ||
    opt.legs.some((l) => l.mode === 'car')
  );
}

function hasPrivateAccessLeg(opt: TripOption): boolean {
  return (
    hasCarLeg(opt) ||
    opt.modeSummary === 'bike' ||
    opt.modeSummary === 'micromobility' ||
    opt.legs.some((l) => l.mode === 'bike' || l.mode === 'micromobility')
  );
}

function computeMinTransferMarginSec(opt: TripOption): number | undefined {
  const margins: number[] = [];
  if (opt.coincidenceSummary?.transfers?.length) {
    for (const tr of opt.coincidenceSummary.transfers) {
      if (Number.isFinite(tr.liveMarginSec)) {
        margins.push(Math.round(tr.liveMarginSec));
      }
    }
  }
  const transitLegs = opt.legs.filter((l) => l.mode === 'transit');
  for (let i = 0; i < transitLegs.length - 1; i++) {
    const prev = transitLegs[i];
    const next = transitLegs[i + 1];
    if (typeof prev.arrivalMs === 'number' && typeof next.departureMs === 'number') {
      margins.push(Math.round((next.departureMs - prev.arrivalMs) / 1000));
    }
  }
  if (margins.length === 0) return undefined;
  return Math.min(...margins);
}

/**
 * Enriches computed trip options with backend-calculated safety/assurance metadata,
 * reliability score, human-friendly badges, and best balanced recommendation.
 */
export function enrichTripOptions(options: TripOption[]): {
  options: TripOption[];
  recommendedOptionId?: string;
} {
  const enriched = options.map((raw) => {
    const opt: TripOption = { ...raw, tags: [...raw.tags] };
    const isScheduled = SCHEDULED_SUMMARY_MODES.has(opt.modeSummary);
    opt.modeBucket = isScheduled ? 'scheduled' : 'instant';
    opt.walkMinutes =
      opt.walkingDistanceMeters >= 120
        ? Math.max(1, Math.round(opt.walkingDistanceMeters / 72))
        : 0;
    opt.originStopHint = opt.subtitle.split(' → ')[0]?.trim() || opt.subtitle;

    const minMarginSec = computeMinTransferMarginSec(opt);
    opt.minTransferMarginSec = minMarginSec;

    const syncStatus = opt.coincidenceSummary?.status;
    let safetyLevel: TripSafetyLevel = 'assured';
    if (syncStatus === 'missed') {
      safetyLevel = 'missed';
    } else if (
      syncStatus === 'at_risk' ||
      (typeof minMarginSec === 'number' && minMarginSec < 120)
    ) {
      safetyLevel = 'at_risk';
    } else if (
      syncStatus === 'tight' ||
      (typeof minMarginSec === 'number' && minMarginSec < 300)
    ) {
      safetyLevel = 'tight';
    } else {
      safetyLevel = 'assured';
    }
    opt.safetyLevel = safetyLevel;

    let reliability = opt.hasLiveData ? 95 : 85;
    if (opt.transfers === 0) reliability += 3;
    if (opt.transfers > 1) reliability -= (opt.transfers - 1) * 5;
    if (safetyLevel === 'tight') reliability -= 16;
    else if (safetyLevel === 'at_risk') reliability -= 34;
    else if (safetyLevel === 'missed') reliability -= 56;
    if (syncStatus === 'rescued') reliability -= 8;
    opt.reliabilityPct = Math.max(25, Math.min(99, reliability));

    if (!isScheduled) {
      if (opt.modeSummary === 'car_park' && opt.selectedParking) {
        opt.safetyBadge = `${opt.selectedParking.freeSpots ?? 0} posti liberi`;
      } else {
        opt.safetyBadge = opt.hasLiveData ? 'Live pronto' : 'Autonomo';
      }
    } else if (safetyLevel === 'missed') {
      opt.safetyBadge = 'Coincidenza persa';
    } else if (safetyLevel === 'at_risk') {
      const m = typeof minMarginSec === 'number' ? Math.max(0, Math.round(minMarginSec / 60)) : 1;
      opt.safetyBadge = `A rischio · ${m}m cambio`;
    } else if (safetyLevel === 'tight') {
      const m = typeof minMarginSec === 'number' ? Math.max(1, Math.round(minMarginSec / 60)) : 3;
      opt.safetyBadge = `Cambio stretto · ${m}m`;
    } else if (syncStatus === 'rescued') {
      opt.safetyBadge = 'Recuperato';
    } else if (opt.transfers === 0) {
      opt.safetyBadge = opt.hasLiveData ? 'Diretto · Live' : 'Diretto';
    } else if (typeof minMarginSec === 'number') {
      opt.safetyBadge = `Sicuro · +${Math.max(5, Math.round(minMarginSec / 60))}m cambio`;
    } else {
      opt.safetyBadge = 'Sicuro';
    }

    return opt;
  });

  if (enriched.length === 0) {
    return { options: enriched };
  }

  // Fastest & Safest tags across options
  const fastestOpt = [...enriched].sort((a, b) => a.totalDurationSec - b.totalDurationSec)[0];
  if (fastestOpt && !fastestOpt.tags.includes('fastest')) {
    fastestOpt.tags.push('fastest');
  }

  const assuredTransit = enriched.filter(
    (o) => o.modeBucket === 'scheduled' && o.safetyLevel === 'assured',
  );
  const safestPool =
    assuredTransit.length > 0
      ? assuredTransit
      : enriched.filter((o) => o.safetyLevel === 'assured');
  if (safestPool.length > 0) {
    const safestOpt = [...safestPool].sort(
      (a, b) =>
        (b.reliabilityPct ?? 0) - (a.reliabilityPct ?? 0) ||
        a.transfers - b.transfers ||
        a.totalDurationSec - b.totalDurationSec,
    )[0];
    if (safestOpt && !safestOpt.tags.includes('safest')) {
      safestOpt.tags.push('safest');
    }
  }

  // Pick single best balanced recommendation (avoids risky/tight transfers!)
  const hasMetroLeg = (opt: TripOption): boolean =>
    opt.legs.some((l) => l.vehicleType === 'metro');
  const hasTramLeg = (opt: TripOption): boolean =>
    opt.legs.some((l) => l.vehicleType === 'tram');
  const hasSharingLeg = (opt: TripOption): boolean =>
    opt.legs.some((l) => l.mode === 'bike' || /cooltra|bikemi|lime|dott|bird|sharing/i.test(`${l.line || ''} ${l.operator || ''}`));

  const computeBalancedScore = (opt: TripOption): number => {
    const isMetro = hasMetroLeg(opt);
    const isTram = hasTramLeg(opt);
    const isSharing = hasSharingLeg(opt);
    const level = opt.safetyLevel ?? 'assured';
    // High-frequency metro/tram transfers shouldn't suffer a 15m 'tight' penalty
    const safetyPen =
      level === 'assured'
        ? 0
        : level === 'tight'
          ? isMetro || isTram
            ? 180
            : 900
          : level === 'at_risk'
            ? isMetro
              ? 900
              : 2_400
            : 4_800;
    const walkPen = opt.walkingDistanceMeters > 600 ? (opt.walkingDistanceMeters - 600) * 1.8 : 0;
    const transferPen = opt.transfers * (isMetro ? 120 : isTram ? 160 : 240);
    const metroBonus = isMetro ? -150 : 0;
    const tramBonus = isTram ? -90 : 0;
    const sharingPen = isSharing ? 480 : 0;
    return (
      opt.totalDurationSec +
      safetyPen +
      transferPen +
      walkPen +
      metroBonus +
      tramBonus +
      sharingPen -
      (opt.hasLiveData ? 120 : 0)
    );
  };

  const pureRecPool = enriched.filter((o) => o.modeBucket === 'scheduled' && !hasPrivateAccessLeg(o));
  const recPool = pureRecPool.length > 0 ? pureRecPool : enriched.filter((o) => o.modeBucket === 'scheduled');
  const candidates = recPool.length > 0 ? recPool : enriched;
  const recommended = [...candidates].sort((a, b) => computeBalancedScore(a) - computeBalancedScore(b))[0];

  if (recommended) {
    recommended.recommendationLabel =
      recommended.safetyLevel === 'assured' ? 'Consigliato' : 'Consigliato';
  }

  return {
    options: enriched,
    recommendedOptionId: recommended?.id,
  };
}

export function computeAvailableModes(
  options: readonly TripOption[],
): Array<{ id: TripModeFilter; label: string; count: number }> {
  const tabs: Array<{ id: TripModeFilter; label: string; count: number }> = [
    { id: 'all', label: 'Tutti', count: options.length },
  ];
  const transitCount = options.filter(
    (o) =>
      (o.modeSummary === 'transit' || o.modeSummary === 'train' || o.modeSummary === 'multimodal') &&
      !hasPrivateAccessLeg(o),
  ).length;
  if (transitCount > 0) tabs.push({ id: 'transit', label: 'Mezzi', count: transitCount });
  const trainCount = options.filter((o) => o.modeSummary === 'train' && !hasCarLeg(o)).length;
  if (trainCount > 0) tabs.push({ id: 'train', label: 'Treni', count: trainCount });
  const carCount = options.filter((o) => hasCarLeg(o)).length;
  if (carCount > 0) tabs.push({ id: 'car', label: 'Auto', count: carCount });
  const bikeCount = options.filter(
    (o) =>
      o.modeSummary === 'bike' ||
      o.modeSummary === 'micromobility' ||
      (!hasCarLeg(o) && o.legs.some((l) => l.mode === 'bike' || l.mode === 'micromobility')),
  ).length;
  if (bikeCount > 0) tabs.push({ id: 'bike', label: 'Bici', count: bikeCount });
  const walkCount = options.filter((o) => o.modeSummary === 'walk').length;
  if (walkCount > 0) tabs.push({ id: 'walk', label: 'Piedi', count: walkCount });
  return tabs;
}

export function rankAndFilterTripOptions(
  options: readonly TripOption[],
  sort: TripSortMode = 'recommended',
  mode: TripModeFilter = 'all',
  recommendedOptionId?: string,
): TripOption[] {
  // Drop nonsensical boomerang/backtracking multi-leg itineraries where a later leg
  // passes right back through an earlier leg's boarding station (e.g. Torino -> Milano -> Torino -> Paris).
  const isBoomerangOption = (opt: TripOption): boolean => {
    const tLegs = opt.legs.filter((l) => l.mode === 'transit');
    if (tLegs.length < 2) return false;
    for (let i = 0; i < tLegs.length - 1; i++) {
      const legA = tLegs[i];
      if (!Number.isFinite(legA.fromLat) || !Number.isFinite(legA.fromLon) || legA.distanceMeters < 1_500) continue;
      const normA = (legA.fromName || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
      for (let j = i + 1; j < tLegs.length; j++) {
        const legB = tLegs[j];
        const stopsToCheck = [
          ...(legB.intermediateStops ?? []),
          ...(Number.isFinite(legB.toLat) && Number.isFinite(legB.toLon)
            ? [{ name: legB.toName || '', lat: legB.toLat, lon: legB.toLon }]
            : []),
        ];
        for (const st of stopsToCheck) {
          if (
            Number.isFinite(st.lat) &&
            Number.isFinite(st.lon) &&
            haversineDistanceMeters(legA.fromLat, legA.fromLon, st.lat, st.lon) <= 750
          ) {
            return true;
          }
          if (normA.length >= 6) {
            const normSt = (st.name || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
            if (normSt && normSt === normA) return true;
          }
        }
      }
    }
    return false;
  };

  const filtered = options.filter((opt) => {
    if (isBoomerangOption(opt)) return false;
    if (mode === 'all') return true;
    if (mode === 'transit') {
      return (
        (opt.modeSummary === 'transit' || opt.modeSummary === 'train' || opt.modeSummary === 'multimodal') &&
        !hasPrivateAccessLeg(opt)
      );
    }
    if (mode === 'train') return opt.modeSummary === 'train' && !hasCarLeg(opt);
    if (mode === 'car') return hasCarLeg(opt);
    if (mode === 'bike') {
      return (
        opt.modeSummary === 'bike' ||
        opt.modeSummary === 'micromobility' ||
        (!hasCarLeg(opt) && opt.legs.some((l) => l.mode === 'bike' || l.mode === 'micromobility'))
      );
    }
    if (mode === 'walk') return opt.modeSummary === 'walk';
    return true;
  });

  const safetyRank: Record<TripSafetyLevel, number> = {
    assured: 0,
    tight: 1,
    at_risk: 2,
    missed: 3,
  };
  const bikeTier = (opt: TripOption): number =>
    mode === 'all' && sort !== 'greenest' && (opt.modeSummary === 'bike' || opt.modeSummary === 'micromobility')
      ? 1
      : 0;

  const classifyIntercityCategory = (opt: TripOption): 'hs_rail' | 'regional_rail' | 'coach' | 'other' => {
    const tLegs = opt.legs.filter((l) => l.mode === 'transit');
    if (
      tLegs.some(
        (l) =>
          l.source === 'italia-italo' ||
          /^(?:FR|FA|FB|AV|ITALO|FRECCIA|TGV)\b/i.test((l.line || '').trim()),
      )
    ) {
      return 'hs_rail';
    }
    if (tLegs.some((l) => l.vehicleType === 'train')) return 'regional_rail';
    if (
      tLegs.some(
        (l) =>
          /flixbus|itabus|marino|baltour|blablacar/i.test(`${l.source || ''} ${l.operator || ''}`),
      )
    ) {
      return 'coach';
    }
    return 'other';
  };

  const baseSorted = [...filtered].sort((a, b) => {
    const tierDiff = bikeTier(a) - bikeTier(b);
    if (tierDiff !== 0) return tierDiff;

    if (sort === 'safest') {
      return (
        safetyRank[a.safetyLevel ?? 'assured'] - safetyRank[b.safetyLevel ?? 'assured'] ||
        (b.reliabilityPct ?? 0) - (a.reliabilityPct ?? 0) ||
        a.transfers - b.transfers ||
        a.totalDurationSec - b.totalDurationSec
      );
    }
    if (sort === 'fastest') {
      return (
        a.totalDurationSec - b.totalDurationSec ||
        safetyRank[a.safetyLevel ?? 'assured'] - safetyRank[b.safetyLevel ?? 'assured']
      );
    }
    if (sort === 'departure') {
      return (
        (a.departureMs ?? Number.MAX_SAFE_INTEGER) - (b.departureMs ?? Number.MAX_SAFE_INTEGER) ||
        a.totalDurationSec - b.totalDurationSec
      );
    }
    if (sort === 'cheapest') {
      return (a.estimatedCostEur ?? 999) - (b.estimatedCostEur ?? 999) || a.totalDurationSec - b.totalDurationSec;
    }
    if (sort === 'fewest_transfers') {
      return (
        a.transfers - b.transfers ||
        safetyRank[a.safetyLevel ?? 'assured'] - safetyRank[b.safetyLevel ?? 'assured'] ||
        a.totalDurationSec - b.totalDurationSec
      );
    }
    if (sort === 'greenest') {
      return (a.co2Grams ?? 99_999) - (b.co2Grams ?? 99_999) || a.totalDurationSec - b.totalDurationSec;
    }

    // 'recommended' & 'departure': keep scheduled transit before instant private modes,
    // and sort strictly chronologically by departure time ascending.
    // `recommendedOptionId` / `recommendationLabel` remain metadata only (never hoisted out of order).
    const aInstant = a.modeBucket === 'instant' ? 1 : 0;
    const bInstant = b.modeBucket === 'instant' ? 1 : 0;
    if (aInstant !== bInstant) return aInstant - bInstant;
    return (
      (a.departureMs ?? Number.MAX_SAFE_INTEGER) - (b.departureMs ?? Number.MAX_SAFE_INTEGER) ||
      (a.arrivalMs ?? Number.MAX_SAFE_INTEGER) - (b.arrivalMs ?? Number.MAX_SAFE_INTEGER) ||
      a.totalDurationSec - b.totalDurationSec
    );
  });

  // Full all-vs-all Pareto & same-main-vehicle pruner (order-independent!):
  // Drops strictly dominated options like walking 18m at 15:35 -> 16:14 on SFM when M1 leaves LATER at 15:41 -> 16:02!
  const mainVehicleKey = (opt: TripOption): string | null => {
    const trainLegs = opt.legs.filter((l) => l.vehicleType === 'train');
    const mainLeg =
      trainLegs.sort((a, b) => b.distanceMeters - a.distanceMeters)[0] ??
      opt.legs
        .filter(
          (l) =>
            l.mode === 'transit' &&
            (l.distanceMeters >= 25_000 || /flixbus|itabus|marino|baltour|blablacar/i.test(`${l.source || ''} ${l.operator || ''}`)),
        )
        .sort((a, b) => b.distanceMeters - a.distanceMeters)[0];
    if (!mainLeg) return null;
    return mainLeg.tripId
      ? `${mainLeg.source || ''}|${mainLeg.tripId}`
      : `${(mainLeg.line || '').trim().toUpperCase()}|${Math.round((mainLeg.departureMs ?? 0) / 120_000)}`;
  };
  const scheduledPool = baseSorted.filter((o) => o.modeBucket === 'scheduled');
  const vehicleKeyMap = new Map<string, string | null>();
  for (const o of scheduledPool) {
    vehicleKeyMap.set(o.id, mainVehicleKey(o));
  }
  const dedupedSorted = baseSorted.filter((opt) => {
    if (opt.modeBucket !== 'scheduled' || opt.id === recommendedOptionId) return true;
    const vKey = vehicleKeyMap.get(opt.id) ?? null;
    const optDep = opt.departureMs ?? 0;
    const optArr = opt.arrivalMs ?? 0;

    return !scheduledPool.some((better) => {
      if (better.id === opt.id) return false;
      // Never let Park & Ride or Sharing+Transit prune a pure public-transit itinerary
      if (hasPrivateAccessLeg(better) && !hasPrivateAccessLeg(opt)) return false;
      const bDep = better.departureMs ?? 0;
      const bArr = better.arrivalMs ?? 0;

      // 1) Same main train or intercity coach: drop clearly useless variants (e.g. +19m Rogoredo or +41m extra bus)
      if (vKey && vehicleKeyMap.get(better.id) === vKey) {
        if (bArr <= optArr - 600_000 && better.walkingDistanceMeters <= opt.walkingDistanceMeters + 600) {
          return true;
        }
        if (
          bArr <= optArr + 60_000 &&
          bDep >= optDep + 600_000 &&
          better.walkingDistanceMeters <= opt.walkingDistanceMeters + 250
        ) {
          return true;
        }
      }

      // 2) Tolerant Pareto dominance: only drop clearly useless options (depart same/later,
      //    arrive >= 15 min earlier with <= transfers, similar/less walk, not cheaper by >= 3 EUR)
      const costDiff = (better.estimatedCostEur ?? 0) - (opt.estimatedCostEur ?? 0);
      if (
        bDep >= optDep &&
        bArr <= optArr - 900_000 &&
        better.transfers <= opt.transfers &&
        better.walkingDistanceMeters <= opt.walkingDistanceMeters + 400 &&
        costDiff < 3
      ) {
        return true;
      }
      return false;
    });
  });

  // On intercity routes in default 'recommended' view, promote at least 1 Regionale/IC
  // and 1 Coach (FlixBus/Itabus) into the top 4 scheduled cards so users see real choice
  // instead of only Frecciarossa / Italo.
  const isIntercity = dedupedSorted.some((o) => o.totalDistanceMeters >= 25_000);
  if (sort === 'recommended' && mode === 'all' && isIntercity) {
    const scheduled = dedupedSorted.filter((o) => o.modeBucket === 'scheduled');
    const rest = dedupedSorted.filter((o) => o.modeBucket !== 'scheduled');
    if (scheduled.length >= 3) {
      const picked: TripOption[] = [scheduled[0]];
      const pickedIds = new Set<string>([scheduled[0].id]);
      for (const wanted of ['regional_rail', 'coach', 'hs_rail'] as const) {
        if (picked.some((o) => classifyIntercityCategory(o) === wanted)) continue;
        const match = scheduled.find(
          (o) => !pickedIds.has(o.id) && classifyIntercityCategory(o) === wanted,
        );
        if (match) {
          picked.push(match);
          pickedIds.add(match.id);
        }
      }
      for (const o of scheduled) {
        if (!pickedIds.has(o.id)) picked.push(o);
      }
      return [...picked, ...rest];
    }
  }

  return dedupedSorted;
}

export class TripPlannerService {
  private readonly store: InMemorySpatialStore;
  private readonly routeService: RouteService;
  private readonly airportService: AirportService;
  private readonly fuelPriceService: FuelPriceService;
  private readonly gbfsService: GbfsService;
  private readonly parkingService: ParkingService;
  private readonly allowRemoteOsrm: boolean;
  private readonly planCache = new Map<
    string,
    { expiresAt: number; rawOptions: TripOption[]; recommendedOptionId?: string; warnings?: string[]; straightDistanceMeters: number }
  >();
  private readonly planInFlight = new Map<
    string,
    Promise<{ rawOptions: TripOption[]; recommendedOptionId?: string; warnings?: string[]; straightDistanceMeters: number }>
  >();
  private readonly osrmCache = new Map<string, { expiresAt: number; value: OsrmRouteResult | null }>();
  private readonly osrmInFlight = new Map<string, Promise<OsrmRouteResult | null>>();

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
    timeoutMs = 750,
  ): Promise<OsrmRouteResult | null> {
    if (!this.allowRemoteOsrm) return null;
    const osrmKey = `${profile}:${from.lat.toFixed(3)},${from.lon.toFixed(3)}->${to.lat.toFixed(3)},${to.lon.toFixed(3)}`;
    const cached = this.osrmCache.get(osrmKey);
    if (cached && cached.expiresAt > Date.now()) {
      this.osrmCache.delete(osrmKey);
      this.osrmCache.set(osrmKey, cached);
      return cached.value;
    }
    const pending = this.osrmInFlight.get(osrmKey);
    if (pending) return pending;

    const task = (async (): Promise<OsrmRouteResult | null> => {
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
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          this.setOsrmCache(osrmKey, null, 45_000);
          return null;
        }
        const json = (await res.json()) as any;
        const route = json?.routes?.[0];
        if (!route?.geometry?.coordinates?.length) {
          this.setOsrmCache(osrmKey, null, 60_000);
          return null;
        }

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

        const result: OsrmRouteResult = { distanceMeters, durationSec, shape, steps };
        this.setOsrmCache(osrmKey, result, 30 * 60_000);
        return result;
      } catch {
        this.setOsrmCache(osrmKey, null, 30_000);
        return null;
      } finally {
        this.osrmInFlight.delete(osrmKey);
      }
    })();

    this.osrmInFlight.set(osrmKey, task);
    return task;
  }

  private setOsrmCache(key: string, value: OsrmRouteResult | null, ttlMs: number): void {
    this.osrmCache.delete(key);
    this.osrmCache.set(key, { expiresAt: Date.now() + ttlMs, value });
    while (this.osrmCache.size > 400) {
      const oldest = this.osrmCache.keys().next().value;
      if (oldest === undefined) break;
      this.osrmCache.delete(oldest);
    }
  }

  async planTrip(
    from: TripPlannerPoint,
    to: TripPlannerPoint,
    options?: {
      departureMs?: number;
      arriveByMs?: number;
      sort?: TripSortMode;
      mode?: TripModeFilter;
    },
  ): Promise<TripPlanResponse> {
    const validSorts: TripSortMode[] = [
      'recommended',
      'fastest',
      'safest',
      'departure',
      'fewest_transfers',
      'cheapest',
      'greenest',
    ];
    const validModes: TripModeFilter[] = ['all', 'transit', 'train', 'car', 'bike', 'walk'];
    const appliedSort: TripSortMode =
      options?.sort && validSorts.includes(options.sort) ? options.sort : 'recommended';
    const appliedMode: TripModeFilter =
      options?.mode && validModes.includes(options.mode) ? options.mode : 'all';

    const arriveByMs =
      typeof options?.arriveByMs === 'number' && Number.isFinite(options.arriveByMs)
        ? options.arriveByMs
        : undefined;
    const departureMs =
      options?.departureMs ??
      (arriveByMs !== undefined ? Math.max(Date.now(), arriveByMs - 90 * 60_000) : Date.now());
    const transitOnlyQuery = appliedMode === 'transit' || appliedMode === 'train';
    const cacheKey = `${from.lat.toFixed(3)}:${from.lon.toFixed(3)}:${to.lat.toFixed(3)}:${to.lon.toFixed(3)}:${Math.round(departureMs / 60_000)}:${arriveByMs ? Math.round(arriveByMs / 60_000) : 'now'}:${transitOnlyQuery ? 'tpl' : 'all'}`;
    const cached = this.planCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      this.planCache.delete(cacheKey);
      this.planCache.set(cacheKey, cached);
      const allDeduped = rankAndFilterTripOptions(
        cached.rawOptions,
        appliedSort,
        'all',
        cached.recommendedOptionId,
      );
      const sorted =
        appliedMode === 'all'
          ? allDeduped
          : rankAndFilterTripOptions(
              cached.rawOptions,
              appliedSort,
              appliedMode,
              cached.recommendedOptionId,
            );
      return {
        from,
        to,
        departureMs,
        arriveByMs,
        computedAtMs: Date.now(),
        straightDistanceMeters: cached.straightDistanceMeters,
        recommendedOptionId: cached.recommendedOptionId,
        appliedSort,
        appliedMode,
        availableModes: computeAvailableModes(allDeduped),
        sortTabs: TRIP_SORT_TABS,
        options: sorted,
        warnings: cached.warnings,
      };
    }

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
        appliedSort,
        appliedMode,
        availableModes: [],
        sortTabs: TRIP_SORT_TABS,
        options: [],
        warnings: ['Origine e destinazione coincidono quasi sullo stesso punto.'],
      };
    }

    const existingInFlight = this.planInFlight.get(cacheKey);
    if (existingInFlight) {
      const payload = await existingInFlight;
      return {
        from,
        to,
        departureMs,
        arriveByMs,
        computedAtMs: Date.now(),
        straightDistanceMeters: payload.straightDistanceMeters,
        recommendedOptionId: payload.recommendedOptionId,
        appliedSort,
        appliedMode,
        availableModes: computeAvailableModes(payload.rawOptions),
        sortTabs: TRIP_SORT_TABS,
        options: rankAndFilterTripOptions(
          payload.rawOptions,
          appliedSort,
          appliedMode,
          payload.recommendedOptionId,
        ),
        warnings: payload.warnings,
      };
    }

    const computePromise = (async () => {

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
        maxOptions: 24,
        arriveByMs,
      }),
      transitOnlyQuery ? Promise.resolve(null) : this.fetchOsrmRoute('driving', from, to),
      !transitOnlyQuery && distKm <= 25 ? this.fetchOsrmRoute('cycling', from, to) : Promise.resolve(null),
      !transitOnlyQuery && distKm <= 14 ? this.fetchOsrmRoute('foot', from, to) : Promise.resolve(null),
      transitOnlyQuery
        ? Promise.resolve({ parkings: [] as ParkingRecord[] })
        : Promise.resolve(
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
      !transitOnlyQuery && distKm <= 25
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
      transitOnlyQuery ? Promise.resolve(null) : Promise.resolve(this.fuelPriceService.findNearestStation(from.lat, from.lon, 8_000)),
    ]);

    const allOptions: TripOption[] = [];

    // 1. Public Transit + Rail options
    if (transitRes.status === 'fulfilled' && transitRes.value.length > 0) {
      allOptions.push(...transitRes.value);
    } else if (transitRes.status === 'rejected') {
      console.error('[TripPlannerService] queryTransitItineraries failed:', transitRes.reason);
    }

    // 2. Car + Parking + MIMIT fuel cost estimate (skipped on transit/train-only queries)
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
    const estTollEur = driveKm > 25 ? Number(((driveKm - 20) * 0.075).toFixed(2)) : 0;
    const totalCarCostEur = Number((fuelCostEur + estTollEur).toFixed(2));

    const nearbyParkings: ParkingRecord[] =
      !transitOnlyQuery && destParkingsRes.status === 'fulfilled'
        ? destParkingsRes.value.parkings
            .filter((p) => p.freeSpots !== null && p.freeSpots > 0)
            .sort(
              (a, b) =>
                haversineDistanceMeters(to.lat, to.lon, a.lat, a.lon) -
                haversineDistanceMeters(to.lat, to.lon, b.lat, b.lon),
            )
            .slice(0, 3)
        : [];

    if (!transitOnlyQuery) allOptions.push({
      id: 'car-direct',
      modeSummary: 'car',
      title: 'In Auto',
      subtitle: `${(driveData.distanceMeters / 1000).toFixed(1)} km · Carburante ~${fuelCostEur.toFixed(2)} €${estTollEur >= 1 ? ` · Pedaggio ~${estTollEur.toFixed(2)} €` : ''}`,
      totalDurationSec: driveData.durationSec,
      totalDistanceMeters: driveData.distanceMeters,
      walkingDistanceMeters: 0,
      transfers: 0,
      departureMs,
      arrivalMs: departureMs + driveData.durationSec * 1000,
      estimatedCostEur: totalCarCostEur,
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
        // Avoid 4th sequential slow OSRM call when parking is close to destination (S3)
        const parkDrive =
          walkFromP <= 450
            ? {
                distanceMeters: driveData.distanceMeters,
                durationSec: driveData.durationSec + 35,
                shape: driveData.shape,
                steps: driveData.steps,
              }
            : ((await this.fetchOsrmRoute(
                'driving',
                from,
                {
                  lat: bestP.lat,
                  lon: bestP.lon,
                  name: bestP.name,
                },
                650,
              )) ?? {
                distanceMeters: driveData.distanceMeters,
                durationSec: driveData.durationSec + 60,
                shape: buildCurvedOrDirectLine(from.lat, from.lon, bestP.lat, bestP.lon),
                steps: driveData.steps,
              });
        const parkingSearchSec = estimateParkingSearchSec(freeSpots);
        const searchMin = Math.max(1, Math.round(parkingSearchSec / 60));
        const finalWalkSec = walkFromP >= 25 ? Math.max(30, Math.round(walkFromP / 1.32)) : 0;
        const totalParkDur = parkDrive.durationSec + parkingSearchSec + finalWalkSec;
        const parkDriveKm = parkDrive.distanceMeters / 1000;
        const parkEstTollEur = parkDriveKm > 25 ? Number(((parkDriveKm - 20) * 0.075).toFixed(2)) : 0;
        const parkTotalCostEur = Number((fuelCostEur + parkEstTollEur).toFixed(2));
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
          subtitle: `${freeSpots} posti liberi · +${searchMin} min ricerca posto${walkFromP >= 25 ? ` · ${walkFromP}m a piedi` : ''}${parkEstTollEur >= 1 ? ` · Pedaggio ~${parkEstTollEur.toFixed(2)} €` : ''}`,
          totalDurationSec: totalParkDur,
          totalDistanceMeters: parkDrive.distanceMeters + walkFromP,
          walkingDistanceMeters: walkFromP,
          transfers: 1,
          departureMs,
          arrivalMs: departureMs + totalParkDur * 1000,
          estimatedCostEur: parkTotalCostEur,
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
    if (!transitOnlyQuery && distKm <= 25) {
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
    if (!transitOnlyQuery && distKm <= 14) {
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

    // 5. Intermodal First-Mile Synthesis: Sharing + Transit (M2) & Park & Ride (M1)
    const transitPool = allOptions.filter(
      (o) =>
        (o.modeSummary === 'transit' || o.modeSummary === 'train' || o.modeSummary === 'multimodal') &&
        !hasPrivateAccessLeg(o),
    );
    if (!transitOnlyQuery && transitPool.length > 0 && distKm >= 2.0) {
      // M2: Sharing (scooter/bike within 350m, battery >= 20%) -> First transit boarding stop
      const sharingNear =
        originSharingRes.status === 'fulfilled' && originSharingRes.value
          ? originSharingRes.value.items
              .filter(
                (it) =>
                  (it.category !== 'station' || (it.freeBikes ?? 0) > 0) &&
                  (it.batteryPct === null || it.batteryPct >= 20) &&
                  haversineDistanceMeters(from.lat, from.lon, it.lat, it.lon) <= 350,
              )
              .sort(
                (a, b) =>
                  haversineDistanceMeters(from.lat, from.lon, a.lat, a.lon) -
                  haversineDistanceMeters(from.lat, from.lon, b.lat, b.lon),
              )
          : [];

      const bestLongWalkTransit = [...transitPool]
        .filter((o) => {
          const firstLeg = o.legs[0];
          return (
            firstLeg?.mode === 'walk' &&
            firstLeg.distanceMeters >= 550 &&
            firstLeg.distanceMeters <= 3_000 &&
            o.legs.some((l) => l.mode === 'transit')
          );
        })
        .sort((a, b) => a.totalDurationSec - b.totalDurationSec)[0];

      if (sharingNear.length > 0 && bestLongWalkTransit) {
        const sItem = sharingNear[0];
        const firstWalk = bestLongWalkTransit.legs[0];
        const restLegs = bestLongWalkTransit.legs.slice(1);
        const walkToVehM = Math.round(haversineDistanceMeters(from.lat, from.lon, sItem.lat, sItem.lon));
        const walkToVehSec = walkToVehM > 20 ? Math.round(walkToVehM / 1.32) : 0;
        const rideDistM = Math.round(
          haversineDistanceMeters(sItem.lat, sItem.lon, firstWalk.toLat, firstWalk.toLon) * 1.22,
        );
        const rideSec = Math.max(90, Math.round(rideDistM / 4.45) + 45);
        const savedSec = Math.max(0, firstWalk.durationSec - (walkToVehSec + rideSec));
        if (savedSec >= 120) {
          const sharingCost = Number((1.0 + (rideSec / 60) * 0.25).toFixed(2));
          const accessLegs: TripLeg[] = [];
          const boardMs = restLegs[0]?.departureMs ?? departureMs + (walkToVehSec + rideSec) * 1000;
          if (walkToVehSec > 0) {
            accessLegs.push({
              mode: 'walk',
              fromName: fromLabel,
              toName: `${sItem.operator} (${walkToVehM}m)`,
              fromLat: from.lat,
              fromLon: from.lon,
              toLat: sItem.lat,
              toLon: sItem.lon,
              distanceMeters: walkToVehM,
              durationSec: walkToVehSec,
              departureMs: boardMs - (walkToVehSec + rideSec) * 1000,
              arrivalMs: boardMs - rideSec * 1000,
              shape: [[from.lat, from.lon], [sItem.lat, sItem.lon]],
            });
          }
          accessLegs.push({
            mode: 'micromobility',
            fromName: sItem.name || sItem.operator,
            toName: firstWalk.toName,
            fromLat: sItem.lat,
            fromLon: sItem.lon,
            toLat: firstWalk.toLat,
            toLon: firstWalk.toLon,
            distanceMeters: rideDistM,
            durationSec: rideSec,
            departureMs: boardMs - rideSec * 1000,
            arrivalMs: boardMs,
            operator: sItem.operator,
            shape: buildCurvedOrDirectLine(sItem.lat, sItem.lon, firstWalk.toLat, firstWalk.toLon),
          });
          allOptions.push({
            id: `sharing-transit-${sItem.id}-${bestLongWalkTransit.id}`,
            modeSummary: 'multimodal',
            title: `${sItem.operator} + ${bestLongWalkTransit.title}`,
            subtitle: `Risparmi ~${Math.round(savedSec / 60)} min di cammino → ${firstWalk.toName}`,
            totalDurationSec: Math.max(60, bestLongWalkTransit.totalDurationSec - savedSec),
            totalDistanceMeters: Math.max(100, bestLongWalkTransit.totalDistanceMeters - firstWalk.distanceMeters + walkToVehM + rideDistM),
            walkingDistanceMeters: Math.max(0, bestLongWalkTransit.walkingDistanceMeters - firstWalk.distanceMeters + walkToVehM),
            transfers: bestLongWalkTransit.transfers + 1,
            departureMs: boardMs - (walkToVehSec + rideSec) * 1000,
            arrivalMs: bestLongWalkTransit.arrivalMs,
            estimatedCostEur: Number(((bestLongWalkTransit.estimatedCostEur ?? 1.8) + sharingCost).toFixed(2)),
            co2Grams: (bestLongWalkTransit.co2Grams ?? 0) + Math.round((rideDistM / 1000) * 8),
            hasLiveData: true,
            sharingSuggestion: sItem,
            tags: ['live', 'greenest'],
            legs: [...accessLegs, ...restLegs],
          });
        }
      }

      // M1: Park & Ride (Auto -> Live car park near first boarding station -> Transit)
      if (distKm >= 3.5) {
        const bestTransitForPr = [...transitPool]
          .filter((o) => {
            const firstT = o.legs.find((l) => l.mode === 'transit');
            return Boolean(firstT && haversineDistanceMeters(from.lat, from.lon, firstT.fromLat, firstT.fromLon) >= 1_000);
          })
          .sort((a, b) => a.totalDurationSec - b.totalDurationSec)[0];

        if (bestTransitForPr) {
          const firstT = bestTransitForPr.legs.find((l) => l.mode === 'transit')!;
          const prBox = this.parkingService.getParkingsInBounds(
            {
              minLat: firstT.fromLat - 0.009,
              maxLat: firstT.fromLat + 0.009,
              minLon: firstT.fromLon - 0.012,
              maxLon: firstT.fromLon + 0.012,
            },
            15,
          );
          const prPark = prBox.parkings
            .filter(
              (p) =>
                p.freeSpots !== null &&
                p.freeSpots > 0 &&
                haversineDistanceMeters(p.lat, p.lon, firstT.fromLat, firstT.fromLon) <= 900,
            )
            .sort(
              (a, b) =>
                haversineDistanceMeters(a.lat, a.lon, firstT.fromLat, firstT.fromLon) -
                haversineDistanceMeters(b.lat, b.lon, firstT.fromLat, firstT.fromLon),
            )[0];

          if (prPark) {
            const drivePrDistM = Math.round(haversineDistanceMeters(from.lat, from.lon, prPark.lat, prPark.lon) * 1.28);
            const drivePrSec = Math.max(120, Math.round(drivePrDistM / 9.5));
            const parkSearchSec = estimateParkingSearchSec(prPark.freeSpots ?? 10);
            const walkPrM = Math.round(haversineDistanceMeters(prPark.lat, prPark.lon, firstT.fromLat, firstT.fromLon));
            const walkPrSec = walkPrM > 25 ? Math.round(walkPrM / 1.32) : 0;
            const firstTIdx = bestTransitForPr.legs.indexOf(firstT);
            const restLegs = bestTransitForPr.legs.slice(firstTIdx);
            const prFuelEur = Number((((drivePrDistM / 1000) / 100) * 6.4 * avgPricePerLiter).toFixed(2));
            const boardMs = firstT.departureMs ?? departureMs + (drivePrSec + parkSearchSec + walkPrSec) * 1000;
            const totalAccessSec = drivePrSec + parkSearchSec + walkPrSec;
            const prLegs: TripLeg[] = [
              {
                mode: 'car',
                fromName: fromLabel,
                toName: prPark.name,
                fromLat: from.lat,
                fromLon: from.lon,
                toLat: prPark.lat,
                toLon: prPark.lon,
                distanceMeters: drivePrDistM,
                durationSec: drivePrSec,
                departureMs: boardMs - totalAccessSec * 1000,
                arrivalMs: boardMs - (parkSearchSec + walkPrSec) * 1000,
                shape: buildCurvedOrDirectLine(from.lat, from.lon, prPark.lat, prPark.lon),
              },
            ];
            if (walkPrSec > 0) {
              prLegs.push({
                mode: 'walk',
                fromName: prPark.name,
                toName: firstT.fromName,
                fromLat: prPark.lat,
                fromLon: prPark.lon,
                toLat: firstT.fromLat,
                toLon: firstT.fromLon,
                distanceMeters: walkPrM,
                durationSec: walkPrSec,
                departureMs: boardMs - walkPrSec * 1000,
                arrivalMs: boardMs,
                shape: [[prPark.lat, prPark.lon], [firstT.fromLat, firstT.fromLon]],
              });
            }
            const restWalkM = restLegs.filter((l) => l.mode === 'walk').reduce((a, l) => a + l.distanceMeters, 0);
            const restDistM = restLegs.reduce((a, l) => a + l.distanceMeters, 0);
            const restDurSec = Math.max(60, Math.round(((bestTransitForPr.arrivalMs - boardMs) / 1000)));
            allOptions.push({
              id: `park-ride-${prPark.id}-${bestTransitForPr.id}`,
              modeSummary: 'multimodal',
              title: `Park & Ride (${prPark.name}) + ${bestTransitForPr.title}`,
              subtitle: `${prPark.freeSpots} posti liberi · ${walkPrM}m da ${firstT.fromName}`,
              totalDurationSec: totalAccessSec + restDurSec,
              totalDistanceMeters: drivePrDistM + walkPrM + restDistM,
              walkingDistanceMeters: walkPrM + restWalkM,
              transfers: bestTransitForPr.transfers + 1,
              departureMs: boardMs - totalAccessSec * 1000,
              arrivalMs: bestTransitForPr.arrivalMs,
              estimatedCostEur: Number(((bestTransitForPr.estimatedCostEur ?? 1.8) + prFuelEur).toFixed(2)),
              co2Grams: (bestTransitForPr.co2Grams ?? 0) + Math.round((drivePrDistM / 1000) * 138),
              hasLiveData: true,
              parkingSearchSec: parkSearchSec,
              selectedParking: prPark,
              tags: ['live'],
              legs: [...prLegs, ...restLegs],
            });
          }
        }
      }
    }

    // 6. Flight option is completely disabled per user request
    void distKm;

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
        (a.departureMs ?? Number.MAX_SAFE_INTEGER) - (b.departureMs ?? Number.MAX_SAFE_INTEGER) ||
        a.totalDurationSec - b.totalDurationSec,
    );

    if (transitRes.status === 'fulfilled' && transitRes.value.length === 0) {
      warnings.push(
        'Nessuna corsa TPL/treno compatibile trovata nella finestra selezionata; mostrate tutte le altre opzioni.',
      );
    }

    const { options: enrichedOptions, recommendedOptionId } = enrichTripOptions(allOptions);
    const finalWarnings = warnings.length > 0 ? warnings : undefined;
    const cachedPayload = {
      expiresAt: Date.now() + 60_000,
      rawOptions: enrichedOptions,
      recommendedOptionId,
      warnings: finalWarnings,
      straightDistanceMeters,
    };
    this.planCache.delete(cacheKey);
    this.planCache.set(cacheKey, cachedPayload);
    while (this.planCache.size > 150) {
      const oldest = this.planCache.keys().next().value;
      if (oldest === undefined) break;
      this.planCache.delete(oldest);
    }
    return cachedPayload;
    })();

    this.planInFlight.set(cacheKey, computePromise);
    let computed: { rawOptions: TripOption[]; recommendedOptionId?: string; warnings?: string[]; straightDistanceMeters: number };
    try {
      computed = await computePromise;
    } finally {
      this.planInFlight.delete(cacheKey);
    }

    const allDedupedOptions = rankAndFilterTripOptions(
      computed.rawOptions,
      appliedSort,
      'all',
      computed.recommendedOptionId,
    );
    const sortedOptions =
      appliedMode === 'all'
        ? allDedupedOptions
        : rankAndFilterTripOptions(
            computed.rawOptions,
            appliedSort,
            appliedMode,
            computed.recommendedOptionId,
          );

    return {
      from,
      to,
      departureMs,
      arriveByMs,
      computedAtMs: Date.now(),
      straightDistanceMeters: computed.straightDistanceMeters,
      recommendedOptionId: computed.recommendedOptionId,
      appliedSort,
      appliedMode,
      availableModes: computeAvailableModes(allDedupedOptions),
      sortTabs: TRIP_SORT_TABS,
      options: sortedOptions,
      warnings: computed.warnings,
    };
  }

  async getNearbyHub(
    lat: number,
    lon: number,
    radiusMeters = 850,
    fuelType = 'Benzina',
  ): Promise<NearbyHubResponse> {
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
    const normalizedFuel = fuelType.trim().toLowerCase() === 'diesel' ? 'Gasolio' : fuelType.trim() || 'Benzina';
    const fuelNeedle = normalizedFuel.toLowerCase();
    const isSelfDefault = fuelNeedle === 'benzina' || fuelNeedle === 'gasolio';
    const fuelBox = this.fuelPriceService.getStationsInBounds(
      {
        minLat: lat - degLat * 2.5,
        maxLat: lat + degLat * 2.5,
        minLon: lon - degLon * 2.5,
        maxLon: lon + degLon * 2.5,
      },
      { maxStations: 60, selfOnly: isSelfDefault, fuelType: normalizedFuel },
    );
    let cheapestFuel: NearbyHubResponse['cheapestFuel'];
    for (const st of fuelBox.stations) {
      const priceEntry =
        st.prices.find((p) => p.fuel.toLowerCase().includes(fuelNeedle) && p.isSelf) ??
        st.prices.find((p) => p.fuel.toLowerCase().includes(fuelNeedle));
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
