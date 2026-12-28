import type { TripLeg, TripOption } from '../../types';
import { resolveTripLegVisual } from '../../../../shared/utils/operatorLogos';

export type ItineraryVisualMode =
  | 'express'
  | 'intercity'
  | 'regional'
  | 'metro'
  | 'tram'
  | 'bus'
  | 'ferry'
  | 'car'
  | 'bike'
  | 'walk';

export const MODE_META: Record<ItineraryVisualMode, { name: string; color: string }> = {
  express: { name: 'Alta Velocità', color: '#c52840' },
  intercity: { name: 'Intercity', color: '#1d4ed8' },
  regional: { name: 'Regionale', color: '#008065' },
  metro: { name: 'Metro', color: '#1959ee' },
  tram: { name: 'Tram', color: '#d97706' },
  bus: { name: 'Bus / Pullman', color: '#754ccf' },
  ferry: { name: 'Nave / Traghetto', color: '#0284c7' },
  car: { name: 'Auto', color: '#334155' },
  bike: { name: 'Bici / Sharing', color: '#16a34a' },
  walk: { name: 'A piedi', color: '#64748b' },
};

export interface EntrancePoint {
  id: string;
  lat: number;
  lon: number;
  name: string;
  kind: 'entry' | 'exit' | 'stop';
  mode: ItineraryVisualMode;
  platform?: string;
  terminus?: string;
}

export interface NormalizedLeg {
  index: number;
  visualMode: ItineraryVisualMode;
  rawMode: TripLeg['mode'];
  brandColor: string;
  brandTextColor: string;
  operatorLogoUrl?: string;
  operatorLabel: string;
  entranceKind?: 'station' | 'metro' | 'stop';
  bearingDeg?: number;
  fromName: string;
  toName: string;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  /** Relative start minute from option departure */
  start: number;
  /** Relative end minute from option departure */
  end: number;
  /** Duration in minutes (minimum 1) */
  minutes: number;
  /** Waiting minutes right before boarding this leg */
  wait: number;
  distanceMeters: number;
  departureMs: number;
  arrivalMs: number;
  scheduledDepartureMs?: number;
  scheduledArrivalMs?: number;
  code: string;
  operator: string;
  terminus: string;
  platform: string;
  status: string;
  liveStatus?: TripLeg['liveTimingStatus'];
  delaySec: number;
  isLive: boolean;
  stopCount?: number;
  via: Array<{ name: string; lat?: number; lon?: number; timeMs?: number }>;
  fullStops: Array<{
    name: string;
    lat?: number;
    lon?: number;
    timeMs?: number;
    role: 'before' | 'board' | 'ride' | 'alight' | 'after';
  }>;
  steps: Array<{ instruction: string; distanceMeters: number; durationSec: number }>;
  shape: Array<[number, number]>;
  tip: string;
  vehicleId?: string;
  monitorUrl?: string;
  monitorLabel?: string;
}

export interface NormalizedOption {
  id: string;
  raw: TripOption;
  label: string;
  modeSummary: TripOption['modeSummary'];
  priceEur?: number;
  co2Grams?: number;
  departureMs: number;
  arrivalMs: number;
  totalMinutes: number;
  transfers: number;
  hasLiveData: boolean;
  liveSummaryKind: 'delayed' | 'early' | 'on_time' | 'cancelled' | 'scheduled';
  liveSummaryText?: string;
  legs: NormalizedLeg[];
  entrancePoints: EntrancePoint[];
  comparisonHint?: string;
}

export function formatClockFromMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatClockOffset(baseMs: number, offsetMin: number): string {
  return formatClockFromMs(baseMs + Math.round(offsetMin) * 60_000);
}

