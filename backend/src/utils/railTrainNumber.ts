// Pre-compiled module-level RegExps for O(1) zero-hallucination rail train-number extraction.

const ISO_DATE_RE = /(?:19|20)\d{2}-\d{2}-\d{2}/g;
const COMPACT_DATE_RE = /(?<![0-9])(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?![0-9])/g;
const CLOCK_TIME_RE = /\b\d{2}:\d{2}(?::\d{2})?\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const TRIP_SHORT_NAME_RE = /^[1-9]\d{1,5}$/;

// High-speed / long-distance explicit category + number (allows 2–5 digits, e.g. "EC 34", "FR 9514", "Italo 9958")
const HS_CATEGORY_NUM_RE =
  /^(?:FR|FA|FB|AV|ICN?|EC|EN|TGV|INOUI|OUIGO|LYRIA|ITALO|NTV|ICE|EUR)\s+([1-9]\d{1,4})(?![A-Za-z0-9])/i;

// Regional / suburban explicit category + number (requires 3–5 digits so "RE 11", "RE 54", "R 27", "S5" never match)
const REG_CATEGORY_NUM_RE =
  /^(?:REG|RV|R|SFM\d*|TER|RE|RB|IR|TRENO|TRAIN)\s+([1-9]\d{2,4})(?![A-Za-z0-9])/i;

// Pure numeric callsign/line (3–5 digits)
const PURE_TRAIN_NUM_RE = /^[1-9]\d{2,4}$/;

// Known structured GTFS rail trip_id encodings
const VT_TRIP_ID_RE = /^vt:([1-9]\d{1,5})$/i;
const SNCF_TRIP_ID_RE = /^OCESN([1-9]\d{2,5})(?=[A-Z])/i;
const ITALO_TRIP_ID_RE = /^NTV-([1-9]\d{2,5})(?:-|$)/i;
// Trenitalia GTFS trip IDs: e.g. "10083_0_1-10240-2D24-0083", "_v_62-3231-2AB8-0083", "abc-9514-0083"
// Requires 3–5 digits bounded by hyphens and followed by a hex hash (>=3 chars) or 0-prefixed agency code.
const TRENITALIA_TRIP_ID_RE = /-([1-9]\d{2,4})-(?=[0-9A-F]{3,}|0\d{3})/;

// Conservative standalone numeric token for backwards-compatible callers (never inside alphanumeric/hex/underscore/hyphen IDs)
const STANDALONE_TRAIN_NUM_RE = /(?<![A-Za-z0-9_-])([1-9]\d{2,4})(?![A-Za-z0-9_-])/;
const DATE_YEAR_CONTEXT_RE = /[-/]\d{1,2}[-/]/;

export interface RailTrainNumberInput {
  tripShortName?: string;
  callsign?: string;
  line?: string;
  tripId?: string;
}

/**
 * Strips calendar dates, clock times, and UUIDs so validity ranges
 * (e.g. Trenord's "124575-2026-12-13-2027-12-11") can never be parsed as train numbers.
 */
export function sanitizeRailToken(raw: string): string {
  return raw
    .replace(UUID_RE, ' ')
    .replace(ISO_DATE_RE, ' ')
    .replace(COMPACT_DATE_RE, ' ')
    .replace(CLOCK_TIME_RE, ' ');
}

function matchExplicitLabel(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const hs = HS_CATEGORY_NUM_RE.exec(trimmed);
  if (hs) return hs[1];
  const reg = REG_CATEGORY_NUM_RE.exec(trimmed);
  if (reg) return reg[1];
  if (PURE_TRAIN_NUM_RE.test(trimmed)) return trimmed;
  return undefined;
}

function matchStructuredTripId(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const vt = VT_TRIP_ID_RE.exec(trimmed);
  if (vt) return vt[1];
  const sncf = SNCF_TRIP_ID_RE.exec(trimmed);
  if (sncf) return sncf[1];
  const italo = ITALO_TRIP_ID_RE.exec(trimmed);
  if (italo) return italo[1];
  const sanitized = sanitizeRailToken(trimmed);
  const ti = TRENITALIA_TRIP_ID_RE.exec(sanitized);
  if (ti) return ti[1];
  return undefined;
}

/**
 * Zero-hallucination structured extractor for rail train numbers.
 * Only reads official GTFS trip_short_name, explicit category+number labels,
 * and known operator trip_id encodings. Never scrapes vehicleId, routeId,
 * station codes, hex hashes, calendar dates, or 6+ digit internal IDs.
 */
export function extractRailTrainNumberStructured(
  input: RailTrainNumberInput,
): string | undefined {
  if (input.tripShortName) {
    const ts = input.tripShortName.trim();
    if (TRIP_SHORT_NAME_RE.test(ts)) return ts;
  }

  if (input.callsign) {
    const hit = matchExplicitLabel(input.callsign);
    if (hit) return hit;
  }

  if (input.line) {
    const hit = matchExplicitLabel(input.line);
    if (hit) return hit;
  }

  if (input.tripId) {
    const hit = matchStructuredTripId(input.tripId);
    if (hit) return hit;
  }

  return undefined;
}

/**
 * Backwards-compatible extractor over a list of candidate strings.
 * Uses only structured label/tripId patterns plus a strict standalone 3–5 digit check.
 */
export function extractRailTrainNumber(
  ...candidates: Array<string | undefined>
): string | undefined {
  for (const raw of candidates) {
    if (!raw) continue;
    const fromLabel = matchExplicitLabel(raw);
    if (fromLabel) return fromLabel;
    const fromTrip = matchStructuredTripId(raw);
    if (fromTrip) return fromTrip;
    const sanitized = sanitizeRailToken(raw);
    const hasDateSep = DATE_YEAR_CONTEXT_RE.test(raw);
    const standalone = STANDALONE_TRAIN_NUM_RE.exec(sanitized);
    if (standalone) {
      const candidate = standalone[1];
      // Reject bare 4-digit calendar years when original string carried date separators
      if (hasDateSep && /^(?:19|20)\d{2}$/.test(candidate)) continue;
      return candidate;
    }
  }
  return undefined;
}
