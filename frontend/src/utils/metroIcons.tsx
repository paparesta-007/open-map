import type { VehicleType } from '../types';

export interface MetroLineVisual {
  country: string;
  city: string;
  lineKey: string;
  code: string;
  iconUrl: string;
  hex: string;
  fgHex: string;
}

export interface MetroResolveQuery {
  line?: string | null;
  vehicleType?: VehicleType;
  operator?: string;
  source?: string;
  feedId?: string;
  city?: string;
  lat?: number;
  lon?: number;
}

interface MetroCityDef {
  country: string;
  city: string;
  lines: Record<string, { fileKey: string; code: string; hex: string; fgHex: string }>;
}

const METRO_CATALOG: Record<string, MetroCityDef> = {
  milano: {
    country: 'it',
    city: 'milano',
    lines: {
      m1: { fileKey: 'm1', code: 'M1', hex: '#E11D48', fgHex: '#FFFFFF' },
      m2: { fileKey: 'm2', code: 'M2', hex: '#00843D', fgHex: '#FFFFFF' },
      m3: { fileKey: 'm3', code: 'M3', hex: '#F5B301', fgHex: '#111827' },
      m4: { fileKey: 'm4', code: 'M4', hex: '#003DA5', fgHex: '#FFFFFF' },
      m5: { fileKey: 'm5', code: 'M5', hex: '#8E63A8', fgHex: '#FFFFFF' },
    },
  },
  roma: {
    country: 'it',
    city: 'roma',
    lines: {
      a: { fileKey: 'a', code: 'MA', hex: '#F26522', fgHex: '#FFFFFF' },
      b: { fileKey: 'b', code: 'MB', hex: '#0066B3', fgHex: '#FFFFFF' },
      b1: { fileKey: 'b1', code: 'MB1', hex: '#0066B3', fgHex: '#FFFFFF' },
      c: { fileKey: 'c', code: 'MC', hex: '#009245', fgHex: '#FFFFFF' },
    },
  },
  napoli: {
    country: 'it',
    city: 'napoli',
    lines: {
      l1: { fileKey: 'l1', code: 'L1', hex: '#F5B800', fgHex: '#111827' },
      l2: { fileKey: 'l2', code: 'L2', hex: '#003D7C', fgHex: '#FFFFFF' },
      l6: { fileKey: 'l6', code: 'L6', hex: '#009FE3', fgHex: '#FFFFFF' },
      l11: { fileKey: 'l11', code: 'L11', hex: '#EA580C', fgHex: '#FFFFFF' },
    },
  },
  torino: {
    country: 'it',
    city: 'torino',
    lines: {
      m1: { fileKey: 'm1', code: 'M1', hex: '#D92027', fgHex: '#FFFFFF' },
    },
  },
  genova: {
    country: 'it',
    city: 'genova',
    lines: {
      m: { fileKey: 'm', code: 'M', hex: '#D92027', fgHex: '#FFFFFF' },
    },
  },
  brescia: {
    country: 'it',
    city: 'brescia',
    lines: {
      m: { fileKey: 'm', code: 'M', hex: '#D92027', fgHex: '#FFFFFF' },
    },
  },
  catania: {
    country: 'it',
    city: 'catania',
    lines: {
      m: { fileKey: 'm', code: 'M', hex: '#D92027', fgHex: '#FFFFFF' },
    },
  },
  helsinki: {
    country: 'fi',
    city: 'helsinki',
    lines: {
      m1: { fileKey: 'm1', code: 'M1', hex: '#FA6400', fgHex: '#FFFFFF' },
      m2: { fileKey: 'm2', code: 'M2', hex: '#FA6400', fgHex: '#FFFFFF' },
    },
  },
  london: {
    country: 'gb',
    city: 'london',
    lines: {
      bakerloo: { fileKey: 'bakerloo', code: 'Bakerloo', hex: '#B36305', fgHex: '#FFFFFF' },
      central: { fileKey: 'central', code: 'Central', hex: '#E32017', fgHex: '#FFFFFF' },
      circle: { fileKey: 'circle', code: 'Circle', hex: '#FFD300', fgHex: '#111827' },
      district: { fileKey: 'district', code: 'District', hex: '#00782A', fgHex: '#FFFFFF' },
      'hammersmith-city': { fileKey: 'hammersmith-city', code: 'H&C', hex: '#F3A9BB', fgHex: '#111827' },
      jubilee: { fileKey: 'jubilee', code: 'Jubilee', hex: '#A0A5A9', fgHex: '#111827' },
      metropolitan: { fileKey: 'metropolitan', code: 'Metropolitan', hex: '#9B0056', fgHex: '#FFFFFF' },
      northern: { fileKey: 'northern', code: 'Northern', hex: '#18181B', fgHex: '#FFFFFF' },
      piccadilly: { fileKey: 'piccadilly', code: 'Piccadilly', hex: '#003688', fgHex: '#FFFFFF' },
      victoria: { fileKey: 'victoria', code: 'Victoria', hex: '#0098D4', fgHex: '#FFFFFF' },
      elizabeth: { fileKey: 'elizabeth', code: 'Elizabeth', hex: '#6950A1', fgHex: '#FFFFFF' },
      dlr: { fileKey: 'dlr', code: 'DLR', hex: '#00A4A7', fgHex: '#FFFFFF' },
      'waterloo-city': { fileKey: 'waterloo-city', code: 'W&C', hex: '#95CDBA', fgHex: '#111827' },
    },
  },
  paris: {
    country: 'fr',
    city: 'paris',
    lines: {
      a: { fileKey: 'a', code: 'RER A', hex: '#E3051C', fgHex: '#FFFFFF' },
      b: { fileKey: 'b', code: 'RER B', hex: '#5291CE', fgHex: '#FFFFFF' },
      c: { fileKey: 'c', code: 'RER C', hex: '#FCD946', fgHex: '#111827' },
      d: { fileKey: 'd', code: 'RER D', hex: '#008B5A', fgHex: '#FFFFFF' },
      e: { fileKey: 'e', code: 'RER E', hex: '#D576AD', fgHex: '#FFFFFF' },
    },
  },
  boston: {
    country: 'us',
    city: 'boston',
    lines: {
      red: { fileKey: 'red', code: 'Red', hex: '#DA291C', fgHex: '#FFFFFF' },
      orange: { fileKey: 'orange', code: 'Orange', hex: '#ED8B00', fgHex: '#111827' },
      blue: { fileKey: 'blue', code: 'Blue', hex: '#003DA5', fgHex: '#FFFFFF' },
      green: { fileKey: 'green', code: 'Green', hex: '#00843D', fgHex: '#FFFFFF' },
    },
  },
  nyc: {
    country: 'us',
    city: 'nyc',
    lines: {
      '1': { fileKey: '1', code: '1', hex: '#EE352E', fgHex: '#FFFFFF' },
      '2': { fileKey: '2', code: '2', hex: '#EE352E', fgHex: '#FFFFFF' },
      '3': { fileKey: '3', code: '3', hex: '#EE352E', fgHex: '#FFFFFF' },
      '4': { fileKey: '4', code: '4', hex: '#00933C', fgHex: '#FFFFFF' },
      '5': { fileKey: '5', code: '5', hex: '#00933C', fgHex: '#FFFFFF' },
      '6': { fileKey: '6', code: '6', hex: '#00933C', fgHex: '#FFFFFF' },
      '7': { fileKey: '7', code: '7', hex: '#B933AD', fgHex: '#FFFFFF' },
      a: { fileKey: 'a', code: 'A', hex: '#0039A6', fgHex: '#FFFFFF' },
      c: { fileKey: 'c', code: 'C', hex: '#0039A6', fgHex: '#FFFFFF' },
      e: { fileKey: 'e', code: 'E', hex: '#0039A6', fgHex: '#FFFFFF' },
      b: { fileKey: 'b', code: 'B', hex: '#FF6319', fgHex: '#FFFFFF' },
      d: { fileKey: 'd', code: 'D', hex: '#FF6319', fgHex: '#FFFFFF' },
      f: { fileKey: 'f', code: 'F', hex: '#FF6319', fgHex: '#FFFFFF' },
      m: { fileKey: 'm', code: 'M', hex: '#FF6319', fgHex: '#FFFFFF' },
      g: { fileKey: 'g', code: 'G', hex: '#6CBE45', fgHex: '#FFFFFF' },
      j: { fileKey: 'j', code: 'J', hex: '#996633', fgHex: '#FFFFFF' },
      z: { fileKey: 'z', code: 'Z', hex: '#996633', fgHex: '#FFFFFF' },
      l: { fileKey: 'l', code: 'L', hex: '#A7A9AC', fgHex: '#111827' },
      n: { fileKey: 'n', code: 'N', hex: '#FCCC0A', fgHex: '#111827' },
      q: { fileKey: 'q', code: 'Q', hex: '#FCCC0A', fgHex: '#111827' },
      r: { fileKey: 'r', code: 'R', hex: '#FCCC0A', fgHex: '#111827' },
      w: { fileKey: 'w', code: 'W', hex: '#FCCC0A', fgHex: '#111827' },
      s: { fileKey: 's', code: 'S', hex: '#808183', fgHex: '#FFFFFF' },
    },
  },
};

