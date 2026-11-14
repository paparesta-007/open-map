import type { BoundingBox } from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';

export interface WebcamRecord {
  id: string;
  title: string;
  city?: string;
  region?: string;
  country: string;
  category: string;
  lat: number;
  lon: number;
  previewUrl?: string;
  playerUrl?: string;
  externalUrl?: string;
  source: 'windy' | 'live-streams' | 'italy-public';
  updatedAt: number;
}

const WINDY_API_BASE = 'https://api.windy.com/webcams/api/v3/webcams';
const LIVE_STREAMS_GEOJSON_URL =
  'https://raw.githubusercontent.com/GeoDataViewer/Live-Environment-Streams/main/webcams.geojson';
const CELL_CACHE_TTL_MS = 5 * 60_000;
const GEOJSON_CACHE_TTL_MS = 60 * 60_000;

/**
 * Curated Italian public/scenic/weather live webcams so the Webcam layer works
 * immediately out-of-the-box even when WINDY_API_KEY is not configured.
 */
const BASELINE_ITALY_WEBCAMS: Omit<WebcamRecord, 'updatedAt'>[] = [
  {
    id: 'it:torino-mole',
    title: 'Torino · Mole Antonelliana & Arco Alpino',
    city: 'Torino',
    region: 'Piemonte',
    country: 'IT',
    category: 'Città / Panorama',
    lat: 45.0691,
    lon: 7.6932,
    previewUrl: 'https://www.webcamtorino.com/cam/mole.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/torino.html',
    source: 'italy-public',
  },
  {
    id: 'it:torino-castello',
    title: 'Torino · Piazza Castello Live',
    city: 'Torino',
    region: 'Piemonte',
    country: 'IT',
    category: 'Città / Centro',
    lat: 45.0709,
    lon: 7.6857,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/piazza-castello.html',
    source: 'italy-public',
  },
  {
    id: 'it:milano-duomo',
    title: 'Milano · Piazza del Duomo',
    city: 'Milano',
    region: 'Lombardia',
    country: 'IT',
    category: 'Città / Centro',
    lat: 45.4642,
    lon: 9.1900,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/duomo-di-milano.html',
    source: 'italy-public',
  },
  {
    id: 'it:roma-colosseo',
    title: 'Roma · Colosseo & Fori Imperiali',
    city: 'Roma',
    region: 'Lazio',
    country: 'IT',
    category: 'Città / Monumenti',
    lat: 41.8902,
    lon: 12.4922,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/colosseo.html',
    source: 'italy-public',
  },
  {
    id: 'it:roma-venezia',
    title: 'Roma · Piazza Venezia',
    city: 'Roma',
    region: 'Lazio',
    country: 'IT',
    category: 'Traffico / Città',
    lat: 41.8959,
    lon: 12.4823,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/piazza-venezia.html',
    source: 'italy-public',
  },
  {
    id: 'it:venezia-san-marco',
    title: 'Venezia · Bacino di San Marco',
    city: 'Venezia',
    region: 'Veneto',
    country: 'IT',
    category: 'Laguna / Porto',
    lat: 45.4337,
    lon: 12.3404,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/veneto/venezia/piazza-san-marco.html',
    source: 'italy-public',
  },
  {
    id: 'it:firenze-vecchio',
    title: 'Firenze · Ponte Vecchio',
    city: 'Firenze',
    region: 'Toscana',
    country: 'IT',
    category: 'Città / Fiume',
    lat: 43.7680,
    lon: 11.2531,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/toscana/firenze/ponte-vecchio.html',
    source: 'italy-public',
  },
  {
    id: 'it:genova-porto',
    title: 'Genova · Porto Antico & Lanterna',
    city: 'Genova',
    region: 'Liguria',
    country: 'IT',
    category: 'Porto / Mare',
    lat: 44.4095,
    lon: 8.9267,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/liguria/genova/porto-antico.html',
    source: 'italy-public',
  },
  {
    id: 'it:napoli-vesuvio',
    title: 'Napoli · Golfo e Vesuvio',
    city: 'Napoli',
    region: 'Campania',
    country: 'IT',
    category: 'Mare / Meteo',
    lat: 40.8295,
    lon: 14.2450,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/campania/napoli/vesuvio.html',
    source: 'italy-public',
  },
  {
    id: 'it:bologna-maggiore',
    title: 'Bologna · Piazza Maggiore',
    city: 'Bologna',
    region: 'Emilia-Romagna',
    country: 'IT',
    category: 'Città / Centro',
    lat: 44.4938,
    lon: 11.3430,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/emilia-romagna/bologna/piazza-maggiore.html',
    source: 'italy-public',
  },
  {
    id: 'it:courmayeur-bianco',
    title: 'Courmayeur · Monte Bianco',
    city: 'Courmayeur',
    region: "Valle d'Aosta",
    country: 'IT',
    category: 'Montagna / Meteo',
    lat: 45.7969,
    lon: 6.9689,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/valle-daosta/aosta/courmayeur-monte-bianco.html',
    source: 'italy-public',
  },
  {
    id: 'it:palermo-mondello',
    title: 'Palermo · Spiaggia di Mondello',
    city: 'Palermo',
    region: 'Sicilia',
    country: 'IT',
    category: 'Mare / Spiaggia',
    lat: 38.2063,
    lon: 13.3249,
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/sicilia/palermo/mondello.html',
    source: 'italy-public',
  },
];

