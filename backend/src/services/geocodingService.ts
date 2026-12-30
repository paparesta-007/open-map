import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { PlaceSearchResult, VehicleRecord } from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';

interface LocalCityEntry {
  name: string;
  subtitle: string;
  lat: number;
  lon: number;
}

const LOCAL_CITY_GAZETTEER: LocalCityEntry[] = [
  { name: 'Torino', subtitle: 'Piemonte, Italia', lat: 45.0703, lon: 7.6869 },
  { name: 'Torino Porta Nuova', subtitle: 'Stazione FS, Torino', lat: 45.0616, lon: 7.6789 },
  { name: 'Torino Porta Susa', subtitle: 'Stazione AV/Metro, Torino', lat: 45.0725, lon: 7.6656 },
  { name: 'Stazione Porta Nuova', subtitle: 'Stazione FS, Torino', lat: 45.0616, lon: 7.6789 },
  { name: 'Stazione Porta Susa', subtitle: 'Stazione AV/Metro, Torino', lat: 45.0725, lon: 7.6656 },
  { name: 'Carmagnola', subtitle: 'Piemonte, Italia', lat: 44.8478, lon: 7.7183 },
  { name: 'Carmagnola Stazione', subtitle: 'Stazione FS, Carmagnola', lat: 44.8485, lon: 7.7174 },
  { name: 'Milano', subtitle: 'Lombardia, Italia', lat: 45.4642, lon: 9.19 },
  { name: 'Milano Centrale', subtitle: 'Stazione FS, Milano', lat: 45.4859, lon: 9.2043 },
  { name: 'Stazione Centrale Milano', subtitle: 'Stazione FS, Milano', lat: 45.4859, lon: 9.2043 },
  { name: 'Roma', subtitle: 'Lazio, Italia', lat: 41.9028, lon: 12.4964 },
  { name: 'Roma Termini', subtitle: 'Stazione FS, Roma', lat: 41.9009, lon: 12.502 },
  { name: 'Stazione Termini', subtitle: 'Stazione FS, Roma', lat: 41.9009, lon: 12.502 },
  { name: 'Roma Tiburtina', subtitle: 'Stazione AV/FS, Roma', lat: 41.9102, lon: 12.5312 },
  { name: 'Napoli', subtitle: 'Campania, Italia', lat: 40.8518, lon: 14.2681 },
  { name: 'Napoli Centrale', subtitle: 'Stazione FS, Napoli', lat: 40.8528, lon: 14.2725 },
  { name: 'Genova', subtitle: 'Liguria, Italia', lat: 44.4056, lon: 8.9463 },
  { name: 'Genova Piazza Principe', subtitle: 'Stazione FS, Genova', lat: 44.4172, lon: 8.9216 },
  { name: 'Genova Brignole', subtitle: 'Stazione FS, Genova', lat: 44.4063, lon: 8.9472 },
  { name: 'Bologna', subtitle: 'Emilia-Romagna, Italia', lat: 44.4949, lon: 11.3426 },
  { name: 'Bologna Centrale', subtitle: 'Stazione FS, Bologna', lat: 44.5058, lon: 11.3431 },
  { name: 'Firenze', subtitle: 'Toscana, Italia', lat: 43.7696, lon: 11.2558 },
  { name: 'Firenze Santa Maria Novella', subtitle: 'Stazione FS, Firenze', lat: 43.7765, lon: 11.248 },
  { name: 'Venezia', subtitle: 'Veneto, Italia', lat: 45.4408, lon: 12.3155 },
  { name: 'Venezia Santa Lucia', subtitle: 'Stazione FS, Venezia', lat: 45.4411, lon: 12.3211 },
  { name: 'Venezia Mestre', subtitle: 'Stazione FS, Venezia Mestre', lat: 45.4828, lon: 12.2325 },
  { name: 'Verona', subtitle: 'Veneto, Italia', lat: 45.4384, lon: 10.9916 },
  { name: 'Verona Porta Nuova', subtitle: 'Stazione FS, Verona', lat: 45.4287, lon: 10.9823 },
  { name: 'Padova', subtitle: 'Veneto, Italia', lat: 45.4064, lon: 11.8768 },
  { name: 'Padova Stazione', subtitle: 'Stazione FS, Padova', lat: 45.4175, lon: 11.8797 },
  { name: 'Bari', subtitle: 'Puglia, Italia', lat: 41.1171, lon: 16.8719 },
  { name: 'Bari Centrale', subtitle: 'Stazione FS, Bari', lat: 41.1179, lon: 16.8698 },
  { name: 'Palermo', subtitle: 'Sicilia, Italia', lat: 38.1157, lon: 13.3615 },
  { name: 'Palermo Centrale', subtitle: 'Stazione FS, Palermo', lat: 38.1098, lon: 13.3672 },
  { name: 'Catania', subtitle: 'Sicilia, Italia', lat: 37.5079, lon: 15.083 },
  { name: 'Catania Centrale', subtitle: 'Stazione FS, Catania', lat: 37.5076, lon: 15.0991 },
  { name: 'Cagliari', subtitle: 'Sardegna, Italia', lat: 39.2238, lon: 9.1217 },
  { name: 'Brescia', subtitle: 'Lombardia, Italia', lat: 45.5416, lon: 10.2118 },
  { name: 'Bergamo', subtitle: 'Lombardia, Italia', lat: 45.6983, lon: 9.6773 },
  { name: 'Parma', subtitle: 'Emilia-Romagna, Italia', lat: 44.8015, lon: 10.3279 },
  { name: 'Modena', subtitle: 'Emilia-Romagna, Italia', lat: 44.6471, lon: 10.9252 },
  { name: 'Trieste', subtitle: 'Friuli-Venezia Giulia, Italia', lat: 45.6495, lon: 13.7768 },
  { name: 'Trieste Centrale', subtitle: 'Stazione FS, Trieste', lat: 45.6575, lon: 13.7725 },
  { name: 'Trento', subtitle: 'Trentino-Alto Adige, Italia', lat: 46.0748, lon: 11.1217 },
  { name: 'Bolzano', subtitle: 'Alto Adige, Italia', lat: 46.4983, lon: 11.3548 },
  { name: 'Aosta', subtitle: "Valle d'Aosta, Italia", lat: 45.7376, lon: 7.3156 },
  { name: 'Parigi', subtitle: 'Île-de-France, Francia', lat: 48.8566, lon: 2.3522 },
  { name: 'Lione', subtitle: 'Auvergne-Rhône-Alpes, Francia', lat: 45.764, lon: 4.8357 },
  { name: 'Londra', subtitle: 'Regno Unito', lat: 51.5072, lon: -0.1276 },
  { name: 'Berlino', subtitle: 'Germania', lat: 52.52, lon: 13.405 },
  { name: 'Monaco di Baviera', subtitle: 'Germania', lat: 48.1351, lon: 11.582 },
  { name: 'Zurigo', subtitle: 'Svizzera', lat: 47.3769, lon: 8.5417 },
  { name: 'Vienna', subtitle: 'Austria', lat: 48.2082, lon: 16.3738 },
  { name: 'Madrid', subtitle: 'Spagna', lat: 40.4168, lon: -3.7038 },
  { name: 'Barcellona', subtitle: 'Spagna', lat: 41.3874, lon: 2.1686 },
  { name: 'Bruxelles', subtitle: 'Belgio', lat: 50.8503, lon: 4.3517 },
  { name: 'Helsinki', subtitle: 'Finlandia', lat: 60.1699, lon: 24.9384 },
];

