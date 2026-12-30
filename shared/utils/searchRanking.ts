export interface UnifiedRankCandidate {
  kind: 'stop' | 'place' | 'airport';
  name: string;
  subtitle?: string;
  placeKind?: 'city' | 'address' | 'poi' | 'station' | 'coordinate' | 'point' | 'airport' | 'parking';
  vehicleType?: string;
  originalIndex: number;
}

const STOP_POLE_PREFIX_RE = /^(?:fermata|stop|palina)\s+\d+\s*[-–:]?\s*/i;
const PAREN_EXONYM_RE = /\s*\([^)]*\)\s*/g;
const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const NON_ALNUM_RE = /[^a-z0-9]+/g;

export function normalizeSearchText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(COMBINING_MARKS_RE, '')
    .toLowerCase()
    .replace(NON_ALNUM_RE, ' ')
    .trim();
}

export function stripStopPolePrefix(raw: string): string {
  return raw.replace(STOP_POLE_PREFIX_RE, '').trim();
}

function uniqueTokens(raw: string): string[] {
  const parts = normalizeSearchText(raw).split(' ').filter(Boolean);
  if (parts.length <= 1) return parts;
  return Array.from(new Set(parts));
}

function approximateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = (lat2 - lat1) * 111_320;
  const meanLatRad = ((lat1 + lat2) * 0.5 * Math.PI) / 180;
  const dLon = (lon2 - lon1) * 111_320 * Math.cos(meanLatRad);
  return Math.hypot(dLat, dLon);
}

/**
 * Pure, zero-hardcode relevance scorer shared across backend, web, and mobile.
 * Ranks stops, shops, POIs, streets, and airports together by multi-token coverage
 * and name precision so exact targets always surface at the top without scrolling.
 */
export function scoreUnifiedSearchCandidate(
  query: string,
  cand: UnifiedRankCandidate,
): number {
  const normQ = normalizeSearchText(query);
  const qTokens = uniqueTokens(query);
  if (qTokens.length === 0) return -cand.originalIndex;

  const baseName = cand.kind === 'stop' ? stripStopPolePrefix(cand.name) : cand.name;
  const cleanName = normalizeSearchText(baseName);
  const subNorm = cand.subtitle ? normalizeSearchText(cand.subtitle) : '';

  const nameWords = cleanName ? cleanName.split(' ') : [];
  const subWords = subNorm ? subNorm.split(' ') : [];

  let score = 0;
  let nameHits = 0;
  let totalHits = 0;
  let matchedNameWords = 0;

  for (const t of qTokens) {
    if (nameWords.some((w) => w === t)) {
      score += 40;
      nameHits++;
      totalHits++;
      matchedNameWords++;
    } else if (nameWords.some((w) => w.startsWith(t))) {
      score += 30;
      nameHits++;
      totalHits++;
      matchedNameWords++;
    } else if (t.length >= 2 && cleanName.includes(t)) {
      score += 16;
      nameHits++;
      totalHits++;
    } else if (subWords.some((w) => w === t)) {
      score += 22;
      totalHits++;
    } else if (subWords.some((w) => w.startsWith(t))) {
      score += 14;
      totalHits++;
    } else if (t.length >= 2 && subNorm.includes(t)) {
      score += 8;
      totalHits++;
    }
  }

  const allMatch = totalHits === qTokens.length;
  if (allMatch) {
    score += 140;
  } else {
    const misses = qTokens.length - totalHits;
    score += Math.round((totalHits / qTokens.length) * 45) - 50 * misses;
  }

  // Phrase & name-purity precision bonus
  if (cleanName === normQ) {
    score += 60;
  } else if (cleanName.startsWith(normQ)) {
    score += 28;
  } else if (normQ.length >= 3 && cleanName.includes(normQ)) {
    score += 18;
  }

  if (nameWords.length > 0 && matchedNameWords > 0) {
    score += Math.round(
      (Math.min(nameWords.length, matchedNameWords) / nameWords.length) * 38,
    );
  }

  // Subtle transit-hub / address tie-breaker only when ALL tokens matched
  if (allMatch && nameHits >= 1) {
    if (cand.kind === 'stop') {
      if (cand.vehicleType === 'train' || cand.vehicleType === 'metro') {
        score += 14;
      } else {
        score += 6;
      }
    } else if (cand.kind === 'place' && cand.placeKind === 'address' && nameHits >= 2) {
      score += 10;
    }
  }

  // Preserve server proximity / relevance ordering on ties
  score -= cand.originalIndex * 1.5;

  return score;
}

/**
 * Returns true when a station place entry duplicates an included GTFS stop pin
 * within ~450m with the same canonical base name (stripping parenthetical exonyms & pole prefixes).
 */
export function isDuplicateStationPlace(
  place: { kind?: string; name: string; lat: number; lon: number },
  stops: Array<{ stopName: string; lat: number; lon: number }>,
): boolean {
  if (place.kind !== 'station') return false;
  const placeBase = normalizeSearchText(
    stripStopPolePrefix(place.name.replace(PAREN_EXONYM_RE, ' ')),
  );
  if (!placeBase) return false;

  for (const st of stops) {
    if (Math.abs(place.lat - st.lat) > 0.005 || Math.abs(place.lon - st.lon) > 0.007) {
      continue;
    }
    const stopBase = normalizeSearchText(
      stripStopPolePrefix(st.stopName.replace(PAREN_EXONYM_RE, ' ')),
    );
    if (!stopBase || stopBase !== placeBase) continue;
    if (approximateDistanceMeters(place.lat, place.lon, st.lat, st.lon) <= 450) {
      return true;
    }
  }
  return false;
}
