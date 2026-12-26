import type { BoundingBox } from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';
import { isSafeExternalHttpUrl } from './everydayPoiUtils.js';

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
  source: 'windy' | 'live-streams' | 'italy-public' | 'torinometeo' | 'opendatahub';
  updatedAt: number;
}

const WINDY_API_BASE = 'https://api.windy.com/webcams/api/v3/webcams';
const TORINOMETEO_WEBCAMS_API = 'https://webcam.torinometeo.org/api/webcams/';
const OPENDATAHUB_WEBCAMS_API =
  'https://tourism.opendatahub.com/v1/WebcamInfo?pagenumber=1&pagesize=200&active=true';

const CELL_CACHE_TTL_MS = 5 * 60_000;
const TORINOMETEO_CACHE_TTL_MS = 10 * 60_000;
const OPENDATAHUB_CACHE_TTL_MS = 60 * 60_000;
const PREVIEW_CACHE_TTL_MS = 45_000;
const MAX_PREVIEW_CACHE_ENTRIES = Math.max(10, Number(process.env.WEBCAM_PREVIEW_CACHE_MAX || 40));
const MAX_CELL_CACHE_ENTRIES = 250;
const MAX_BY_ID_ENTRIES = 2500;

/**
 * Curated Italian public/scenic/weather live webcams with verified snapshot URLs
 * so the Webcam layer works immediately out-of-the-box even without WINDY_API_KEY.
 */