interface NominatimHit {
  place_id: number;
  lat: string;
  lon: string;
  display_name: string;
  name?: string;
  category?: string;
  type?: string;
  address?: {
    road?: string;
    house_number?: string;
    pedestrian?: string;
    neighbourhood?: string;
    suburb?: string;
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    country?: string;
  };
}

interface PhotonFeature {
  geometry?: {
    coordinates?: [number, number];
  };
  properties?: {
    osm_id?: number;
    osm_type?: string;
    osm_key?: string;
    osm_value?: string;
    type?: string;
    name?: string;
    street?: string;
    housenumber?: string;
    locality?: string;
    district?: string;
    city?: string;
    county?: string;
    state?: string;
    country?: string;
  };
}

const OSM_CATEGORY_IT: Record<string, string> = {
  'shop:supermarket': 'Supermercato',
  'shop:convenience': 'Alimentari',
  'shop:clothes': 'Negozio abbigliamento',
  'shop:fashion': 'Negozio abbigliamento',
  'shop:shoes': 'Calzature',
  'shop:electronics': 'Elettronica',
  'shop:mobile_phone': 'Telefonia',
  'shop:bakery': 'Panetteria',
  'shop:butcher': 'Macelleria',
  'shop:hairdresser': 'Parrucchiere',
  'shop:beauty': 'Centro estetico',
  'shop:books': 'Libreria',
  'shop:chemist': 'Casa e cura',
  'shop:hardware': 'Ferramenta',
  'shop:doityourself': 'Fai da te',
  'shop:mall': 'Centro commerciale',
  'shop:department_store': 'Grande magazzino',
  'shop:furniture': 'Arredamento',
  'shop:sports': 'Articoli sportivi',
  'shop:optician': 'Ottica',
  'shop:jewelry': 'Gioielleria',
  'shop:florist': 'Fioraio',
  'shop:gift': 'Regali',
  'shop:tobacco': 'Tabaccheria',
  'shop:pet': 'Negozio animali',
  'amenity:pharmacy': 'Farmacia',
  'amenity:restaurant': 'Ristorante',
  'amenity:cafe': 'Bar / Caffè',
  'amenity:fast_food': 'Fast food',
  'amenity:pub': 'Pub',
  'amenity:bar': 'Bar',
  'amenity:ice_cream': 'Gelateria',
  'amenity:bank': 'Banca',
  'amenity:atm': 'Bancomat',
  'amenity:post_office': 'Ufficio postale',
  'amenity:hospital': 'Ospedale',
  'amenity:clinic': 'Clinica',
  'amenity:doctors': 'Studio medico',
  'amenity:school': 'Scuola',
  'amenity:university': 'Università',
  'amenity:cinema': 'Cinema',
  'amenity:theatre': 'Teatro',
  'amenity:library': 'Biblioteca',
  'amenity:police': 'Forze dell’ordine',
  'leisure:fitness_centre': 'Palestra',
  'leisure:sports_centre': 'Centro sportivo',
  'leisure:park': 'Parco',
  'tourism:hotel': 'Hotel',
  'tourism:museum': 'Museo',
  'tourism:attraction': 'Attrazione',
};

