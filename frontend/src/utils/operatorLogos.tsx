import type { VehicleType } from '../types';

export type OperatorLogoKey =
  | 'italo'
  | 'frecciarossa'
  | 'intercity'
  | 'trenord'
  | 'regionale'
  | 'trenitalia'
  | 'flixbus'
  | 'sbb'
  | 'db'
  | 'obb'
  | 'sncf'
  | 'tgv'
  | 'ouigo'
  | 'lyria'
  | 'rer'
  | 'eurostar'
  | 'renfe'
  | 'sncb'
  | 'vr'
  | 'gtt'
  | 'atm'
  | 'atac'
  | 'metro_it';

export interface OperatorLogoInfo {
  key: OperatorLogoKey;
  label: string;
  shortCode: string;
  ringColor: string;
  mainColor: string;
  crownColor: string;
  iconUrl: string;
  isRailOrCoach: boolean;
}

export const OPERATOR_LOGOS: Record<OperatorLogoKey, OperatorLogoInfo> = {
  italo: {
    key: 'italo',
    label: 'Italo',
    shortCode: 'IT',
    ringColor: '#7F1D1D',
    mainColor: '#7F1D1D',
    crownColor: '#991B1B',
    iconUrl: '/icons/operators/italo.png',
    isRailOrCoach: true,
  },
  frecciarossa: {
    key: 'frecciarossa',
    label: 'Frecciarossa',
    shortCode: 'FR',
    ringColor: '#E30613',
    mainColor: '#E30613',
    crownColor: '#B91C1C',
    iconUrl: '/icons/operators/frecciarossa.png',
    isRailOrCoach: true,
  },
  intercity: {
    key: 'intercity',
    label: 'Intercity',
    shortCode: 'IC',
    ringColor: '#18181B',
    mainColor: '#18181B',
    crownColor: '#3F3F46',
    iconUrl: '/icons/operators/intercity.png',
    isRailOrCoach: true,
  },
  trenord: {
    key: 'trenord',
    label: 'Trenord',
    shortCode: 'TN',
    ringColor: '#15803D',
    mainColor: '#15803D',
    crownColor: '#166534',
    iconUrl: '/icons/operators/trenord.png',
    isRailOrCoach: true,
  },
  regionale: {
    key: 'regionale',
    label: 'Regionale',
    shortCode: 'REG',
    ringColor: '#006B6B',
    mainColor: '#FFFFFF',
    crownColor: '#E30613',
    iconUrl: '/icons/operators/regionale.png',
    isRailOrCoach: true,
  },
  trenitalia: {
    key: 'trenitalia',
    label: 'Trenitalia',
    shortCode: 'TI',
    ringColor: '#006B6B',
    mainColor: '#FFFFFF',
    crownColor: '#E30613',
    iconUrl: '/icons/operators/trenitalia.png',
    isRailOrCoach: true,
  },
  flixbus: {
    key: 'flixbus',
    label: 'FlixBus',
    shortCode: 'FB',
    ringColor: '#73D700',
    mainColor: '#73D700',
    crownColor: '#84CC16',
    iconUrl: '/icons/operators/flixbus.png',
    isRailOrCoach: true,
  },
  sbb: {
    key: 'sbb',
    label: 'SBB CFF FFS',
    shortCode: 'SBB',
    ringColor: '#DC2626',
    mainColor: '#DC2626',
    crownColor: '#EF4444',
    iconUrl: '/icons/operators/sbb.png',
    isRailOrCoach: true,
  },
  db: {
    key: 'db',
    label: 'Deutsche Bahn',
    shortCode: 'DB',
    ringColor: '#DC2626',
    mainColor: '#DC2626',
    crownColor: '#EF4444',
    iconUrl: '/icons/operators/db.png',
    isRailOrCoach: true,
  },
  obb: {
    key: 'obb',
    label: 'ÖBB',
    shortCode: 'ÖBB',
    ringColor: '#B91C1C',
    mainColor: '#B91C1C',
    crownColor: '#DC2626',
    iconUrl: '/icons/operators/obb.png',
    isRailOrCoach: true,
  },
  tgv: {
    key: 'tgv',
    label: 'TGV INOUI',
    shortCode: 'TGV',
    ringColor: '#8B0042',
    mainColor: '#8B0042',
    crownColor: '#A61C58',
    iconUrl: '/icons/operators/tgv.png',
    isRailOrCoach: true,
  },
  ouigo: {
    key: 'ouigo',
    label: 'OUIGO',
    shortCode: 'OUIGO',
    ringColor: '#E5006D',
    mainColor: '#00A1DE',
    crownColor: '#E5006D',
    iconUrl: '/icons/operators/ouigo.png',
    isRailOrCoach: true,
  },
  lyria: {
    key: 'lyria',
    label: 'TGV Lyria',
    shortCode: 'LYRIA',
    ringColor: '#E30613',
    mainColor: '#E30613',
    crownColor: '#B91C1C',
    iconUrl: '/icons/operators/lyria.png',
    isRailOrCoach: true,
  },
  eurostar: {
    key: 'eurostar',
    label: 'Eurostar',
    shortCode: 'ES',
    ringColor: '#00286A',
    mainColor: '#00286A',
    crownColor: '#1D4ED8',
    iconUrl: '/icons/operators/eurostar.png',
    isRailOrCoach: true,
  },
  sncf: {
    key: 'sncf',
    label: 'SNCF',
    shortCode: 'SNCF',
    ringColor: '#82005E',
    mainColor: '#C9003C',
    crownColor: '#82005E',
    iconUrl: '/icons/operators/sncf.png',
    isRailOrCoach: true,
  },
  rer: {
    key: 'rer',
    label: 'RER / Transilien',
    shortCode: 'RER',
    ringColor: '#1B3C73',
    mainColor: '#1B3C73',
    crownColor: '#2563EB',
    iconUrl: '/icons/operators/rer.png',
    isRailOrCoach: true,
  },
  renfe: {
    key: 'renfe',
    label: 'Renfe',
    shortCode: 'RENFE',
    ringColor: '#7E1B6E',
    mainColor: '#7E1B6E',
    crownColor: '#9D174D',
    iconUrl: '/icons/operators/renfe.png',
    isRailOrCoach: true,
  },
  sncb: {
    key: 'sncb',
    label: 'SNCB / NMBS',
    shortCode: 'NMBS',
    ringColor: '#005CA9',
    mainColor: '#005CA9',
    crownColor: '#0284C7',
    iconUrl: '/icons/operators/sncb.png',
    isRailOrCoach: true,
  },
  vr: {
    key: 'vr',
    label: 'VR Group',
    shortCode: 'VR',
    ringColor: '#46A518',
    mainColor: '#46A518',
    crownColor: '#16A34A',
    iconUrl: '/icons/operators/vr.png',
    isRailOrCoach: true,
  },
  gtt: {
    key: 'gtt',
    label: 'GTT Torino',
    shortCode: 'GTT',
    ringColor: '#15803D',
    mainColor: '#15803D',
    crownColor: '#22C55E',
    iconUrl: '/icons/operators/gtt.png',
    isRailOrCoach: false,
  },
  atm: {
    key: 'atm',
    label: 'ATM Milano',
    shortCode: 'ATM',
    ringColor: '#EA580C',
    mainColor: '#EA580C',
    crownColor: '#F97316',
    iconUrl: '/icons/operators/atm.png',
    isRailOrCoach: false,
  },
  atac: {
    key: 'atac',
    label: 'ATAC Roma',
    shortCode: 'ATAC',
    ringColor: '#B91C1C',
    mainColor: '#B91C1C',
    crownColor: '#DC2626',
    iconUrl: '/icons/operators/atac.png',
    isRailOrCoach: false,
  },
  metro_it: {
    key: 'metro_it',
    label: 'Metropolitana',
    shortCode: 'M',
    ringColor: '#E31E24',
    mainColor: '#E31E24',
    crownColor: '#B91C1C',
    iconUrl: '/icons/operators/metro_it.png',
    isRailOrCoach: false,
  },
};