interface WindyWebcamItem {
  webcamId?: number;
  title?: string;
  categories?: Array<{ name?: string }>;
  location?: {
    city?: string;
    region?: string;
    country_code?: string;
    latitude?: number;
    longitude?: number;
  };
  images?: {
    current?: { preview?: string; icon?: string; thumbnail?: string };
  };
  player?: {
    live?: string;
    day?: string;
    month?: string;
  };
  urls?: {
    detail?: string;
  };
}

export class WebcamService {
  private readonly windyKey?: string;
  private readonly cellCache = new Map<string, { fetchedAt: number; items: WebcamRecord[] }>();
  private readonly byId = new Map<string, WebcamRecord>();
  private openGeoJsonItems: WebcamRecord[] = [];
  private openGeoJsonFetchedAt = 0;

  constructor(options?: { windyApiKey?: string }) {
    this.windyKey = options?.windyApiKey ?? process.env.WINDY_API_KEY;
    const now = Date.now();
    for (const c of BASELINE_ITALY_WEBCAMS) {
      this.byId.set(c.id, { ...c, updatedAt: now });
    }
  }

  private mapWindyWebcam(cam: WindyWebcamItem, now: number): WebcamRecord | null {
    const idNum = cam.webcamId;
    const lat = cam.location?.latitude;
    const lon = cam.location?.longitude;
    if (!idNum || typeof lat !== 'number' || typeof lon !== 'number') return null;
    const rec: WebcamRecord = {
      id: `windy:${idNum}`,
      title: cam.title?.trim() || `Webcam #${idNum}`,
      city: cam.location?.city,
      region: cam.location?.region,
      country: cam.location?.country_code || 'IT',
      category: cam.categories?.[0]?.name || 'Live Cam',
      lat,
      lon,
      previewUrl: cam.images?.current?.preview || cam.images?.current?.thumbnail,
      playerUrl: cam.player?.live || cam.player?.day,
      externalUrl: cam.urls?.detail,
      source: 'windy',
      updatedAt: now,
    };
    this.byId.set(rec.id, rec);
    return rec;
  }