const BASELINE_ITALY_WEBCAMS: Omit<WebcamRecord, 'updatedAt'>[] = [
  // --- Torino & Area Metropolitana ---
  {
    id: 'it:torino-mole',
    title: 'Torino · Panorama Città & Arco Alpino',
    city: 'Torino',
    region: 'Piemonte',
    country: 'IT',
    category: 'Città / Panorama',
    lat: 45.0691,
    lon: 7.6932,
    previewUrl: 'https://images-webcams.windy.com/08/1617476408/current/full/1617476408.jpg',
    externalUrl: 'https://www.torinometeo.org/webcam/torino-panorama/',
    source: 'italy-public',
  },
  {
    id: 'it:torino-parco-regio',
    title: 'Torino · Parco Regio',
    city: 'Torino',
    region: 'Piemonte',
    country: 'IT',
    category: 'Città / Panorama',
    lat: 45.0836,
    lon: 7.6912,
    previewUrl: 'https://cdn.skylinewebcams.com/live6274.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/parco-regio.html',
    source: 'italy-public',
  },
  {
    id: 'it:torino-moncalieri',
    title: 'Moncalieri · Vista su Torino Sud',
    city: 'Moncalieri',
    region: 'Piemonte',
    country: 'IT',
    category: 'Città / Meteo',
    lat: 45.0008,
    lon: 7.6847,
    previewUrl: 'http://www.nimbus.it/moncalieri/monc_vistamini.jpg',
    externalUrl: 'https://www.torinometeo.org/webcam-torino/',
    source: 'italy-public',
  },
  {
    id: 'it:torino-castagneto-po',
    title: 'Castagneto Po · Collina Torinese',
    city: 'Castagneto Po',
    region: 'Piemonte',
    country: 'IT',
    category: 'Collina / Meteo',
    lat: 45.1586,
    lon: 7.8878,
    previewUrl: 'http://www.osservatoriometeorologicodicastagnetopo.biz/webcam/current.jpg',
    externalUrl: 'http://www.osservatoriometeorologicodicastagnetopo.biz/',
    source: 'italy-public',
  },
  {
    id: 'it:torino-giaveno',
    title: 'Giaveno · Val Sangone',
    city: 'Giaveno',
    region: 'Piemonte',
    country: 'IT',
    category: 'Montagna / Valle',
    lat: 45.0419,
    lon: 7.3519,
    previewUrl: 'https://cdn.skylinewebcams.com/live2866.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/giaveno-val-sangone.html',
    source: 'italy-public',
  },
  {
    id: 'it:torino-sestriere',
    title: 'Sestriere · Vialattea',
    city: 'Sestriere',
    region: 'Piemonte',
    country: 'IT',
    category: 'Montagna / Sci',
    lat: 44.9574,
    lon: 6.8794,
    previewUrl: 'https://cdn.skylinewebcams.com/live3622.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/sestriere-seggiovia-cit-roc.html',
    source: 'italy-public',
  },
  {
    id: 'it:torino-bardonecchia',
    title: 'Bardonecchia · Alpi Cozie',
    city: 'Bardonecchia',
    region: 'Piemonte',
    country: 'IT',
    category: 'Montagna / Sci',
    lat: 45.0781,
    lon: 6.7019,
    previewUrl: 'https://cdn.skylinewebcams.com/live3608.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/bardonecchia.html',
    source: 'italy-public',
  },
  // --- Altre Città Italiane ---
  {
    id: 'it:milano-duomo',
    title: 'Milano · Piazza del Duomo',
    city: 'Milano',
    region: 'Lombardia',
    country: 'IT',
    category: 'Città / Centro',
    lat: 45.4642,
    lon: 9.1900,
    previewUrl: 'https://cdn.skylinewebcams.com/live395.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/duomo-milano.html',
    source: 'italy-public',
  },
  {
    id: 'it:milano-citylife',
    title: 'Milano · Skyline & CityLife',
    city: 'Milano',
    region: 'Lombardia',
    country: 'IT',
    category: 'Città / Meteo',
    lat: 45.4778,
    lon: 9.1558,
    previewUrl: 'https://cdn.skylinewebcams.com/live434.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/skyline-milano-city-life.html',
    source: 'italy-public',
  },
  {
    id: 'it:milano-san-babila',
    title: 'Milano · Piazza San Babila',
    city: 'Milano',
    region: 'Lombardia',
    country: 'IT',
    category: 'Città / Centro',
    lat: 45.4666,
    lon: 9.1976,
    previewUrl: 'https://cdn.skylinewebcams.com/live750.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/piazza-san-babila.html',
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
    previewUrl: 'https://cdn.skylinewebcams.com/live1151.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/roma-colosseo.html',
    source: 'italy-public',
  },
  {
    id: 'it:roma-trevi',
    title: 'Roma · Fontana di Trevi',
    city: 'Roma',
    region: 'Lazio',
    country: 'IT',
    category: 'Città / Monumenti',
    lat: 41.9009,
    lon: 12.4833,
    previewUrl: 'https://cdn.skylinewebcams.com/live286.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/fontana-di-trevi.html',
    source: 'italy-public',
  },
  {
    id: 'it:roma-venezia',
    title: 'Roma · Piazza Venezia & Altare della Patria',
    city: 'Roma',
    region: 'Lazio',
    country: 'IT',
    category: 'Traffico / Città',
    lat: 41.8959,
    lon: 12.4823,
    previewUrl: 'https://cdn.skylinewebcams.com/live607.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/piazza-venezia.html',
    source: 'italy-public',
  },
  {
    id: 'it:roma-spagna',
    title: 'Roma · Piazza di Spagna',
    city: 'Roma',
    region: 'Lazio',
    country: 'IT',
    category: 'Città / Centro',
    lat: 41.9057,
    lon: 12.4823,
    previewUrl: 'https://cdn.skylinewebcams.com/live205.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/piazza-di-spagna.html',
    source: 'italy-public',
  },
  {
    id: 'it:venezia-san-marco',
    title: 'Venezia · Piazza San Marco',
    city: 'Venezia',
    region: 'Veneto',
    country: 'IT',
    category: 'Laguna / Centro',
    lat: 45.4342,
    lon: 12.3388,
    previewUrl: 'https://cdn.skylinewebcams.com/live522.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/veneto/venezia/piazza-san-marco.html',
    source: 'italy-public',
  },
  {
    id: 'it:venezia-rialto',
    title: 'Venezia · Ponte di Rialto & Canal Grande',
    city: 'Venezia',
    region: 'Veneto',
    country: 'IT',
    category: 'Laguna / Canale',
    lat: 45.4380,
    lon: 12.3359,
    previewUrl: 'https://cdn.skylinewebcams.com/live416.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/veneto/venezia/rialto-canal-grande.html',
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
    previewUrl: 'https://cdn.skylinewebcams.com/live369.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/toscana/firenze/ponte-vecchio.html',
    source: 'italy-public',
  },
  {
    id: 'it:firenze-duomo',
    title: 'Firenze · Piazza del Duomo',
    city: 'Firenze',
    region: 'Toscana',
    country: 'IT',
    category: 'Città / Monumenti',
    lat: 43.7731,
    lon: 11.2560,
    previewUrl: 'https://cdn.skylinewebcams.com/live990.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/toscana/firenze/piazza-duomo-firenze.html',
    source: 'italy-public',
  },
  {
    id: 'it:genova-vernazzola',
    title: 'Genova · Vernazzola & Riviera',
    city: 'Genova',
    region: 'Liguria',
    country: 'IT',
    category: 'Mare / Costa',
    lat: 44.3894,
    lon: 8.9854,
    previewUrl: 'https://cdn.skylinewebcams.com/live1750.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/liguria/genova/vernazzola.html',
    source: 'italy-public',
  },
  {
    id: 'it:genova-camogli',
    title: 'Camogli · Golfo Paradiso',
    city: 'Camogli',
    region: 'Liguria',
    country: 'IT',
    category: 'Porto / Mare',
    lat: 44.3490,
    lon: 9.1544,
    previewUrl: 'https://cdn.skylinewebcams.com/live520.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/liguria/genova/camogli.html',
    source: 'italy-public',
  },
  {
    id: 'it:napoli-maschio',
    title: 'Napoli · Maschio Angioino & Golfo',
    city: 'Napoli',
    region: 'Campania',
    country: 'IT',
    category: 'Città / Porto',
    lat: 40.8385,
    lon: 14.2537,
    previewUrl: 'https://cdn.skylinewebcams.com/live3716.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/campania/napoli/castel-nuovo-maschio-angioino.html',
    source: 'italy-public',
  },
  {
    id: 'it:napoli-posillipo',
    title: 'Napoli · Posillipo & Vesuvio',
    city: 'Napoli',
    region: 'Campania',
    country: 'IT',
    category: 'Mare / Panorama',
    lat: 40.8124,
    lon: 14.2059,
    previewUrl: 'https://cdn.skylinewebcams.com/live1248.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/campania/napoli/napoli-posillipo.html',
    source: 'italy-public',
  },
  {
    id: 'it:bologna-maggiore',
    title: 'Bologna · Torri degli Asinelli e Garisenda',
    city: 'Bologna',
    region: 'Emilia-Romagna',
    country: 'IT',
    category: 'Città / Centro',
    lat: 44.4942,
    lon: 11.3465,
    previewUrl: 'https://cdn.skylinewebcams.com/live23.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/emilia-romagna/bologna/bologna-torre-degli-asinelli.html',
    source: 'italy-public',
  },
  {
    id: 'it:courmayeur-bianco',
    title: 'Courmayeur · Val Ferret & Monte Bianco',
    city: 'Courmayeur',
    region: "Valle d'Aosta",
    country: 'IT',
    category: 'Montagna / Meteo',
    lat: 45.7969,
    lon: 6.9689,
    previewUrl: 'https://cdn.skylinewebcams.com/live282.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/valle-daosta/aosta/courmayeur-val-ferret.html',
    source: 'italy-public',
  },
  {
    id: 'it:cervinia',
    title: 'Breuil-Cervinia · Monte Cervino',
    city: 'Valtournenche',
    region: "Valle d'Aosta",
    country: 'IT',
    category: 'Montagna / Sci',
    lat: 45.9344,
    lon: 7.6311,
    previewUrl: 'https://cdn.skylinewebcams.com/live1181.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/valle-daosta/aosta/breuil-cervinia-valtournenche.html',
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
    previewUrl: 'https://cdn.skylinewebcams.com/live571.jpg',
    externalUrl: 'https://www.skylinewebcams.com/it/webcam/italia/sicilia/palermo/spiaggia-mondello.html',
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

interface TorinoMeteoItem {
  id?: number;
  page_title?: string;
  sub_domain?: string;
  view?: string;
  stream_url?: string | null;
  mapcenter_lat?: number;
  mapcenter_lon?: number;
  tm_slug?: string | null;
}

interface OpenDataHubItem {
  Id?: string;
  Active?: boolean;
  Detail?: {
    it?: { Title?: string };
    en?: { Title?: string };
    de?: { Title?: string };
  };
  GpsInfo?: Array<{ Latitude?: number; Longitude?: number }>;
  ImageGallery?: Array<{ ImageUrl?: string }>;
  WebCamProperties?: {
    WebcamUrl?: string;
    StreamUrl?: string;
    PreviewUrl?: string;
  };
}

export class WebcamService {
  private readonly windyKey?: string;
  private readonly cellCache = new Map<string, { fetchedAt: number; items: WebcamRecord[] }>();
  private readonly byId = new Map<string, WebcamRecord>();
  private readonly baselineIds = new Set<string>();
  private readonly previewCache = new Map<
    string,
    { fetchedAt: number; buffer: Buffer; contentType: string }
  >();
  private torinoMeteoItems: WebcamRecord[] = [];
  private torinoMeteoFetchedAt = 0;
  private openDataHubItems: WebcamRecord[] = [];
  private openDataHubFetchedAt = 0;

  constructor(options?: { windyApiKey?: string }) {
    this.windyKey = options?.windyApiKey ?? process.env.WINDY_API_KEY;
    const now = Date.now();
    for (const c of BASELINE_ITALY_WEBCAMS) {
      this.baselineIds.add(c.id);
      this.byId.set(c.id, { ...c, updatedAt: now });
    }
  }

  private setById(rec: WebcamRecord): void {
    this.byId.delete(rec.id);
    this.byId.set(rec.id, rec);
    if (this.byId.size <= MAX_BY_ID_ENTRIES) return;
    for (const key of this.byId.keys()) {
      if (this.byId.size <= MAX_BY_ID_ENTRIES) break;
      if (this.baselineIds.has(key)) continue;
      this.byId.delete(key);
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
    this.setById(rec);
    return rec;
  }

  private async ensureTorinoMeteo(): Promise<void> {
    const now = Date.now();
    if (now - this.torinoMeteoFetchedAt < TORINOMETEO_CACHE_TTL_MS && this.torinoMeteoItems.length > 0) {
      return;
    }
    this.torinoMeteoFetchedAt = now;
    try {
      const res = await fetch(TORINOMETEO_WEBCAMS_API, {
        headers: { 'User-Agent': 'GlobalTransit3D/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return;
      const json = (await res.json()) as { items?: TorinoMeteoItem[] };
      const items: WebcamRecord[] = [];
      for (const cam of json.items ?? []) {
        if (!cam.id || typeof cam.mapcenter_lat !== 'number' || typeof cam.mapcenter_lon !== 'number') {
          continue;
        }
        const city = (cam.page_title || `TorinoMeteo #${cam.id}`).trim();
        const viewSuffix = cam.view?.trim() ? ` · ${cam.view.trim()}` : '';
        const slugValid = cam.tm_slug && cam.tm_slug !== 'NULL';
        const externalUrl = cam.sub_domain
          ? `https://${cam.sub_domain}.cam.torinometeo.org/`
          : slugValid
            ? `https://www.torinometeo.org/webcam/${cam.tm_slug}/`
            : 'https://www.torinometeo.org/webcam/';

        const streamId = cam.stream_url?.trim();
        const playerUrl =
          streamId && /^[A-Za-z0-9_-]{10,}$/.test(streamId)
            ? `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(streamId)}`
            : undefined;

        const rec: WebcamRecord = {
          id: `tm:${cam.id}`,
          title: `${city}${viewSuffix}`,
          city,
          region: 'Piemonte',
          country: 'IT',
          category: city.toLowerCase().includes('torino') ? 'Città / Meteo' : 'Piemonte / Meteo',
          lat: cam.mapcenter_lat,
          lon: cam.mapcenter_lon,
          previewUrl: `https://webcam.torinometeo.org/api/webcams/${cam.id}/last/`,
          playerUrl,
          externalUrl,
          source: 'torinometeo',
          updatedAt: now,
        };
        items.push(rec);
        this.setById(rec);
      }
      if (items.length > 0) {
        this.torinoMeteoItems = items;
      }
    } catch {
      // Non-fatal: baseline Italian webcams remain available
    }
  }

  private async ensureOpenDataHub(): Promise<void> {
    const now = Date.now();
    if (now - this.openDataHubFetchedAt < OPENDATAHUB_CACHE_TTL_MS && this.openDataHubItems.length > 0) {
      return;
    }
    this.openDataHubFetchedAt = now;
    try {
      const res = await fetch(OPENDATAHUB_WEBCAMS_API, {
        headers: { 'User-Agent': 'GlobalTransit3D/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) return;
      const json = (await res.json()) as { Items?: OpenDataHubItem[] };
      const items: WebcamRecord[] = [];
      for (const cam of json.Items ?? []) {
        if (cam.Active === false || !cam.Id) continue;
        const gps = cam.GpsInfo?.[0];
        if (!gps || typeof gps.Latitude !== 'number' || typeof gps.Longitude !== 'number') continue;
        const previewUrl =
          cam.WebCamProperties?.PreviewUrl || cam.ImageGallery?.[0]?.ImageUrl || undefined;
        if (!previewUrl) continue;
        const title = (
          cam.Detail?.it?.Title ||
          cam.Detail?.en?.Title ||
          cam.Detail?.de?.Title ||
          cam.Id
        ).trim();
        const rec: WebcamRecord = {
          id: `odh:${cam.Id}`,
          title,
          region: 'Trentino-Alto Adige',
          country: 'IT',
          category: 'Alpi / Meteo',
          lat: gps.Latitude,
          lon: gps.Longitude,
          previewUrl,
          externalUrl: cam.WebCamProperties?.WebcamUrl || undefined,
          source: 'opendatahub',
          updatedAt: now,
        };
        items.push(rec);
        this.setById(rec);
      }
      if (items.length > 0) {
        this.openDataHubItems = items;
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
      this.cellCache.delete(cellKey);
      this.cellCache.set(cellKey, cached);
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
      while (this.cellCache.size >= MAX_CELL_CACHE_ENTRIES) {
        const oldestKey = this.cellCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.cellCache.delete(oldestKey);
      }
      this.cellCache.set(cellKey, { fetchedAt: now, items: mapped });
      return mapped;
    } catch {
      return [];
    }
  }

  async getWebcamsInBounds(bbox: BoundingBox, max = 180): Promise<WebcamRecord[]> {
    const intersectsPiedmont =
      bbox.maxLat >= 43.8 && bbox.minLat <= 46.6 && bbox.maxLon >= 6.4 && bbox.minLon <= 9.4;
    const intersectsTaa =
      bbox.maxLat >= 45.5 && bbox.minLat <= 47.3 && bbox.maxLon >= 10.2 && bbox.minLon <= 12.7;
    const [, , windyItems] = await Promise.all([
      intersectsPiedmont ? this.ensureTorinoMeteo() : Promise.resolve(),
      intersectsTaa ? this.ensureOpenDataHub() : Promise.resolve(),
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
    for (const c of this.torinoMeteoItems) {
      addIfInside(c);
    }
    for (const c of this.openDataHubItems) {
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
    const all = [
      ...BASELINE_ITALY_WEBCAMS.map((c) => ({ ...c, updatedAt: Date.now() })),
      ...this.torinoMeteoItems,
      ...this.openDataHubItems,
    ];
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
    const cachedRec = this.byId.get(id);
    if (id.startsWith('windy:') && this.windyKey) {
      if (cachedRec && Date.now() - cachedRec.updatedAt < CELL_CACHE_TTL_MS) {
        return cachedRec;
      }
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
          if (refreshed) {
            this.setById(refreshed);
            return refreshed;
          }
        }
      } catch {
        // Fall through to cached copy
      }
    }
    if (id.startsWith('tm:') && this.torinoMeteoItems.length === 0) {
      await this.ensureTorinoMeteo();
    } else if (id.startsWith('odh:') && this.openDataHubItems.length === 0) {
      await this.ensureOpenDataHub();
    }
    return this.byId.get(id) ?? null;
  }

  async getWebcamPreview(
    id: string,
    bypassCache = false,
  ): Promise<{ buffer: Buffer; contentType: string } | null> {
    const now = Date.now();
    const cached = this.previewCache.get(id);
    // Check previewCache BEFORE calling getWebcamById (avoids live Windy API calls on cache hit)
    if (!bypassCache && cached && now - cached.fetchedAt < PREVIEW_CACHE_TTL_MS) {
      return { buffer: cached.buffer, contentType: cached.contentType };
    }

    const cam = await this.getWebcamById(id);
    if (!cam?.previewUrl || !isSafeExternalHttpUrl(cam.previewUrl)) return null;

    const ALLOWED_PREVIEW_MIME = new Set([
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/avif',
    ]);
    const MAX_PREVIEW_BYTES = 3 * 1024 * 1024;

    try {
      const res = await fetch(cam.previewUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; GlobalTransit3D/1.0)',
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(6_500),
      });
      if (!res.ok) return null;
      const rawContentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_PREVIEW_MIME.has(rawContentType)) return null;

      const contentLength = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLength) && contentLength > MAX_PREVIEW_BYTES) return null;

      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length === 0 || buffer.length > MAX_PREVIEW_BYTES) return null;

      if (!this.previewCache.has(id) && this.previewCache.size >= MAX_PREVIEW_CACHE_ENTRIES) {
        const oldestKey = this.previewCache.keys().next().value;
        if (oldestKey) this.previewCache.delete(oldestKey);
      }
      this.previewCache.set(id, { fetchedAt: now, buffer, contentType: rawContentType });
      return { buffer, contentType: rawContentType };
    } catch {
      return cached ? { buffer: cached.buffer, contentType: cached.contentType } : null;
    }
  }
}