export interface ResolveOperatorQuery {
  vehicleType?: VehicleType;
  operator?: string;
  callsign?: string;
  line?: string;
  routeId?: string;
  source?: string;
  feedId?: string;
}

function matchOperatorInText(
  text: string,
  lineCandidates: string[],
  vehicleType?: string,
): OperatorLogoInfo | null {
  if (!text && lineCandidates.length === 0) return null;
  const isRailLike =
    vehicleType === 'train' ||
    (vehicleType !== 'bus' && vehicleType !== 'tram' && vehicleType !== 'metro');

  if (/\bitalo\b|ntv|italia-italo/i.test(text)) {
    return OPERATOR_LOGOS.italo;
  }
  if (/ouigo/i.test(text)) {
    return OPERATOR_LOGOS.ouigo;
  }
  if (/lyria/i.test(text)) {
    return OPERATOR_LOGOS.lyria;
  }
  if (/\btgv\b|inoui|inoüi/i.test(text)) {
    return OPERATOR_LOGOS.tgv;
  }
  if (/eurostar|thalys|eu-eurostar/i.test(text)) {
    return OPERATOR_LOGOS.eurostar;
  }
  if (
    /frecciarossa|frecciargento|frecciabianca|fr-trenitalia|\b(fr|fa|fb)\s+\d/i.test(text) ||
    (isRailLike && lineCandidates.some((c) => /^(FR|FA|FB)(?:\s+\d|$)/i.test(c)))
  ) {
    return OPERATOR_LOGOS.frecciarossa;
  }
  if (/transilien|fr-transilien|\brer\b/i.test(text)) {
    return OPERATOR_LOGOS.rer;
  }
  if (/\brenfe\b|es-renfe|cercan[ií]as|\b(ave|avlo|avant|alvia)\b/i.test(text)) {
    return OPERATOR_LOGOS.renfe;
  }
  if (/\b(sncb|nmbs)\b|be-sncb/i.test(text)) {
    return OPERATOR_LOGOS.sncb;
  }
  if (/\bvr\b|vr\s*group|fi-vr/i.test(text)) {
    return OPERATOR_LOGOS.vr;
  }
  if (/\bsncf\b|fr-sncf|\bter\b|intercit[eé]s/i.test(text)) {
    return OPERATOR_LOGOS.sncf;
  }
  if (/trenord|malpensa\s*express|\b(mxp|mpx)\b/i.test(text)) {
    return OPERATOR_LOGOS.trenord;
  }
  if (/flixbus|europa-flixbus/i.test(text)) {
    return OPERATOR_LOGOS.flixbus;
  }
  if (/\b(sbb|cff|ffs)\b/i.test(text)) {
    return OPERATOR_LOGOS.sbb;
  }
  if (/deutsche\s*bahn|\bdb\b|\b(ice|ece)\b|de-db-fv/i.test(text)) {
    return OPERATOR_LOGOS.db;
  }
  if (/\b(obb|oebb|öbb|railjet|rjx?)\b/i.test(text)) {
    return OPERATOR_LOGOS.obb;
  }
  if (/intercity|eurocity|euronight|\b(ic|icn|ec|en)\s*\d|\b(ic|icn|ec|en)\b/i.test(text)) {
    return OPERATOR_LOGOS.intercity;
  }
  if (
    vehicleType === 'train' &&
    (/regionale/i.test(text) ||
      lineCandidates.some((c) => /^(REG|RV|SFM\d*[A-Z]?|MET|RE|R)(?:\s+\d|$)/i.test(c)) ||
      /\b(REG|RV|SFM\d*[A-Z]?)\b/i.test(lineCandidates.join(' ')))
  ) {
    return OPERATOR_LOGOS.regionale;
  }
  if (/trenitalia|italia-trenitalia|ferrovie|\brfi\b/i.test(text)) {
    return OPERATOR_LOGOS.trenitalia;
  }
  if (/\bgtt\b|torino-gtt|torino-metro/i.test(text)) {
    return OPERATOR_LOGOS.gtt;
  }
  if (/\batm\b|milano-atm/i.test(text)) {
    return OPERATOR_LOGOS.atm;
  }
  if (/\batac\b|roma-atac|roma-metro/i.test(text)) {
    return OPERATOR_LOGOS.atac;
  }
  if (vehicleType === 'metro') {
    return OPERATOR_LOGOS.metro_it;
  }

  return null;
}