function formatOsmCategoryIt(osmKey?: string, osmValue?: string): string | undefined {
  if (!osmKey) return undefined;
  const k = osmKey.toLowerCase();
  const v = (osmValue || '').toLowerCase();
  const exact = OSM_CATEGORY_IT[`${k}:${v}`];
  if (exact) return exact;
  if (k === 'shop') return 'Negozio';
  if (k === 'amenity' || k === 'craft' || k === 'office') return 'Attività / Servizio';
  if (k === 'tourism' || k === 'historic') return 'Luogo di interesse';
  if (k === 'leisure') return 'Tempo libero';
  if (k === 'healthcare') return 'Sanità';
  return undefined;
}

function classifyOsmKind(osmKey?: string, osmValue?: string, hasRoadOnly?: boolean): PlaceSearchResult['kind'] {
  const k = (osmKey || '').toLowerCase();
  const v = (osmValue || '').toLowerCase();
  if (
    k === 'shop' ||
    k === 'amenity' ||
    k === 'tourism' ||
    k === 'leisure' ||
    k === 'craft' ||
    k === 'office' ||
    k === 'healthcare' ||
    k === 'historic' ||
    k === 'building'
  ) {
    return 'poi';
  }
  if (k === 'highway' || hasRoadOnly) return 'address';
  if (k === 'place' && ['city', 'town', 'village', 'municipality', 'suburb'].includes(v)) {
    return 'city';
  }
  return 'poi';
}