export function formatDurationMin(totalMin: number): string {
  const min = Math.max(0, Math.round(totalMin));
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(meters >= 10_000 ? 0 : 1)} km`;
}

function classifyLegMode(leg: TripLeg): ItineraryVisualMode {
  if (leg.mode === 'walk') return 'walk';
  if (leg.mode === 'car') return 'car';
  if (leg.mode === 'bike' || leg.mode === 'micromobility') return 'bike';
  if (leg.vehicleType === 'ship') return 'ferry';

  const lineUpper = (leg.line || '').toUpperCase();
  const opUpper = (leg.operator || '').toUpperCase();

  if (leg.vehicleType === 'metro' || /\bM[1-5]\b/.test(lineUpper) || /METRO/i.test(lineUpper)) {
    return 'metro';
  }
  if (leg.vehicleType === 'tram' || /TRAM/i.test(lineUpper)) {
    return 'tram';
  }
  if (leg.vehicleType === 'train') {
    if (
      /\b(FR|FA|FB|AV|TGV|ITALO|FRECCIAROSSA|FRECCIARGENTO|FRECCIABIANCA|OUIGO|LYRIA)\b/.test(
        lineUpper,
      ) ||
      /ITALO|FRECCIAROSSA|NTV/.test(opUpper)
    ) {
      return 'express';
    }
    if (/\b(IC|ICN|EC|EN|INTERCITY|EUROCITY)\b/.test(lineUpper)) {
      return 'intercity';
    }
    return 'regional';
  }
  return 'bus';
}

function isTransitVisualMode(mode: ItineraryVisualMode): boolean {
  return (
    mode === 'express' ||
    mode === 'intercity' ||
    mode === 'regional' ||
    mode === 'metro' ||
    mode === 'tram' ||
    mode === 'bus' ||
    mode === 'ferry'
  );
}

function buildPlatformText(leg: TripLeg, mode: ItineraryVisualMode): string {
  if (leg.confirmedPlatform) return `Bin. ${leg.confirmedPlatform} (confermato)`;
  if (leg.platformLabel) return leg.platformLabel;
  if (leg.scheduledPlatform) return `Bin. ${leg.scheduledPlatform} (previsto)`;
  if (mode === 'metro') return 'Ingresso banchina metro';
  if (mode === 'bus') return 'Fermata / stallo bus';
  if (mode === 'tram') return 'Banchina tram';
  if (mode === 'ferry') return 'Imbarco / molo';
  return '';
}

function buildLiveStatusText(leg: TripLeg): string {
  if (leg.liveTimingStatus === 'cancelled') return 'Cancellato';
  const delayMin =
    typeof leg.delaySec === 'number' && Number.isFinite(leg.delaySec)
      ? Math.round(leg.delaySec / 60)
      : 0;
  if (delayMin >= 1) return `+${delayMin} min`;
  if (delayMin <= -1) return `${delayMin} min anticipo`;
  if (leg.isLive) return 'In orario';
  return 'Programmato';
}

function buildLegTip(leg: TripLeg, mode: ItineraryVisualMode, option: TripOption): string {
  if (leg.liveNote) return leg.liveNote;

  const delayMin =
    typeof leg.delaySec === 'number' && Number.isFinite(leg.delaySec)
      ? Math.round(leg.delaySec / 60)
      : 0;
  const distStr = formatDistance(leg.distanceMeters);

  if (mode === 'walk') {
    return distStr
      ? `Cammina per ${distStr} verso ${leg.toName}. Segui gli ingressi pedonali indicati sulla mappa.`
      : `Raggiungi a piedi ${leg.toName}.`;
  }
  if (mode === 'bike') {
    return distStr
      ? `Pedala per ${distStr} fino a ${leg.toName}. Controlla piste ciclabili e rastrelliere in arrivo.`
      : `Prosegui in bici verso ${leg.toName}.`;
  }
  if (mode === 'car') {
    const fuel = option.fuelEstimate
      ? ` Carburante stimato: ~${option.fuelEstimate.estimatedEur.toFixed(2)} € (${option.fuelEstimate.liters.toFixed(1)} L).`
      : '';
    const park = option.parkingSuggestions?.[0]
      ? ` Parcheggio vicino: ${option.parkingSuggestions[0].name}.`
      : '';
    return `Guida verso ${leg.toName}${distStr ? ` (${distStr})` : ''}.${fuel}${park}`;
  }

  const delayHint =
    delayMin >= 2 ? ` Attenzione: corsa segnalata con +${delayMin} min di ritardo.` : '';

  if (mode === 'metro') {
    return `Accedi dall'ingresso metro di ${leg.fromName} e prendi la direzione ${leg.headsign || leg.toName}. Scendi a ${leg.toName}.${delayHint}`;
  }
  if (mode === 'tram') {
    return `Raggiungi la fermata tram ${leg.fromName} e sali sul mezzo diretto a ${leg.headsign || leg.toName}.${delayHint}`;
  }
  if (mode === 'bus') {
    return `Controlla la destinazione "${leg.headsign || leg.toName}" sul display del pullman a ${leg.fromName}.${delayHint}`;
  }
  if (mode === 'ferry') {
    return `Presentati al molo di imbarco a ${leg.fromName} con qualche minuto di anticipo.${delayHint}`;
  }
  const plat = leg.confirmedPlatform || leg.scheduledPlatform;
  const platText = plat ? ` al binario ${plat}` : ' sul tabellone di stazione';
  return `Verifica il numero ${leg.line || 'del treno'}${platText} a ${leg.fromName} e scendi a ${leg.toName}.${delayHint}`;
}