export function resolveOperatorLogo(q: ResolveOperatorQuery): OperatorLogoInfo | null {
  // Resolve vehicle/service identity first so a shared station feedId (e.g. Torino Porta Nuova
  // tagged under fr-sncf for TGV stops) never overrides Trenitalia/Italo/Regional trains.
  const identityText = [q.operator, q.callsign, q.line, q.routeId, q.source]
    .filter(Boolean)
    .join(' ')
    .trim();
  const lineCandidates = [q.line, q.routeId, q.callsign]
    .map((v) => v?.trim() || '')
    .filter(Boolean);
  const fallbackFeedText = (q.feedId || '').trim();

  if (!identityText && !fallbackFeedText && q.vehicleType !== 'train') return null;

  const directMatch = matchOperatorInText(identityText, lineCandidates, q.vehicleType);
  if (directMatch) return directMatch;

  if (fallbackFeedText) {
    const feedMatch = matchOperatorInText(fallbackFeedText, [], q.vehicleType);
    if (feedMatch) return feedMatch;
  }

  if (q.vehicleType === 'train') {
    return OPERATOR_LOGOS.trenitalia;
  }

  return null;
}

/**
 * Distinguishes Italian rail service categories (SFM Piemonte, Regionale Veloce,
 * Regionale, Intercity, Frecciarossa, Italo, EuroCity, etc.) from callsign/route metadata.
 */
