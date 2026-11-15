export interface DelayBadgeInfo {
  label: string;
  tone: 'ontime' | 'late' | 'early' | 'cancelled' | 'scheduled' | 'unknown';
}

export function formatDelayBadge(
  delaySec?: number,
  isCancelled?: boolean,
): DelayBadgeInfo | null {
  if (isCancelled) {
    return { label: 'Annullato', tone: 'cancelled' };
  }
  if (typeof delaySec !== 'number' || !Number.isFinite(delaySec)) return null;
  if (Math.abs(delaySec) < 60) {
    return { label: 'In orario', tone: 'ontime' };
  }
  const mins = Math.round(delaySec / 60);
  if (mins > 0) {
    return { label: `+${mins} min ritardo`, tone: 'late' };
  }
  return { label: `${mins} min anticipo`, tone: 'early' };
}

export function formatDelayStatus(
  delaySec?: number,
  isCancelled?: boolean,
  options?: { isScheduled?: boolean },
): DelayBadgeInfo {
  const badge = formatDelayBadge(delaySec, isCancelled);
  if (badge) return badge;
  if (options?.isScheduled) {
    return {
      label: 'Orario programmato',
      tone: 'scheduled',
    };
  }
  return {
    label: 'In orario',
    tone: 'unknown',
  };
}

export function formatClockTime(epochMs?: number): string | null {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return null;
  return new Date(epochMs).toLocaleTimeString('it-IT', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatEtaLabel(arrivalTimeMs?: number, nowMs = Date.now()): string | null {
  if (typeof arrivalTimeMs !== 'number' || !Number.isFinite(arrivalTimeMs)) return null;
  const diffSec = Math.round((arrivalTimeMs - nowMs) / 1000);
  if (diffSec <= 45 && diffSec >= -60) {
    return 'In arrivo';
  }
  if (diffSec < -60) {
    return null;
  }
  const mins = Math.round(diffSec / 60);
  if (mins < 60) {
    return `tra ${mins} min`;
  }
  const date = new Date(arrivalTimeMs);
  return date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

export function formatCompactMinutes(arrivalTimeMs?: number, nowMs = Date.now()): string | null {
  if (typeof arrivalTimeMs !== 'number' || !Number.isFinite(arrivalTimeMs)) return null;
  const diffSec = Math.round((arrivalTimeMs - nowMs) / 1000);
  if (diffSec <= 45 && diffSec >= -60) {
    return 'Ora';
  }
  if (diffSec < -60) {
    return null;
  }
  const mins = Math.round(diffSec / 60);
  if (mins < 60) {
    return `${mins} min`;
  }
  const date = new Date(arrivalTimeMs);
  return date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Splits a full route polyline [[lat, lon], ...] at the vertex closest to (vehicleLat, vehicleLon)
 * into { passed, remaining } so the map highlights the upcoming path to the destination.
 */
export function splitRouteAtVehicle(
  shape: Array<[number, number]>,
  vehicleLat: number,
  vehicleLon: number,
): {
  passed: Array<[number, number]>;
  remaining: Array<[number, number]>;
} {
  if (shape.length < 2) {
    return { passed: [], remaining: shape };
  }

  let closestIdx = 0;
  let minSqDist = Number.POSITIVE_INFINITY;
  const cosLat = Math.cos((vehicleLat * Math.PI) / 180);

  for (let i = 0; i < shape.length; i++) {
    const dLat = shape[i][0] - vehicleLat;
    const dLon = (shape[i][1] - vehicleLon) * cosLat;
    const sq = dLat * dLat + dLon * dLon;
    if (sq < minSqDist) {
      minSqDist = sq;
      closestIdx = i;
    }
  }

  // If the vehicle is far from the static shape (> ~2.5 km), draw the full shape intact
  if (minSqDist > 0.0006) {
    return { passed: [], remaining: shape };
  }

  const passed = closestIdx > 0 ? [...shape.slice(0, closestIdx), [vehicleLat, vehicleLon] as [number, number]] : [];
  const remaining: Array<[number, number]> = [
    [vehicleLat, vehicleLon],
    ...shape.slice(Math.min(shape.length - 1, closestIdx + 1)),
  ];

  return {
    passed: passed.length >= 2 ? passed : [],
    remaining: remaining.length >= 2 ? remaining : shape,
  };
}