export function buildOptionLabel(opt: TripOption, index: number): string {
  if (opt.recommendationLabel) return opt.recommendationLabel;
  if (opt.modeSummary === 'car') return 'In auto';
  if (opt.modeSummary === 'bike') return 'In bici';
  if (opt.modeSummary === 'walk') return 'A piedi';
  if (opt.modeSummary === 'micromobility') return 'Sharing';
  if (opt.modeSummary === 'car_park') return 'Auto + Mezzi';
  if (opt.tags.includes('fastest')) return 'Più veloce';
  if (opt.tags.includes('cheapest')) return 'Più economico';
  if (opt.tags.includes('greenest')) return 'Più sostenibile';
  if (opt.tags.includes('direct')) return 'Diretto';
  if (index === 0) return 'Consigliato';
  return opt.title || `Opzione ${index + 1}`;
}

export function normalizeTripOptions(options: TripOption[]): NormalizedOption[] {
  if (!options.length) return [];

  const normalized: NormalizedOption[] = options.map((opt, optIdx) => {
    const baseMs = Number.isFinite(opt.departureMs) && opt.departureMs > 0
      ? opt.departureMs
      : opt.legs[0]?.departureMs || Date.now();
    const rawTotalMin = Math.max(1, Math.round((opt.totalDurationSec || 60) / 60));

    let cursorMin = 0;
    const legs: NormalizedLeg[] = opt.legs.map((leg, idx) => {
      const visualMode = classifyLegMode(leg);
      const legDurMin = Math.max(1, Math.round((leg.durationSec || 60) / 60));
      let waitMin = 0;
      let startMin = cursorMin;

      if (idx > 0 && leg.departureMs && baseMs) {
        const computedStart = Math.round((leg.departureMs - baseMs) / 60_000);
        if (computedStart > cursorMin && computedStart - cursorMin <= 180) {
          waitMin = computedStart - cursorMin;
          startMin = computedStart;
        }
      }

      const endMin = startMin + legDurMin;
      cursorMin = endMin;

      const legDepMs = leg.departureMs || baseMs + startMin * 60_000;
      const legArrMs = leg.arrivalMs || baseMs + endMin * 60_000;

      const rawVia = leg.intermediateStops || [];
      const via = rawVia.map((s, sIdx) => {
        const frac = rawVia.length > 1 ? sIdx / (rawVia.length - 1) : 0.5;
        const interpMs =
          typeof s.timeMs === 'number' && Number.isFinite(s.timeMs)
            ? s.timeMs
            : legDepMs > 0 && legArrMs > legDepMs
              ? Math.round(legDepMs + frac * (legArrMs - legDepMs))
              : undefined;
        return {
          name: s.name,
          lat: s.lat,
          lon: s.lon,
          timeMs: interpMs,
        };
      });

      const rawFullStops = leg.fullTripStops || [];
      const fullStops =
        rawFullStops.length >= 2
          ? rawFullStops.map((s) => ({
              name: s.name,
              lat: s.lat,
              lon: s.lon,
              timeMs: typeof s.timeMs === 'number' && Number.isFinite(s.timeMs) ? s.timeMs : undefined,
              role: s.role,
            }))
          : via.map((s, idx) => ({
              ...s,
              role: (idx === 0 ? 'board' : idx === via.length - 1 ? 'alight' : 'ride') as
                | 'before'
                | 'board'
                | 'ride'
                | 'alight'
                | 'after',
            }));

      const viaCoords: Array<[number, number]> = via
        .filter(
          (s): s is { name: string; lat: number; lon: number; timeMs: number | undefined } =>
            typeof s.lat === 'number' &&
            Number.isFinite(s.lat) &&
            typeof s.lon === 'number' &&
            Number.isFinite(s.lon),
        )
        .map((s) => [s.lat, s.lon]);

      // Fix straight-line metro/transit legs: when API returns only 2 endpoints [from, to]
      // but intermediateStops contain real coordinates, thread the polyline through via stops.
      let shape: Array<[number, number]>;
      if (Array.isArray(leg.shape) && leg.shape.length > 2) {
        shape = leg.shape;
      } else if (viaCoords.length > 0) {
        const stitched: Array<[number, number]> = [[leg.fromLat, leg.fromLon]];
        for (const pt of viaCoords) {
          const prev = stitched[stitched.length - 1];
          if (Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.00005) {
            stitched.push(pt);
          }
        }
        const last = stitched[stitched.length - 1];
        if (Math.hypot(leg.toLat - last[0], leg.toLon - last[1]) > 0.00005) {
          stitched.push([leg.toLat, leg.toLon]);
        }
        shape = stitched.length >= 2 ? stitched : [[leg.fromLat, leg.fromLon], [leg.toLat, leg.toLon]];
      } else {
        shape =
          Array.isArray(leg.shape) && leg.shape.length >= 2
            ? leg.shape
            : [
                [leg.fromLat, leg.fromLon],
                [leg.toLat, leg.toLon],
              ];
      }

      const steps = (leg.steps || []).map((st) => ({
        instruction: st.instruction,
        distanceMeters: st.distanceMeters,
        durationSec: st.durationSec,
      }));

      // Resolve real operator logo & brand colors from shared catalog
      const legVisual = resolveTripLegVisual({
        mode: leg.mode,
        vehicleType: leg.vehicleType,
        operator: leg.operator,
        line: leg.line,
        source: leg.source,
        fromLat: leg.fromLat,
        fromLon: leg.fromLon,
      });

      const isWalk = visualMode === 'walk';
      const isCar = visualMode === 'car';
      const isBike = visualMode === 'bike' && leg.mode !== 'micromobility';
      const brandColor = isWalk
        ? '#eef0f4'
        : isCar
          ? '#334155'
          : isBike
            ? '#15803d'
            : legVisual.lineBg || MODE_META[visualMode].color;
      const brandTextColor = isWalk
        ? '#525866'
        : isCar || isBike
          ? '#ffffff'
          : legVisual.lineFg || '#ffffff';

      const isRailOrMetro =
        visualMode === 'express' ||
        visualMode === 'intercity' ||
        visualMode === 'regional' ||
        visualMode === 'metro';
      const entranceKind: NormalizedLeg['entranceKind'] =
        visualMode === 'metro'
          ? 'metro'
          : isRailOrMetro
            ? 'station'
            : visualMode === 'tram' || visualMode === 'bus'
              ? 'stop'
              : undefined;

      // Compute initial bearing from shape to hint stop direction
      let bearingDeg: number | undefined;
      if (shape.length >= 2) {
        const [lat1, lon1] = shape[0];
        const nextPt = shape.find(([la, lo]) => Math.hypot(la - lat1, lo - lon1) > 0.0001) ?? shape[1];
        const dLon = ((nextPt[1] - lon1) * Math.PI) / 180;
        const rLat1 = (lat1 * Math.PI) / 180;
        const rLat2 = (nextPt[0] * Math.PI) / 180;
        const y = Math.sin(dLon) * Math.cos(rLat2);
        const x = Math.cos(rLat1) * Math.sin(rLat2) - Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
        bearingDeg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
      }

      const opKey = `${legVisual.logo?.label || ''} ${leg.operator || ''} ${leg.source || ''}`.toLowerCase();
      const isRailMode =
        visualMode === 'express' || visualMode === 'intercity' || visualMode === 'regional';
      let displayCode = isTransitVisualMode(visualMode)
        ? legVisual.lineCode || leg.line || MODE_META[visualMode].name
        : MODE_META[visualMode].name;

      // Preserve/recover train numbers (especially Italo when leg.line is just "Italo" or "IT")
      let extractedTrainNum: string | undefined;
      if (isRailMode) {
        const directDigits = (displayCode || '').match(/\d{2,6}/);
        if (directDigits) {
          extractedTrainNum = directDigits[0];
        } else {
          const candidates = [leg.line, leg.tripId, leg.vehicleId].filter(Boolean) as string[];
          for (const raw of candidates) {
            // Prefer 4-digit train numbers (e.g. Italo 9927, 8914, FR 9635) or 3-5 digits
            const m4 = raw.match(/(?:^|[^\d])([89]\d{3}|\d{3,5})(?:[^\d]|$)/);
            if (m4) {
              extractedTrainNum = m4[1];
              break;
            }
          }
          if (extractedTrainNum) {
            if (opKey.includes('italo') || /\bitalo\b|^it$/i.test(displayCode.trim())) {
              displayCode = `Italo ${extractedTrainNum}`;
            } else {
              displayCode = `${displayCode} ${extractedTrainNum}`.trim();
            }
          }
        }
      }

      let monitorUrl: string | undefined;
      let monitorLabel: string | undefined;
      if (opKey.includes('flixbus')) {
        monitorUrl = 'https://www.flixbus.it/track';
        monitorLabel = 'FlixBus Track';
      } else if (opKey.includes('italo')) {
        monitorUrl = 'https://www.italotreno.it/it/italo-in-tempo-reale';
        monitorLabel = 'Italo Live';
      } else if (opKey.includes('trenord')) {
        monitorUrl = 'https://www.trenord.it/linee-e-orari/circolazione/stato-del-servizio/';
        monitorLabel = 'Trenord Live';
      } else if (opKey.includes('trenitalia') || isRailMode) {
        const numMatch = extractedTrainNum || (leg.line || '').match(/\d{2,6}/)?.[0];
        monitorUrl = numMatch
          ? `http://www.viaggiatreno.it/infomobilitamobile/pages/cercaTreno/cercaTreno.jsp?treno=${encodeURIComponent(numMatch)}`
          : 'http://www.viaggiatreno.it/infomobilitamobile/';
        monitorLabel = 'ViaggiaTreno';
      }

      return {
        index: idx,
        visualMode,
        rawMode: leg.mode,
        brandColor,
        brandTextColor,
        operatorLogoUrl: legVisual.logo?.iconUrl,
        operatorLabel: legVisual.logo?.label || leg.operator || (isTransitVisualMode(visualMode) ? 'Trasporto pubblico' : ''),
        entranceKind,
        bearingDeg,
        fromName: leg.fromName,
        toName: leg.toName,
        fromLat: leg.fromLat,
        fromLon: leg.fromLon,
        toLat: leg.toLat,
        toLon: leg.toLon,
        start: startMin,
        end: endMin,
        minutes: legDurMin,
        wait: waitMin,
        distanceMeters: leg.distanceMeters || 0,
        departureMs: legDepMs,
        arrivalMs: legArrMs,
        scheduledDepartureMs: leg.scheduledDepartureMs,
        scheduledArrivalMs: leg.scheduledArrivalMs,
        code: displayCode,
        operator: legVisual.logo?.label || leg.operator || (isTransitVisualMode(visualMode) ? 'Trasporto pubblico' : ''),
        terminus: leg.headsign || leg.toName,
        platform: buildPlatformText(leg, visualMode),
        status: buildLiveStatusText(leg),
        liveStatus: leg.liveTimingStatus,
        delaySec: typeof leg.delaySec === 'number' ? leg.delaySec : 0,
        isLive: Boolean(leg.isLive),
        stopCount: leg.stopCount,
        via,
        fullStops,
        steps,
        shape,
        tip: buildLegTip(leg, visualMode, opt),
        vehicleId: leg.vehicleId,
        monitorUrl,
        monitorLabel,
      };
    });

    const totalMinutes = Math.max(rawTotalMin, cursorMin, 1);

    // Derive accurate access points:
    // - 'entry' / 'exit' ONLY for train & metro stations
    // - 'stop' for street tram & bus stops (never labeled as station entrances)
    const entrancePoints: EntrancePoint[] = [];
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      if (!isTransitVisualMode(leg.visualMode)) continue;

      const isStationMode =
        leg.visualMode === 'express' ||
        leg.visualMode === 'intercity' ||
        leg.visualMode === 'regional' ||
        leg.visualMode === 'metro';
      const isStreetMode = leg.visualMode === 'tram' || leg.visualMode === 'bus';

      if (isStreetMode) {
        entrancePoints.push({
          id: `${opt.id}-stop-${i}`,
          lat: leg.fromLat,
          lon: leg.fromLon,
          name: leg.fromName,
          kind: 'stop',
          mode: leg.visualMode,
          terminus: leg.terminus,
        });
        continue;
      }

      if (!isStationMode) continue;

      const prev = legs[i - 1];
      const next = legs[i + 1];

      if (!prev || prev.visualMode === 'walk' || prev.visualMode === 'bike' || prev.visualMode === 'car') {
        entrancePoints.push({
          id: `${opt.id}-entry-${i}`,
          lat: leg.fromLat,
          lon: leg.fromLon,
          name: leg.fromName,
          kind: 'entry',
          mode: leg.visualMode,
          platform: leg.platform || undefined,
        });
      }
      if (!next || next.visualMode === 'walk' || next.visualMode === 'bike' || next.visualMode === 'car') {
        entrancePoints.push({
          id: `${opt.id}-exit-${i}`,
          lat: leg.toLat,
          lon: leg.toLon,
          name: leg.toName,
          kind: 'exit',
          mode: leg.visualMode,
          platform: leg.platform || undefined,
        });
      }
    }

    const hasLiveData = Boolean(opt.hasLiveData || legs.some((l) => l.isLive));
    const transitLegs = legs.filter((l) => isTransitVisualMode(l.visualMode));
    let liveSummaryKind: NormalizedOption['liveSummaryKind'] = 'scheduled';
    let liveSummaryText: string | undefined;

    if (transitLegs.some((l) => l.liveStatus === 'cancelled')) {
      liveSummaryKind = 'cancelled';
      liveSummaryText = 'Cancellato';
    } else {
      let maxDelay = 0;
      let minEarly = 0;
      for (const l of transitLegs) {
        if (l.delaySec > maxDelay) maxDelay = l.delaySec;
        if (l.delaySec < minEarly) minEarly = l.delaySec;
      }
      if (maxDelay >= 60) {
        liveSummaryKind = 'delayed';
        liveSummaryText = `+${Math.round(maxDelay / 60)}' ritardo`;
      } else if (minEarly <= -60) {
        liveSummaryKind = 'early';
        liveSummaryText = `${Math.round(minEarly / 60)}' anticipo`;
      } else if (hasLiveData) {
        liveSummaryKind = 'on_time';
        liveSummaryText = 'Live · In orario';
      }
    }

    return {
      id: opt.id || `opt-${optIdx}`,
      raw: opt,
      label: buildOptionLabel(opt, optIdx),
      modeSummary: opt.modeSummary,
      priceEur: typeof opt.estimatedCostEur === 'number' ? opt.estimatedCostEur : undefined,
      co2Grams: typeof opt.co2Grams === 'number' ? opt.co2Grams : undefined,
      departureMs: baseMs,
      arrivalMs: opt.arrivalMs || baseMs + totalMinutes * 60_000,
      totalMinutes,
      transfers: opt.transfers ?? 0,
      hasLiveData,
      liveSummaryKind,
      liveSummaryText,
      legs,
      entrancePoints,
    };
  });

  // Compute comparison hints (time/cost savings vs best reference)
  const fastest = normalized.reduce((best, cur) =>
    cur.totalMinutes < best.totalMinutes ? cur : best,
  );
  const priciest = normalized.reduce(
    (max, cur) => ((cur.priceEur ?? 0) > (max.priceEur ?? 0) ? cur : max),
    normalized[0],
  );

  for (const item of normalized) {
    if (item === fastest && normalized.length > 1) {
      const runnerUp = normalized
        .filter((x) => x !== item)
        .reduce((min, cur) => (cur.totalMinutes < min.totalMinutes ? cur : min));
      const saved = runnerUp.totalMinutes - item.totalMinutes;
      if (saved >= 2) {
        item.comparisonHint = `${formatDurationMin(saved)} più veloce`;
      }
    } else if (
      item.priceEur !== undefined &&
      priciest.priceEur !== undefined &&
      priciest.priceEur - item.priceEur >= 1
    ) {
      const savedEur = priciest.priceEur - item.priceEur;
      item.comparisonHint = `Risparmi ~${savedEur.toFixed(savedEur >= 10 ? 0 : 1)} €`;
    } else if (item.hasLiveData) {
      item.comparisonHint = 'Dati live attivi';
    }
  }

  // Strict chronological ordering by departure time (scheduled transit before instant private modes)
  normalized.sort((a, b) => {
    const aInstant = a.raw.modeBucket === 'instant' ? 1 : 0;
    const bInstant = b.raw.modeBucket === 'instant' ? 1 : 0;
    if (aInstant !== bInstant) return aInstant - bInstant;
    return a.departureMs - b.departureMs || a.arrivalMs - b.arrivalMs || a.totalMinutes - b.totalMinutes;
  });

  return normalized;
}