  private async ensureOpenGeoJson(): Promise<void> {
    const now = Date.now();
    if (now - this.openGeoJsonFetchedAt < GEOJSON_CACHE_TTL_MS && this.openGeoJsonItems.length > 0) {
      return;
    }
    this.openGeoJsonFetchedAt = now;
    try {
      const res = await fetch(LIVE_STREAMS_GEOJSON_URL, {
        headers: { 'User-Agent': 'GlobalTransit3D/1.0' },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        features?: Array<{
          geometry?: { type?: string; coordinates?: unknown };
          properties?: Record<string, unknown>;
        }>;
      };
      const items: WebcamRecord[] = [];
      for (let i = 0; i < (json.features?.length ?? 0); i++) {
        const f = json.features![i];
        const coords = Array.isArray(f.geometry?.coordinates) ? f.geometry!.coordinates : undefined;
        const lon = typeof coords?.[0] === 'number' ? coords[0] : NaN;
        const lat = typeof coords?.[1] === 'number' ? coords[1] : NaN;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const p = f.properties ?? {};
        const title = String(p.title || p.name || p.location || `Stream #${i}`).trim();
        const rec: WebcamRecord = {
          id: `stream:${String(p.id || i)}`,
          title,
          city: typeof p.city === 'string' ? p.city : undefined,
          region: typeof p.region === 'string' ? p.region : undefined,
          country: typeof p.country === 'string' ? p.country : 'IT',
          category: typeof p.category === 'string' ? p.category : 'Live Stream',
          lat,
          lon,
          previewUrl: typeof p.preview === 'string' ? p.preview : typeof p.image === 'string' ? p.image : undefined,
          playerUrl: typeof p.playerUrl === 'string' ? p.playerUrl : typeof p.url === 'string' ? p.url : undefined,
          externalUrl: typeof p.url === 'string' ? p.url : undefined,
          source: 'live-streams',
          updatedAt: now,
        };
        items.push(rec);
        this.byId.set(rec.id, rec);
      }
      if (items.length > 0) {
        this.openGeoJsonItems = items;
      }
    } catch {
      // Non-fatal: baseline Italian webcams remain available
    }
  }

  private async fetchWindyForBBox(bbox: BoundingBox): Promise<WebcamRecord[]> {
    if (!this.windyKey) return [];
    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;
    const cellKey = `${centerLat.toFixed(1)},${centerLon.toFixed(1)}`;
    const now = Date.now();
    const cached = this.cellCache.get(cellKey);
    if (cached && now - cached.fetchedAt < CELL_CACHE_TTL_MS) {
      return cached.items;
    }

    const radiusKm = Math.min(
      250,
      Math.max(25, Math.round(haversineDistanceMeters(bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon) / 2000)),
    );

    try {
      const url = `${WINDY_API_BASE}?include=location,images,player,urls&limit=50&nearby=${centerLat.toFixed(4)},${centerLon.toFixed(4)},${radiusKm}`;
      const res = await fetch(url, {
        headers: {
          'x-windy-api-key': this.windyKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return [];
      const json = (await res.json()) as { webcams?: WindyWebcamItem[] };
      const mapped = (json.webcams ?? [])
        .map((w) => this.mapWindyWebcam(w, now))
        .filter((w): w is WebcamRecord => w !== null);
      this.cellCache.set(cellKey, { fetchedAt: now, items: mapped });
      return mapped;
    } catch {
      return [];
    }
  }

  async getWebcamsInBounds(bbox: BoundingBox, max = 180): Promise<WebcamRecord[]> {
    const [, windyItems] = await Promise.all([
      this.ensureOpenGeoJson(),
      this.fetchWindyForBBox(bbox),
    ]);

    const merged = new Map<string, WebcamRecord>();
    const addIfInside = (rec: WebcamRecord) => {
      if (
        rec.lat >= bbox.minLat &&
        rec.lat <= bbox.maxLat &&
        rec.lon >= bbox.minLon &&
        rec.lon <= bbox.maxLon
      ) {
        merged.set(rec.id, rec);
      }
    };

    for (const c of BASELINE_ITALY_WEBCAMS) {
      addIfInside({ ...c, updatedAt: Date.now() });
    }
    for (const c of this.openGeoJsonItems) {
      addIfInside(c);
    }
    for (const c of windyItems) {
      addIfInside(c);
    }

    return Array.from(merged.values()).slice(0, max);
  }

  searchWebcams(query: string, limit = 5): WebcamRecord[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const results: WebcamRecord[] = [];
    const seen = new Set<string>();
    const all = [...BASELINE_ITALY_WEBCAMS.map((c) => ({ ...c, updatedAt: Date.now() })), ...this.openGeoJsonItems];
    for (const cam of all) {
      if (seen.has(cam.id)) continue;
      const hay = `${cam.title} ${cam.city || ''} ${cam.region || ''}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) continue;
      seen.add(cam.id);
      results.push(cam);
      if (results.length >= limit) break;
    }
    return results;
  }

  async getWebcamById(id: string): Promise<WebcamRecord | null> {
    if (id.startsWith('windy:') && this.windyKey) {
      const numId = id.slice(6);
      try {
        const res = await fetch(
          `${WINDY_API_BASE}/${encodeURIComponent(numId)}?include=location,images,player,urls`,
          {
            headers: {
              'x-windy-api-key': this.windyKey,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(4_500),
          },
        );
        if (res.ok) {
          const cam = (await res.json()) as WindyWebcamItem;
          const refreshed = this.mapWindyWebcam(cam, Date.now());
          if (refreshed) return refreshed;
        }
      } catch {
        // Fall through to cached copy
      }
    }
    return this.byId.get(id) ?? null;
  }
}