function detectMetroCity(q: MetroResolveQuery): string | null {
  const hay = [q.feedId, q.source, q.city, q.operator].filter(Boolean).join(' ').toLowerCase();
  if (/milano|atm\b/.test(hay)) return 'milano';
  if (/roma|atac/.test(hay)) return 'roma';
  if (/napoli|anm/.test(hay)) return 'napoli';
  if (/torino|gtt/.test(hay)) return 'torino';
  if (/genova|amt/.test(hay)) return 'genova';
  if (/brescia/.test(hay)) return 'brescia';
  if (/catania|circumetnea|fce/.test(hay)) return 'catania';
  if (/helsinki|hsl/.test(hay)) return 'helsinki';
  if (/london|tfl/.test(hay)) return 'london';
  if (/paris|transilien|\brer\b/.test(hay)) return 'paris';
  if (/boston|mbta/.test(hay)) return 'boston';
  if (/nyc|mta\b|new\s*york/.test(hay)) return 'nyc';

  if (typeof q.lat === 'number' && typeof q.lon === 'number') {
    const { lat, lon } = q;
    if (lat >= 45.3 && lat <= 45.65 && lon >= 9.0 && lon <= 9.4) return 'milano';
    if (lat >= 45.4 && lat <= 45.65 && lon >= 10.05 && lon <= 10.42) return 'brescia';
    if (lat >= 44.95 && lat <= 45.2 && lon >= 7.5 && lon <= 7.85) return 'torino';
    if (lat >= 44.32 && lat <= 44.52 && lon >= 8.78 && lon <= 9.08) return 'genova';
    if (lat >= 41.7 && lat <= 42.05 && lon >= 12.25 && lon <= 12.75) return 'roma';
    if (lat >= 40.75 && lat <= 41.02 && lon >= 14.12 && lon <= 14.42) return 'napoli';
    if (lat >= 37.42 && lat <= 37.62 && lon >= 14.98 && lon <= 15.16) return 'catania';
    if (lat >= 60.05 && lat <= 60.4 && lon >= 24.55 && lon <= 25.25) return 'helsinki';
    if (lat >= 51.25 && lat <= 51.75 && lon >= -0.55 && lon <= 0.35) return 'london';
    if (lat >= 48.65 && lat <= 49.1 && lon >= 2.0 && lon <= 2.75) return 'paris';
    if (lat >= 42.18 && lat <= 42.55 && lon >= -71.3 && lon <= -70.85) return 'boston';
    if (lat >= 40.5 && lat <= 40.95 && lon >= -74.3 && lon <= -73.65) return 'nyc';
  }

  return null;
}