export function resolveRailServiceLabel(q: ResolveOperatorQuery): string | null {
  if (q.vehicleType && q.vehicleType !== 'train') return null;
  const text = [q.callsign, q.line, q.routeId].filter(Boolean).join(' ').trim();
  if (!text) return null;

  const sfmMatch = /\bSFM\s*([1-9A-Z])?\b/i.exec(text);
  if (sfmMatch) {
    return sfmMatch[1] ? `SFM ${sfmMatch[1].toUpperCase()}` : 'SFM Piemonte';
  }
  if (/\bouigo\b/i.test(text)) return 'OUIGO';
  if (/\blyria\b/i.test(text)) return 'TGV Lyria';
  if (/\btgv\b|inoui|inoüi/i.test(text)) return 'TGV INOUI';
  if (/eurostar|thalys/i.test(text) || q.source === 'eu-eurostar') return 'Eurostar';
  if (/\bICE\b/i.test(text)) return 'ICE';
  if (/\bECE\b/i.test(text)) return 'EuroCity-Express';
  if (/\bRJX?\b|railjet/i.test(text)) return 'Railjet';
  if (/\bAVE\b/i.test(text)) return 'AVE';
  if (q.source === 'es-renfe' || q.feedId === 'es-renfe') return 'Cercanías';
  if (q.source === 'fr-transilien' || q.feedId === 'fr-transilien' || /\bRER\b/i.test(text)) {
    return 'RER / Transilien';
  }
  if (/\bTER\b/i.test(text)) return 'TER SNCF';
  if (/\bRV\b|regionale\s*veloce/i.test(text)) return 'Regionale Veloce';
  if (/\b(REG|R)\b|\bregionale\b/i.test(text)) return 'Regionale';
  if (/\bFR\b|frecciarossa/i.test(text)) return 'Frecciarossa';
  if (/\bFA\b|frecciargento/i.test(text)) return 'Frecciargento';
  if (/\bFB\b|frecciabianca/i.test(text)) return 'Frecciabianca';
  if (/\bICN\b|intercity\s*notte/i.test(text)) return 'Intercity Notte';
  if (/\bIC\b|intercity/i.test(text)) return 'Intercity';
  if (/\bEC\b|eurocity/i.test(text)) return 'EuroCity';
  if (/\bEN\b|euronight/i.test(text)) return 'EuroNight';
  if (/\b(MXP|MPX)\b|malpensa/i.test(text)) return 'Malpensa Express';
  if (/\bitalo\b/i.test(text)) return 'Italo AV';
  return null;
}

export function OperatorBadge({
  info,
  size = 'sm',
  className = '',
}: {
  info: OperatorLogoInfo;
  size?: 'xs' | 'sm' | 'md' | 'circle';
  className?: string;
}) {
  const boxCls =
    size === 'circle'
      ? 'h-10 w-auto rounded-md'
      : size === 'xs'
        ? 'h-4 w-4 rounded-sm'
        : size === 'md'
          ? 'h-6 w-7 rounded-md'
          : 'h-5 w-6 rounded-md';

  const imgCls = size === 'circle' ? 'h-full w-full object-cover' : 'h-full w-full object-contain';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-[#E5E7EB] bg-white ${boxCls} ${className}`}
      title={info.label}
    >
      <img
        src={info.iconUrl}
        alt={info.label}
        className={imgCls}
        loading="lazy"
      />
    </span>
  );
}

const METRO_LINE_COLORS: Record<string, string> = {
  M1: '#E11D48',
  '1': '#E11D48',
  M2: '#15803D',
  '2': '#15803D',
  M3: '#CA8A04',
  '3': '#CA8A04',
  M4: '#1D4ED8',
  '4': '#1D4ED8',
  M5: '#7E22CE',
  '5': '#7E22CE',
  MEA: '#EA580C',
  MEB: '#1D4ED8',
  MEC: '#15803D',
};

