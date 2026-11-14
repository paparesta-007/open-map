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
  { name: 'Milano', subtitle: 'Lombardia, Italia', lat: 45.4642, lon: 9.19 },
  { name: 'Milano Centrale', subtitle: 'Stazione FS, Milano', lat: 45.4859, lon: 9.2043 },
  { name: 'Roma', subtitle: 'Lazio, Italia', lat: 41.9028, lon: 12.4964 },
  { name: 'Roma Termini', subtitle: 'Stazione FS, Roma', lat: 41.9009, lon: 12.502 },
  { name: 'Napoli', subtitle: 'Campania, Italia', lat: 40.8518, lon: 14.2681 },
  { name: 'Napoli Centrale', subtitle: 'Stazione FS, Napoli', lat: 40.8528, lon: 14.2725 },
  { name: 'Genova', subtitle: 'Liguria, Italia', lat: 44.4056, lon: 8.9463 },
  { name: 'Bologna', subtitle: 'Emilia-Romagna, Italia', lat: 44.4949, lon: 11.3426 },
  { name: 'Firenze', subtitle: 'Toscana, Italia', lat: 43.7696, lon: 11.2558 },
  { name: 'Venezia', subtitle: 'Veneto, Italia', lat: 45.4408, lon: 12.3155 },
  { name: 'Verona', subtitle: 'Veneto, Italia', lat: 45.4384, lon: 10.9916 },
  { name: 'Padova', subtitle: 'Veneto, Italia', lat: 45.4064, lon: 11.8768 },
  { name: 'Bari', subtitle: 'Puglia, Italia', lat: 41.1171, lon: 16.8719 },
  { name: 'Palermo', subtitle: 'Sicilia, Italia', lat: 38.1157, lon: 13.3615 },
  { name: 'Catania', subtitle: 'Sicilia, Italia', lat: 37.5079, lon: 15.083 },
  { name: 'Cagliari', subtitle: 'Sardegna, Italia', lat: 39.2238, lon: 9.1217 },
  { name: 'Brescia', subtitle: 'Lombardia, Italia', lat: 45.5416, lon: 10.2118 },
  { name: 'Bergamo', subtitle: 'Lombardia, Italia', lat: 45.6983, lon: 9.6773 },
  { name: 'Parma', subtitle: 'Emilia-Romagna, Italia', lat: 44.8015, lon: 10.3279 },
  { name: 'Modena', subtitle: 'Emilia-Romagna, Italia', lat: 44.6471, lon: 10.9252 },
  { name: 'Trieste', subtitle: 'Friuli-Venezia Giulia, Italia', lat: 45.6495, lon: 13.7768 },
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

    const localHits: Array<{ place: PlaceSearchResult; score: number }> = [];
    for (const c of LOCAL_CITY_GAZETTEER) {
      const nameL = c.name.toLowerCase();
      if (!nameL.includes(lower) && !c.subtitle.toLowerCase().includes(lower)) continue;
      let score = nameL === lower ? 100 : nameL.startsWith(lower) ? 80 : 50;
      if (refLat !== undefined && refLon !== undefined) {
        const dKm = haversineDistanceMeters(refLat, refLon, c.lat, c.lon) / 1000;
        score -= Math.min(18, dKm * 0.02);
      }
      localHits.push({
        place: {
          id: `local:${nameL.replace(/\s+/g, '-')}`,
          name: c.name,
          subtitle: c.subtitle,
          kind: c.subtitle.includes('Stazione') ? 'station' : 'city',
          lat: c.lat,
          lon: c.lon,
        },
        score,
      });
    }
    localHits.sort((a, b) => b.score - a.score);
    const localPlaces = localHits.slice(0, limit).map((h) => h.place);

    if (options?.allowRemote === false || (localPlaces.length >= 3 && clean.length <= 3)) {
      return localPlaces;
    }

    const cacheKey = `${lower}|${refLat?.toFixed(1) ?? ''}|${refLon?.toFixed(1) ?? ''}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < 10 * 60_000) {
      return this.mergePlaces(localPlaces, cached.places, limit);
    }

    try {
      const params = new URLSearchParams({
        q: clean,
        format: 'jsonv2',
        limit: String(Math.max(limit, 8)),
        addressdetails: '1',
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
        signal: AbortSignal.timeout(2_600),
      });
      if (!res.ok) return localPlaces;
      const raw = (await res.json()) as NominatimHit[];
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
        const areaPart =
          streetWithNumber && primary !== streetWithNumber
            ? streetWithNumber
            : hit.address?.neighbourhood || hit.address?.suburb || '';
        const subtitle =
          [areaPart, cityPart, hit.address?.country]
            .filter((p) => p && p !== primary)
            .join(', ') || hit.display_name.split(',').slice(1, 3).join(',').trim();

        remotePlaces.push({
          id: `osm:${hit.place_id}`,
          name: primary,
          subtitle: subtitle || undefined,
          kind:
            hit.category === 'highway' || Boolean(roadName)
              ? 'address'
              : hit.category === 'place' && !hit.address?.road
                ? 'city'
                : 'poi',
          lat,
          lon,
        });
      }

      if (this.cache.size > 200) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      this.cache.set(cacheKey, { createdAt: Date.now(), places: remotePlaces });
      return this.mergePlaces(localPlaces, remotePlaces, limit);
    } catch {
      return localPlaces;
    }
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
      const primary =
        labelOverride?.trim() ||
        hit.name?.trim() ||
        streetWithNumber ||
        hit.display_name?.split(',')[0]?.trim() ||
        fallback.name;
      const subtitle =
        [
          streetWithNumber && streetWithNumber !== primary ? streetWithNumber : hit.address?.suburb,
          cityPart,
          hit.address?.country,
        ]
          .filter(Boolean)
          .join(', ') || fallback.subtitle;

      const resolved: PlaceSearchResult = {
        id: hit.place_id ? `osm:${hit.place_id}` : fallback.id,
        name: primary,
        subtitle,
        kind: streetWithNumber ? 'address' : 'point',
        lat,
        lon,
      };
      if (this.reverseCache.size > 300) {
        const oldest = this.reverseCache.keys().next().value;
        if (oldest) this.reverseCache.delete(oldest);
      }
      this.reverseCache.set(cacheKey, { createdAt: Date.now(), place: resolved });
      return resolved;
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

    for (const v of store.queryBBox({ minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 }, undefined, 100_000)) {
      const callL = v.callsign.toLowerCase();
      const routeL = (v.meta?.routeId || '').toLowerCase();
      const opL = (v.meta?.operator || '').toLowerCase();
      const cityL = (v.meta?.city || '').toLowerCase();
      const originL = (v.meta?.origin || '').toLowerCase();
      const destL = (v.meta?.destination || '').toLowerCase();
      const idL = v.id.toLowerCase();

      const hay = `${callL} ${routeL} ${opL} ${cityL} ${originL} ${destL} ${idL}`;
      if (!tokens.every((t) => hay.includes(t))) continue;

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
    }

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
          haversineDistanceMeters(m.lat, m.lon, r.lat, r.lon) < 2500,
      );
      if (!dup) merged.push(r);
      if (merged.length >= limit) break;
    }
    return merged.slice(0, limit);
  }
}