export function buildDynamicAdvice(params: {
  option: NormalizedOption;
  currentLeg: NormalizedLeg;
  nextLeg?: NormalizedLeg;
  waiting: boolean;
  done: boolean;
  elapsedMin: number;
}): string {
  const { option, currentLeg, nextLeg, waiting, done, elapsedMin } = params;

  if (done) {
    return `Sei arrivato a ${currentLeg.toName}. Per pianificare il ritorno, inverti partenza e destinazione e scegli il nuovo orario.`;
  }

  if (waiting) {
    const leftMin = Math.max(0, Math.round(currentLeg.start - elapsedMin));
    const depStr = formatClockOffset(option.departureMs, currentLeg.start);
    const tight = currentLeg.wait > 0 && currentLeg.wait <= 5;
    const tightNote = tight ? ' Cambio stretto: muoviti subito verso l’accesso.' : '';
    const platNote = currentLeg.platform ? ` (${currentLeg.platform})` : '';
    return `Riparti alle ${depStr} (tra ${leftMin} min)${platNote}.${tightNote} ${currentLeg.tip}`;
  }

  const remainingOnLeg = Math.max(0, Math.round(currentLeg.end - elapsedMin));

  if (nextLeg) {
    if (nextLeg.visualMode === 'walk') {
      const walkDist = formatDistance(nextLeg.distanceMeters);
      return `A ${currentLeg.toName} scendi e cammina${walkDist ? ` per ${walkDist}` : ''} verso ${nextLeg.toName}.`;
    }
    const nextDep = formatClockOffset(option.departureMs, nextLeg.start);
    const modeHint =
      nextLeg.visualMode === 'bus'
        ? `Cerca la fermata del bus ${nextLeg.code} direzione ${nextLeg.terminus}`
        : nextLeg.visualMode === 'tram'
          ? `Raggiungi la banchina del tram ${nextLeg.code} direzione ${nextLeg.terminus}`
          : nextLeg.visualMode === 'metro'
            ? `Segui l’ingresso metro direzione ${nextLeg.terminus}`
            : `Controlla il binario per ${nextLeg.code} sul tabellone`;
    const waitText = nextLeg.wait > 0 ? `${nextLeg.wait} min di cambio` : 'cambio a piedi';
    const delayWarn =
      currentLeg.delaySec >= 120
        ? ` Ritardo attuale +${Math.round(currentLeg.delaySec / 60)} min su questa tratta: verifica la coincidenza.`
        : '';
    return `A ${currentLeg.toName}: ${waitText}. ${modeHint} prima delle ${nextDep}.${delayWarn}`;
  }

  if (remainingOnLeg <= 5 && isTransitVisualMode(currentLeg.visualMode)) {
    return `Ultima tratta per ${currentLeg.toName}: preparati a scendere tra ${remainingOnLeg} min.`;
  }

  if (currentLeg.visualMode === 'car') {
    return currentLeg.tip;
  }

  if (currentLeg.visualMode === 'walk' || currentLeg.visualMode === 'bike') {
    return `${currentLeg.tip} Arrivo stimato alle ${formatClockFromMs(option.arrivalMs)}.`;
  }

  const alarmTime = formatClockOffset(option.departureMs, Math.max(0, currentLeg.end - 5));
  return `Ultima tratta verso ${currentLeg.toName}. Punta una sveglia alle ${alarmTime}, cinque minuti prima dell’arrivo.`;
}