function normalizeLineForCity(city: string, rawLine: string): string | null {
  let clean = rawLine
    .trim()
    .toLowerCase()
    .replace(/^metro\s*/i, '')
    .replace(/^linea\s*/i, '')
    .replace(/^rer\s*/i, '')
    .trim();
  if (!clean && /^metro/i.test(rawLine.trim())) {
    clean = 'metro';
  }
  if (/^(?:[a-z0-9]{1,3})u$/.test(clean)) {
    clean = clean.slice(0, -1);
  }
  if (!clean) return null;

  if (city === 'milano') {
    if (/^m?[1-5]$/.test(clean)) return `m${clean.replace(/^m/, '')}`;
    return null;
  }

  if (city === 'roma') {
    const token = clean.replace(/^me([abc]1?)$/, '$1').replace(/^m([abc]1?)$/, '$1');
    if (token === 'a' || token === 'b' || token === 'b1' || token === 'c') return token;
    return null;
  }

  if (city === 'napoli') {
    if (clean === '1' || clean === 'l1' || clean === 'm1' || clean === 'metro') return 'l1';
    if (clean === '2' || clean === 'l2') return 'l2';
    if (clean === '6' || clean === 'l6' || clean === 'm6') return 'l6';
    if (clean === '11' || clean === 'l11' || clean === 'arcobaleno') return 'l11';
    return null;
  }

  if (city === 'torino') {
    if (/^(1|m1|m|metro|101)$/i.test(clean)) return 'm1';
    return null;
  }

  if (city === 'genova' || city === 'brescia' || city === 'catania') {
    if (/^(1|m|mm|m1|metro|metrobs|fce)$/i.test(clean)) return 'm';
    return null;
  }

  if (city === 'helsinki') {
    const token = clean.replace(/^31/, '');
    if (token === 'm1' || token === 'm2') return token;
    return null;
  }

  if (city === 'london') {
    const slug = clean.replace(/\s+&\s+/g, '-').replace(/\s+/g, '-');
    if (slug.includes('bakerloo')) return 'bakerloo';
    if (slug.includes('central')) return 'central';
    if (slug.includes('circle')) return 'circle';
    if (slug.includes('district')) return 'district';
    if (slug.includes('hammersmith')) return 'hammersmith-city';
    if (slug.includes('jubilee')) return 'jubilee';
    if (slug.includes('metropolitan')) return 'metropolitan';
    if (slug.includes('northern')) return 'northern';
    if (slug.includes('piccadilly')) return 'piccadilly';
    if (slug.includes('victoria')) return 'victoria';
    if (slug.includes('elizabeth')) return 'elizabeth';
    if (slug.includes('waterloo')) return 'waterloo-city';
    if (slug === 'dlr') return 'dlr';
    return null;
  }

  if (city === 'paris') {
    const token = clean.replace(/^rer\s*/i, '');
    if (/^[a-e]$/.test(token)) return token;
    return null;
  }

  if (city === 'boston') {
    if (clean.startsWith('red')) return 'red';
    if (clean.startsWith('orange')) return 'orange';
    if (clean.startsWith('blue')) return 'blue';
    if (clean.startsWith('green')) return 'green';
    return null;
  }

  if (city === 'nyc') {
    const key = clean.replace(/^fs$/, 's');
    if (METRO_CATALOG.nyc.lines[key]) return key;
    return null;
  }

  return null;
}