const SHARING_BRAND_PILLS: Array<{ match: RegExp; name: string; short: string; bg: string; fg: string }> = [
  { match: /\blime\b/i, name: 'Lime', short: 'LIME', bg: '#65A30D', fg: '#FFFFFF' },
  { match: /\bdott\b/i, name: 'Dott', short: 'DOTT', bg: '#0EA5E9', fg: '#FFFFFF' },
  { match: /\bbird\b/i, name: 'Bird', short: 'BIRD', bg: '#0F172A', fg: '#FFFFFF' },
  { match: /\bcooltra\b/i, name: 'Cooltra', short: 'COOL', bg: '#059669', fg: '#FFFFFF' },
  { match: /\bbikemi\b/i, name: 'BikeMi', short: 'BMi', bg: '#E11D48', fg: '#FFFFFF' },
  { match: /\bvoi\b/i, name: 'Voi', short: 'VOI', bg: '#EA580C', fg: '#FFFFFF' },
  { match: /\btier\b/i, name: 'TIER', short: 'TIER', bg: '#0F766E', fg: '#FFFFFF' },
  { match: /\bhelbiz\b/i, name: 'Helbiz', short: 'HLB', bg: '#111827', fg: '#FFFFFF' },
  { match: /\bridemovi\b/i, name: 'RideMovi', short: 'RMV', bg: '#EA580C', fg: '#FFFFFF' },
];

export interface TripLegVisual {
  logo: OperatorLogoInfo | null;
  lineCode: string;
  lineBg: string;
  lineFg: string;
  sharingBrand?: { name: string; short: string; bg: string; fg: string };
}

export function resolveTripLegVisual(leg: {
  mode: string;
  vehicleType?: VehicleType;
  operator?: string;
  line?: string;
  source?: string;
}): TripLegVisual {
  const rawLine = (leg.line || '').trim();
  const normalizedLine = rawLine.replace(/^(FlixBus|Italo|Frecciarossa|Intercity)\s+/i, '').trim() || rawLine;

  if (leg.mode === 'micromobility') {
    const hay = `${leg.operator || ''} ${leg.line || ''}`;
    const brand = SHARING_BRAND_PILLS.find((b) => b.match.test(hay));
    return {
      logo: null,
      lineCode: brand?.name || leg.operator || 'Sharing',
      lineBg: brand?.bg || '#15803D',
      lineFg: brand?.fg || '#FFFFFF',
      sharingBrand: brand,
    };
  }

  const logo =
    leg.mode === 'transit'
      ? resolveOperatorLogo({
          vehicleType: leg.vehicleType,
          operator: leg.operator,
          callsign: leg.line,
          line: leg.line,
          source: leg.source,
          feedId: leg.source,
        })
      : null;

  if (leg.vehicleType === 'metro') {
    const code = /^[1-5]$/.test(rawLine) ? `M${rawLine}` : rawLine.toUpperCase() || 'M';
    const metroBg = METRO_LINE_COLORS[rawLine.toUpperCase()] || METRO_LINE_COLORS[code] || '#DB2777';
    return {
      logo,
      lineCode: code,
      lineBg: metroBg,
      lineFg: '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'tram') {
    return {
      logo,
      lineCode: normalizedLine || 'Tram',
      lineBg: '#15803D',
      lineFg: '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'bus') {
    const isFlix = logo?.key === 'flixbus';
    return {
      logo,
      lineCode: isFlix ? (normalizedLine && !/flixbus/i.test(normalizedLine) ? normalizedLine : 'FlixBus') : normalizedLine || 'Bus',
      lineBg: isFlix ? '#65A30D' : '#EA580C',
      lineFg: '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'train') {
    const railBg =
      logo?.key === 'italo'
        ? '#7F1D1D'
        : logo?.key === 'frecciarossa'
          ? '#D90429'
          : logo?.key === 'trenord'
            ? '#15803D'
            : logo?.key === 'regionale'
              ? '#0F766E'
              : '#14171C';
    return {
      logo,
      lineCode: rawLine || logo?.shortCode || 'Treno',
      lineBg: railBg,
      lineFg: '#FFFFFF',
    };
  }

  if (leg.vehicleType === 'ship') {
    return {
      logo,
      lineCode: rawLine || 'Nave',
      lineBg: '#B45309',
      lineFg: '#FFFFFF',
    };
  }

  return {
    logo,
    lineCode: rawLine,
    lineBg: '#1D4ED8',
    lineFg: '#FFFFFF',
  };
}