function parseCoordinateQuery(raw: string): { lat: number; lon: number } | null {
  const match = raw
    .trim()
    .match(/^(-?\d{1,2}\.\d{2,})\s*[,;\s]\s*(-?\d{1,3}\.\d{2,})$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

export class GeocodingService {
  private readonly cache = new Map<string, { createdAt: number; places: PlaceSearchResult[] }>();
  private readonly reverseCache = new Map<string, { createdAt: number; place: PlaceSearchResult }>();
  private readonly inFlightSearch = new Map<string, Promise<PlaceSearchResult[]>>();
  private lastNominatimAt = 0;

  async searchPlaces(
    query: string,
    refLat?: number,
    refLon?: number,
    limit = 6,
    options?: { allowRemote?: boolean },
  ): Promise<PlaceSearchResult[]> {
    const clean = query.trim();
    if (clean.length < 2) return [];

    const parsedCoord = parseCoordinateQuery(clean);
    if (parsedCoord) {
      return [
        {
          id: `coord:${parsedCoord.lat.toFixed(5)}:${parsedCoord.lon.toFixed(5)}`,
          name: `${parsedCoord.lat.toFixed(5)}, ${parsedCoord.lon.toFixed(5)}`,
          subtitle: 'Coordinate sulla mappa',
          kind: 'coordinate',
          lat: parsedCoord.lat,
          lon: parsedCoord.lon,
        },
      ];
    }

    const lower = clean.toLowerCase();
    const queryTokens = lower.split(/\s+/).filter(Boolean);
    const hasStationQuery = queryTokens.some((t) => /^(stazione|staz|fs|ferrovia|ferroviaria|treno)$/i.test(t));

    const localHits: Array<{ place: PlaceSearchResult; score: number }> = [];
    for (const c of LOCAL_CITY_GAZETTEER) {
      const nameL = c.name.toLowerCase();
      const subL = c.subtitle.toLowerCase();
      const haystack = `${nameL} ${subL}`;
      const allTokensMatch = queryTokens.every((t) => haystack.includes(t));
      if (!allTokensMatch && !nameL.includes(lower) && !subL.includes(lower)) continue;

      const isStation = subL.includes('stazione') || nameL.includes('stazione');
      let score = nameL === lower ? 100 : nameL.startsWith(lower) ? 80 : 50;
      if (allTokensMatch) score += 20;
      if (hasStationQuery && isStation) score += 60;
      if (refLat !== undefined && refLon !== undefined) {
        const dKm = haversineDistanceMeters(refLat, refLon, c.lat, c.lon) / 1000;
        score -= Math.min(18, dKm * 0.02);
      }
      localHits.push({
        place: {
          id: `local:${nameL.replace(/\s+/g, '-')}`,
          name: c.name,
          subtitle: c.subtitle,
          kind: isStation ? 'station' : 'city',
          lat: c.lat,
          lon: c.lon,
        },
        score,
      });
    }
    localHits.sort((a, b) => b.score - a.score);
    const localPlaces = localHits.slice(0, limit).map((h) => h.place);

    if (options?.allowRemote === false) {
      return localPlaces;
    }

    const cacheKey = `${lower}|${refLat?.toFixed(1) ?? ''}|${refLon?.toFixed(1) ?? ''}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < 10 * 60_000) {
      return this.mergePlaces(localPlaces, cached.places, limit);
    }

    const inFlight = this.inFlightSearch.get(cacheKey);
    if (inFlight) {
      const remotePlaces = await inFlight;
      return this.mergePlaces(localPlaces, remotePlaces, limit);
    }

    const runPromise = (async (): Promise<PlaceSearchResult[]> => {
      const fetchLimit = Math.max(limit, 10);
      const photonRes = await this.fetchPhotonPlacesDetailed(clean, refLat, refLon, fetchLimit);
      let nominatimHits: PlaceSearchResult[] = [];
      let nominatimFailed = false;
      // Photon-first: only hit Nominatim (strictly rate-limited 1 req/s) when Photon returned < 3 hits
      if (photonRes.places.length < 3) {
        const now = Date.now();
        if (now - this.lastNominatimAt >= 1_050) {
          this.lastNominatimAt = now;
          const nomRes = await this.fetchNominatimPlacesDetailed(clean, refLat, refLon, fetchLimit);
          nominatimHits = nomRes.places;
          nominatimFailed = nomRes.failed;
        }
      }

      const combined = [...photonRes.places, ...nominatimHits];
      const remotePlaces = this.rankAndDedupePlaces(combined, clean, refLat, refLon, fetchLimit * 2);

      // Avoid 10-minute empty cache poisoning when upstream failed / returned 429
      const allFailed = photonRes.failed && (photonRes.places.length >= 3 || nominatimFailed || nominatimHits.length === 0);
      if (!allFailed && (remotePlaces.length > 0 || !photonRes.failed)) {
        if (this.cache.size > 200) {
          const oldest = this.cache.keys().next().value;
          if (oldest) this.cache.delete(oldest);
        }
        this.cache.set(cacheKey, { createdAt: Date.now(), places: remotePlaces });
      }
      return remotePlaces;
    })();

    this.inFlightSearch.set(cacheKey, runPromise);
    try {
      const remotePlaces = await runPromise;
      return this.mergePlaces(localPlaces, remotePlaces, limit);
    } catch {
      return localPlaces;
    } finally {
      this.inFlightSearch.delete(cacheKey);
    }
  }

  private async fetchPhotonPlacesDetailed(
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 10,
  ): Promise<{ places: PlaceSearchResult[]; failed: boolean }> {
    try {
      const places = await this.fetchPhotonPlacesOrThrow(clean, refLat, refLon, limit);
      return { places, failed: false };
    } catch {
      return { places: [], failed: true };
    }
  }

  private async fetchNominatimPlacesDetailed(
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 10,
  ): Promise<{ places: PlaceSearchResult[]; failed: boolean }> {
    try {
      const places = await this.fetchNominatimPlacesOrThrow(clean, refLat, refLon, limit);
      return { places, failed: false };
    } catch {
      return { places: [], failed: true };
    }
  }

  private async fetchPhotonPlacesOrThrow(
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 10,
  ): Promise<PlaceSearchResult[]> {
    return this.fetchPhotonPlaces(clean, refLat, refLon, limit);
  }

  private async fetchNominatimPlacesOrThrow(
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 10,
  ): Promise<PlaceSearchResult[]> {
    try {
      return await this.fetchNominatimPlaces(clean, refLat, refLon, limit);
    } catch (err) {
      throw err;
    }
  }

  private async fetchPhotonPlaces(
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 10,
  ): Promise<PlaceSearchResult[]> {
    try {
      const params = new URLSearchParams({
        q: clean,
        limit: String(limit),
      });
      if (refLat !== undefined && refLon !== undefined) {
        params.set('lat', String(refLat));
        params.set('lon', String(refLon));
        params.set('location_bias_scale', '0.28');
      } else {
        // Gentle Italy bias when client did not pass coordinates, so Italian shops/streets surface first
        params.set('lat', '43.5');
        params.set('lon', '11.5');
        params.set('location_bias_scale', '0.1');
      }
      const res = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'LiveTracking/1.0 (+poi-search)',
        },
        signal: AbortSignal.timeout(2_200),
      });
      if (!res.ok) throw new Error(`Photon HTTP ${res.status}`);
      const payload = (await res.json()) as { features?: PhotonFeature[] };
      const features = Array.isArray(payload?.features) ? payload.features : [];
      const out: PlaceSearchResult[] = [];
      for (const feat of features) {
        const coords = feat.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        const p = feat.properties;
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || !p) continue;
        // Skip duplicate transit nodes already handled natively by local GTFS stop search
        if (
          (p.osm_key === 'highway' && p.osm_value === 'bus_stop') ||
          (p.osm_key === 'public_transport' && p.osm_value === 'platform')
        ) {
          continue;
        }
        const streetWithNumber =
          p.street && p.housenumber ? `${p.street}, ${p.housenumber}` : p.street;
        const primary = p.name?.trim() || streetWithNumber || p.city?.trim() || clean;
        const catLabel = formatOsmCategoryIt(p.osm_key, p.osm_value);
        const addrPart = streetWithNumber && streetWithNumber !== primary ? streetWithNumber : '';
        const cityPart = p.city || p.locality || p.district || '';
        const subtitle = [catLabel, addrPart, cityPart, p.country]
          .filter((part) => Boolean(part) && part !== primary)
          .join(' · ');
        out.push({
          id: `photon:${p.osm_type ?? 'N'}:${p.osm_id ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
          name: primary,
          subtitle: subtitle || undefined,
          kind: classifyOsmKind(p.osm_key, p.osm_value, !p.name && Boolean(streetWithNumber)),
          lat,
          lon,
        });
      }
      return out;
    } catch (err) {
      throw err;
    }
  }

  private async fetchNominatimPlaces(
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 10,
  ): Promise<PlaceSearchResult[]> {
    try {
      const params = new URLSearchParams({
        q: clean,
        format: 'jsonv2',
        limit: String(limit),
        addressdetails: '1',
        dedupe: '1',
        'accept-language': 'it,en',
      });
      if (refLat !== undefined && refLon !== undefined) {
        params.set(
          'viewbox',
          `${(refLon - 0.8).toFixed(3)},${(refLat + 0.6).toFixed(3)},${(refLon + 0.8).toFixed(3)},${(refLat - 0.6).toFixed(3)}`,
        );
      }
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'LiveTracking/1.0 (+transit-search)',
        },
        signal: AbortSignal.timeout(2_500),
      });
      if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
      const raw = (await res.json()) as NominatimHit[];
      if (!Array.isArray(raw)) return [];
      const remotePlaces: PlaceSearchResult[] = [];
      for (const hit of raw) {
        const lat = Number(hit.lat);
        const lon = Number(hit.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const roadName = hit.address?.road || hit.address?.pedestrian;
        const streetWithNumber =
          roadName && hit.address?.house_number
            ? `${roadName}, ${hit.address.house_number}`
            : roadName;
        const primary =
          hit.name?.trim() ||
          streetWithNumber ||
          hit.display_name.split(',')[0]?.trim() ||
          clean;
        const cityPart =
          hit.address?.city ||
          hit.address?.town ||
          hit.address?.village ||
          hit.address?.municipality ||
          '';
        const catLabel = formatOsmCategoryIt(hit.category, hit.type);
        const areaPart =
          streetWithNumber && primary !== streetWithNumber
            ? streetWithNumber
            : hit.address?.neighbourhood || hit.address?.suburb || '';
        const subtitle =
          [catLabel, areaPart, cityPart, hit.address?.country]
            .filter((p) => p && p !== primary)
            .join(' · ') || hit.display_name.split(',').slice(1, 3).join(',').trim();

        remotePlaces.push({
          id: `osm:${hit.place_id}`,
          name: primary,
          subtitle: subtitle || undefined,
          kind: classifyOsmKind(hit.category, hit.type, !hit.name && Boolean(roadName)),
          lat,
          lon,
        });
      }
      return remotePlaces;
    } catch {
      return [];
    }
  }

  private rankAndDedupePlaces(
    places: PlaceSearchResult[],
    clean: string,
    refLat?: number,
    refLon?: number,
    limit = 12,
  ): PlaceSearchResult[] {
    const normStr = (raw: string) =>
      raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

    const normQ = normStr(clean);
    const qTokens = Array.from(new Set(normQ.split(' ').filter(Boolean)));

    const scored = places.map((pl, idx) => {
      const nNorm = normStr(pl.name);
      const subNorm = pl.subtitle ? normStr(pl.subtitle) : '';
      const nameWords = nNorm ? nNorm.split(' ') : [];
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
        } else if (t.length >= 2 && nNorm.includes(t)) {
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

      if (qTokens.length > 0 && totalHits === qTokens.length) {
        score += 90;
      } else if (qTokens.length > 0) {
        score += Math.round((totalHits / qTokens.length) * 35) - 35 * (qTokens.length - totalHits);
      }

      if (nNorm === normQ) score += 60;
      else if (nNorm.startsWith(normQ)) score += 28;
      else if (normQ.length >= 3 && nNorm.includes(normQ)) score += 18;

      if (nameWords.length > 0 && matchedNameWords > 0) {
        score += Math.round(
          (Math.min(nameWords.length, matchedNameWords) / nameWords.length) * 30,
        );
      }

      // Only boost POI when the place's own name matched the query (never let a shop at an address beat the address itself)
      if (pl.kind === 'poi' && nameHits >= 1) {
        score += 10;
      } else if (pl.kind === 'address' && nameHits >= 2) {
        score += 12;
      }

      if (refLat !== undefined && refLon !== undefined) {
        const distKm = haversineDistanceMeters(refLat, refLon, pl.lat, pl.lon) / 1000;
        score -= Math.min(50, distKm * 0.35);
      }
      score -= idx * 0.25;
      return { pl, score };
    });
    scored.sort((a, b) => b.score - a.score);
    const out: PlaceSearchResult[] = [];
    for (const { pl } of scored) {
      const dup = out.some(
        (existing) =>
          existing.name.toLowerCase() === pl.name.toLowerCase() &&
          haversineDistanceMeters(existing.lat, existing.lon, pl.lat, pl.lon) < 160,
      );
      if (dup) continue;
      out.push(pl);
      if (out.length >= limit) break;
    }
    return out;
  }

  async reverseGeocode(lat: number, lon: number, labelOverride?: string): Promise<PlaceSearchResult> {
    const cacheKey = `${lat.toFixed(4)}|${lon.toFixed(4)}`;
    const cached = this.reverseCache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < 15 * 60_000) {
      return labelOverride && labelOverride.trim()
        ? { ...cached.place, name: labelOverride.trim() }
        : cached.place;
    }

    const fallback: PlaceSearchResult = {
      id: `point:${lat.toFixed(5)}:${lon.toFixed(5)}`,
      name: labelOverride?.trim() || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      subtitle: 'Punto selezionato sulla mappa',
      kind: 'point',
      lat,
      lon,
    };

    try {
      const params = new URLSearchParams({
        lat: String(lat),
        lon: String(lon),
        format: 'jsonv2',
        addressdetails: '1',
        'accept-language': 'it,en',
      });
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'LiveTracking/1.0 (+transit-reverse)',
        },
        signal: AbortSignal.timeout(1_800),
      });
      if (!res.ok) return fallback;
      const hit = (await res.json()) as NominatimHit;
      const roadName = hit.address?.road || hit.address?.pedestrian;
      const streetWithNumber =
        roadName && hit.address?.house_number
          ? `${roadName}, ${hit.address.house_number}`
          : roadName;
      const cityPart =
        hit.address?.city ||
        hit.address?.town ||
        hit.address?.village ||
        hit.address?.municipality ||
        '';
      const basePrimary =
        hit.name?.trim() ||
        streetWithNumber ||
        hit.display_name?.split(',')[0]?.trim() ||
        fallback.name;
      const subtitle =
        [
          streetWithNumber && streetWithNumber !== basePrimary ? streetWithNumber : hit.address?.suburb,
          cityPart,
          hit.address?.country,
        ]
          .filter(Boolean)
          .join(', ') || fallback.subtitle;

      const resolvedBase: PlaceSearchResult = {
        id: hit.place_id ? `osm:${hit.place_id}` : fallback.id,
        name: basePrimary,
        subtitle,
        kind: streetWithNumber ? 'address' : 'point',
        lat,
        lon,
      };
      if (this.reverseCache.size > 300) {
        const oldest = this.reverseCache.keys().next().value;
        if (oldest) this.reverseCache.delete(oldest);
      }
      // Never poison reverseCache with a caller-specific labelOverride
      this.reverseCache.set(cacheKey, { createdAt: Date.now(), place: resolvedBase });
      return labelOverride?.trim()
        ? { ...resolvedBase, name: labelOverride.trim() }
        : resolvedBase;
    } catch {
      return fallback;
    }
  }

  searchLiveVehicles(
    store: InMemorySpatialStore,
    query: string,
    refLat?: number,
    refLon?: number,
    limit = 8,
  ): VehicleRecord[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const hits: Array<{ v: VehicleRecord; score: number }> = [];

    store.forEachVehicle((v) => {
      const callL = v.callsign.toLowerCase();
      const routeL = (v.meta?.routeId || '').toLowerCase();
      const opL = (v.meta?.operator || '').toLowerCase();
      const cityL = (v.meta?.city || '').toLowerCase();
      const originL = (v.meta?.origin || '').toLowerCase();
      const destL = (v.meta?.destination || '').toLowerCase();
      const idL = v.id.toLowerCase();

      const hay = `${callL} ${routeL} ${opL} ${cityL} ${originL} ${destL} ${idL}`;
      if (!tokens.every((t) => hay.includes(t))) return;

      let score = 0;
      if (callL === q || routeL === q) score += 120;
      else if (callL.startsWith(q)) score += 80;
      else if (callL.includes(tokens[0])) score += 50;
      else score += 25;

      if (v.type === 'train' || v.type === 'aircraft') score += 10;
      if (refLat !== undefined && refLon !== undefined) {
        const distKm = haversineDistanceMeters(refLat, refLon, v.lat, v.lon) / 1000;
        score -= Math.min(25, distKm * 0.08);
      }

      hits.push({ v, score });
    });

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit).map((h) => h.v);
  }

  private mergePlaces(
    local: PlaceSearchResult[],
    remote: PlaceSearchResult[],
    limit: number,
  ): PlaceSearchResult[] {
    const merged = [...local];
    for (const r of remote) {
      const dup = merged.some(
        (m) =>
          m.name.toLowerCase() === r.name.toLowerCase() &&
          haversineDistanceMeters(m.lat, m.lon, r.lat, r.lon) <
            (m.kind === 'city' ? 2500 : 160),
      );
      if (!dup) merged.push(r);
      if (merged.length >= limit) break;
    }
    return merged.slice(0, limit);
  }
}