/**
 * Resolves a metro line to its SVG icon under `/metroIcons/{country}/{city}-{line}.svg`
 * plus authentic line fill and foreground colors.
 */
export function resolveMetroLineVisual(q: MetroResolveQuery): MetroLineVisual | null {
  const rawLine = (q.line || '').trim();
  if (!rawLine) return null;

  const explicitMetro =
    q.vehicleType === 'metro' ||
    /^(?:m[1-5]|m[abc]1?|me[abc]1?|l1|l6|l11|mm|31m[12])$/i.test(rawLine) ||
    /(?:roma-metro|torino-metro|london-tfl|nyc-mta)/i.test(q.feedId || q.source || '');

  if (!explicitMetro) return null;

  const city = detectMetroCity(q);
  if (city && METRO_CATALOG[city]) {
    const norm = normalizeLineForCity(city, rawLine);
    if (norm && METRO_CATALOG[city].lines[norm]) {
      const def = METRO_CATALOG[city];
      const item = def.lines[norm];
      return {
        country: def.country,
        city: def.city,
        lineKey: item.fileKey,
        code: item.code,
        iconUrl: `/metroIcons/${def.country}/${def.city}-${item.fileKey}.svg`,
        hex: item.hex,
        fgHex: item.fgHex,
      };
    }
  }

  // Cross-city fallback for explicit Italian M1..M5 / MA..MC when city wasn't in feedId/coords
  const upper = rawLine.toUpperCase();
  const milanoFallback = normalizeLineForCity('milano', upper);
  if (milanoFallback && /^M[1-5]$/.test(upper)) {
    const item = METRO_CATALOG.milano.lines[milanoFallback];
    return {
      country: 'it',
      city: 'milano',
      lineKey: item.fileKey,
      code: item.code,
      iconUrl: `/metroIcons/it/milano-${item.fileKey}.svg`,
      hex: item.hex,
      fgHex: item.fgHex,
    };
  }
  const romaFallback = normalizeLineForCity('roma', upper);
  if (romaFallback && /^(?:ME|M)[ABC]1?$/.test(upper)) {
    const item = METRO_CATALOG.roma.lines[romaFallback];
    return {
      country: 'it',
      city: 'roma',
      lineKey: item.fileKey,
      code: item.code,
      iconUrl: `/metroIcons/it/roma-${item.fileKey}.svg`,
      hex: item.hex,
      fgHex: item.fgHex,
    };
  }

  return null;
}

export function MetroLineBadge({
  visual,
  size = 'sm',
  className = '',
}: {
  visual: MetroLineVisual;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const sizeCls =
    size === 'lg'
      ? 'h-8 w-auto max-w-[48px]'
      : size === 'md'
        ? 'h-6 w-auto max-w-[38px]'
        : size === 'xs'
          ? 'h-4 w-auto max-w-[26px]'
          : 'h-5 w-auto max-w-[32px]';

  return (
    <img
      src={visual.iconUrl}
      alt={`Metro ${visual.code}`}
      title={`${visual.city.charAt(0).toUpperCase() + visual.city.slice(1)} · ${visual.code}`}
      className={`inline-block shrink-0 select-none rounded-[3px] object-contain ${sizeCls} ${className}`}
      loading="lazy"
    />
  );
}
