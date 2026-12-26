import type { BoundingBox, EnvironmentPointSummary, EverydayPoiRecord } from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';
import { dedupePois, filterItemsInBounds } from './everydayPoiUtils.js';

interface SensorCommunityMeasurement {
  location?: {
    id?: number;
    latitude?: string | number;
    longitude?: string | number;
    indoor?: number;
    country?: string;
  };
  sensordatavalues?: Array<{
    value?: string | number;
    value_type?: string;
  }>;
  timestamp?: string;
}

const ITALIAN_WEATHER_CITIES: Array<{ id: string; name: string; lat: number; lon: number }> = [
  { id: 'torino', name: 'Torino', lat: 45.0703, lon: 7.6869 },
  { id: 'milano', name: 'Milano', lat: 45.4642, lon: 9.19 },
  { id: 'genova', name: 'Genova', lat: 44.4056, lon: 8.9463 },
  { id: 'verona', name: 'Verona', lat: 45.4384, lon: 10.9916 },
  { id: 'venezia', name: 'Venezia', lat: 45.4408, lon: 12.3155 },
  { id: 'trento', name: 'Trento', lat: 46.0748, lon: 11.1217 },
  { id: 'bologna', name: 'Bologna', lat: 44.4949, lon: 11.3426 },
  { id: 'firenze', name: 'Firenze', lat: 43.7696, lon: 11.2558 },
  { id: 'perugia', name: 'Perugia', lat: 43.1107, lon: 12.3908 },
  { id: 'roma', name: 'Roma', lat: 41.9028, lon: 12.4964 },
  { id: 'napoli', name: 'Napoli', lat: 40.8518, lon: 14.2681 },
  { id: 'bari', name: 'Bari', lat: 41.1171, lon: 16.8719 },
  { id: 'reggio', name: 'Reggio Calabria', lat: 38.1113, lon: 15.6473 },
  { id: 'palermo', name: 'Palermo', lat: 38.1157, lon: 13.3615 },
  { id: 'catania', name: 'Catania', lat: 37.5079, lon: 15.083 },
  { id: 'cagliari', name: 'Cagliari', lat: 39.2238, lon: 9.1217 },
];

const SENSOR_COMMUNITY_IT_URL =
  'https://data.sensor.community/airrohr/v1/filter/country=IT';
const ARPA_TORINO_SMOG_URL =
  'https://www.arpa.piemonte.it/rischi_naturali/widget/qaria/001272/index.json';
const SENSOR_CACHE_TTL_MS = 10 * 60_000;
const WEATHER_GRID_TTL_MS = 15 * 60_000;
const POINT_ENV_CACHE_TTL_MS = 15 * 60_000;

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function describeWmoWeatherCode(code: number | null): string {
  if (code === null) return 'Meteo';
  if (code === 0) return 'Sereno';
  if (code === 1 || code === 2) return 'Poco nuvoloso';
  if (code === 3) return 'Nuvoloso';
  if (code === 45 || code === 48) return 'Nebbia';
  if (code >= 51 && code <= 57) return 'Pioviggine';
  if (code >= 61 && code <= 67) return 'Pioggia';
  if (code >= 71 && code <= 77) return 'Neve';
  if (code >= 80 && code <= 82) return 'Rovesci';
  if (code >= 95) return 'Temporale';
  return 'Variabile';
}

function describeEuropeanAqi(aqi: number | null): string {
  if (aqi === null) return 'N/D';
  if (aqi <= 20) return 'Ottima';
  if (aqi <= 40) return 'Buona';
  if (aqi <= 60) return 'Discreta';
  if (aqi <= 80) return 'Scarsa';
  if (aqi <= 100) return 'Scadente';
  return 'Pessima';
}

/**
 * Group raw Sensor.Community measurements by location.id into map-ready air quality pins.
 */
export function aggregateSensorCommunityReadings(
  raw: SensorCommunityMeasurement[],
): EverydayPoiRecord[] {
  const byLoc = new Map<
    number,
    {
      lat: number;
      lon: number;
      pm25: number | null;
      pm10: number | null;
      temp: number | null;
      humidity: number | null;
      timestamp?: string;
    }
  >();

  for (const row of raw) {
    if (row.location?.indoor === 1) continue;
    const id = row.location?.id;
    const lat = toNum(row.location?.latitude);
    const lon = toNum(row.location?.longitude);
    if (!id || lat === null || lon === null) continue;

    const entry = byLoc.get(id) ?? {
      lat,
      lon,
      pm25: null,
      pm10: null,
      temp: null,
      humidity: null,
      timestamp: row.timestamp,
    };

    for (const sv of row.sensordatavalues ?? []) {
      const val = toNum(sv.value);
      if (val === null) continue;
      if (sv.value_type === 'P2' && val >= 0 && val < 900) entry.pm25 = val;
      if (sv.value_type === 'P1' && val >= 0 && val < 900) entry.pm10 = val;
      if (sv.value_type === 'temperature' && val > -40 && val < 65) entry.temp = val;
      if (sv.value_type === 'humidity' && val >= 0 && val <= 100) entry.humidity = val;
    }

    byLoc.set(id, entry);
  }

  const out: EverydayPoiRecord[] = [];
  for (const [id, st] of byLoc.entries()) {
    if (st.pm25 === null && st.pm10 === null && st.temp === null) continue;
    const pm10 = st.pm10;
    const pm25 = st.pm25;
    let status: 'ok' | 'warn' | 'critical' | 'neutral' = 'neutral';
    if (pm25 !== null || pm10 !== null) {
      if ((pm25 !== null && pm25 > 35) || (pm10 !== null && pm10 > 50)) {
        status = 'critical';
      } else if ((pm25 !== null && pm25 > 15) || (pm10 !== null && pm10 > 25)) {
        status = 'warn';
      } else {
        status = 'ok';
      }
    }
    const badge =
      pm25 !== null
        ? `PM2.5 ${Math.round(pm25)}`
        : pm10 !== null
          ? `PM10 ${Math.round(pm10)}`
          : `${Math.round(st.temp!)}°`;

    const parts: string[] = [];
    if (pm25 !== null) parts.push(`PM2.5 ${pm25.toFixed(1)} µg/m³`);
    if (pm10 !== null) parts.push(`PM10 ${pm10.toFixed(1)} µg/m³`);
    if (st.temp !== null) parts.push(`${st.temp.toFixed(1)}°C`);

    out.push({
      id: `air:sc:${id}`,
      layer: 'air',
      category: 'air',
      title: `Sensore Aria #${id}`,
      subtitle: parts.join(' · '),
      lat: st.lat,
      lon: st.lon,
      source: 'Sensor.Community (ODbL)',
      status,
      badge,
      updatedAt: st.timestamp,
      metrics: {
        pm25,
        pm10,
        temperatureC: st.temp,
        humidityPct: st.humidity,
      },
    });
  }
  return out;
}

/**
 * Provides air quality IoT sensors (Sensor.Community) + live Weather/AQI city pins + point weather/pollen/anti-smog.
 */
export class AirQualityWeatherService {
  private sensorCache: EverydayPoiRecord[] = [];
  private sensorFetchedAt = 0;
  private sensorPending: Promise<EverydayPoiRecord[]> | null = null;

  private weatherCitiesCache: EverydayPoiRecord[] = [];
  private weatherCitiesFetchedAt = 0;
  private weatherCitiesPending: Promise<EverydayPoiRecord[]> | null = null;

  private readonly pointCache = new Map<string, { expiresAt: number; data: EnvironmentPointSummary }>();
  private arpaTorinoCache: {
    expiresAt: number;
    data: EnvironmentPointSummary['antiSmog'] | null;
  } = { expiresAt: 0, data: null };

  private async ensureSensorsLoaded(): Promise<EverydayPoiRecord[]> {
    if (Date.now() - this.sensorFetchedAt < SENSOR_CACHE_TTL_MS && this.sensorCache.length > 0) {
      return this.sensorCache;
    }
    if (this.sensorPending) return this.sensorPending;

    this.sensorPending = (async () => {
      try {
        const res = await fetch(SENSOR_COMMUNITY_IT_URL, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) return this.sensorCache;
        const json = (await res.json()) as SensorCommunityMeasurement[];
        if (Array.isArray(json)) {
          this.sensorCache = aggregateSensorCommunityReadings(json);
          this.sensorFetchedAt = Date.now();
        }
      } catch {
        // Keep stale cache
      } finally {
        this.sensorPending = null;
      }
      return this.sensorCache;
    })();

    return this.sensorPending;
  }

  private async ensureWeatherCitiesLoaded(): Promise<EverydayPoiRecord[]> {
    if (
      Date.now() - this.weatherCitiesFetchedAt < WEATHER_GRID_TTL_MS &&
      this.weatherCitiesCache.length > 0
    ) {
      return this.weatherCitiesCache;
    }
    if (this.weatherCitiesPending) return this.weatherCitiesPending;

    this.weatherCitiesPending = (async () => {
      try {
        const lats = ITALIAN_WEATHER_CITIES.map((c) => c.lat.toFixed(4)).join(',');
        const lons = ITALIAN_WEATHER_CITIES.map((c) => c.lon.toFixed(4)).join(',');
        const wUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
        const aUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}&current=european_aqi,pm2_5,pm10&timezone=auto`;

        const [wRes, aRes] = await Promise.all([
          fetch(wUrl, { signal: AbortSignal.timeout(4000) }).catch(() => null),
          fetch(aUrl, { signal: AbortSignal.timeout(4000) }).catch(() => null),
        ]);

        const wArr = wRes && wRes.ok ? ((await wRes.json()) as Array<{ current?: Record<string, unknown> }>) : [];
        const aArr = aRes && aRes.ok ? ((await aRes.json()) as Array<{ current?: Record<string, unknown> }>) : [];

        const pins: EverydayPoiRecord[] = [];
        for (let i = 0; i < ITALIAN_WEATHER_CITIES.length; i += 1) {
          const city = ITALIAN_WEATHER_CITIES[i];
          const wc = wArr[i]?.current ?? {};
          const ac = aArr[i]?.current ?? {};
          const temp = toNum(wc.temperature_2m);
          const wind = toNum(wc.wind_speed_10m);
          const hum = toNum(wc.relative_humidity_2m);
          const wLabel = describeWmoWeatherCode(toNum(wc.weather_code));
          const aqi = toNum(ac.european_aqi);
          const pm25 = toNum(ac.pm2_5);
          const pm10 = toNum(ac.pm10);
          if (temp === null && aqi === null) continue;

          const status: 'ok' | 'warn' | 'critical' =
            aqi !== null && aqi > 80 ? 'critical' : aqi !== null && aqi > 40 ? 'warn' : 'ok';
          const badgeParts: string[] = [];
          if (temp !== null) badgeParts.push(`${Math.round(temp)}°`);
          if (aqi !== null) badgeParts.push(`AQI ${Math.round(aqi)}`);

          pins.push({
            id: `air:meteo:${city.id}`,
            layer: 'air',
            category: 'air',
            title: `Meteo & Aria · ${city.name}`,
            subtitle: `${wLabel}${aqi !== null ? ` · Aria ${describeEuropeanAqi(aqi)}` : ''}`,
            lat: city.lat,
            lon: city.lon,
            source: 'Open-Meteo Weather & CAMS',
            status,
            badge: badgeParts.join(' · ') || wLabel,
            updatedAt: new Date().toISOString(),
            metrics: {
              temperatureC: temp,
              humidityPct: hum,
              windKmh: wind,
              europeanAqi: aqi,
              pm25,
              pm10,
            },
          });
        }
        if (pins.length > 0) {
          this.weatherCitiesCache = pins;
          this.weatherCitiesFetchedAt = Date.now();
        }
      } catch {
        // Keep stale cache
      } finally {
        this.weatherCitiesPending = null;
      }
      return this.weatherCitiesCache;
    })();

    return this.weatherCitiesPending;
  }

  async getInBounds(bounds: BoundingBox, limit = 140): Promise<EverydayPoiRecord[]> {
    const intersectsItaly =
      bounds.maxLat >= 35.0 &&
      bounds.minLat <= 47.6 &&
      bounds.maxLon >= 6.0 &&
      bounds.minLon <= 19.2;
    const [weatherPins, sensorPins] = await Promise.all([
      this.ensureWeatherCitiesLoaded(),
      intersectsItaly ? this.ensureSensorsLoaded() : Promise.resolve([] as EverydayPoiRecord[]),
    ]);
    let inWeather = filterItemsInBounds(weatherPins, bounds, Math.min(30, limit));

    // If user is zoomed into a province with neither weather city pin nor local sensors, synthesize a center point reading
    const inSensors = filterItemsInBounds(sensorPins, bounds, limit);
    if (inWeather.length === 0 && inSensors.length === 0) {
      const cLat = (bounds.minLat + bounds.maxLat) / 2;
      const cLon = (bounds.minLon + bounds.maxLon) / 2;
      const point = await this.getPointSummary(cLat, cLon);
      if (point.weather || point.airQuality) {
        const temp = point.weather?.tempC ?? null;
        const aqi = point.airQuality?.europeanAqi ?? null;
        const badgeParts: string[] = [];
        if (temp !== null) badgeParts.push(`${Math.round(temp)}°`);
        if (aqi !== null) badgeParts.push(`AQI ${Math.round(aqi)}`);
        inWeather = [
          {
            id: `air:center:${cLat.toFixed(2)}:${cLon.toFixed(2)}`,
            layer: 'air',
            category: 'air',
            title: 'Meteo & Aria zona',
            subtitle: `${point.weather?.label ?? 'Meteo'}${point.airQuality ? ` · Aria ${point.airQuality.aqiLabel}` : ''}`,
            lat: cLat,
            lon: cLon,
            source: 'Open-Meteo Weather & CAMS',
            status: aqi !== null && aqi > 80 ? 'critical' : aqi !== null && aqi > 40 ? 'warn' : 'ok',
            badge: badgeParts.join(' · ') || 'Meteo',
            updatedAt: point.updatedAt,
            metrics: {
              temperatureC: temp,
              humidityPct: point.weather?.humidityPct ?? null,
              windKmh: point.weather?.windKmh ?? null,
              europeanAqi: aqi,
              pm25: point.airQuality?.pm25 ?? null,
              pm10: point.airQuality?.pm10 ?? null,
            },
          },
        ];
      }
    }

    return dedupePois([...inWeather, ...inSensors]).slice(0, limit);
  }

  private async getArpaTorinoAntiSmog(lat: number, lon: number): Promise<EnvironmentPointSummary['antiSmog'] | undefined> {
    if (lat < 44.85 || lat > 45.28 || lon < 7.4 || lon > 7.95) {
      return undefined;
    }
    if (this.arpaTorinoCache.data && Date.now() < this.arpaTorinoCache.expiresAt) {
      return this.arpaTorinoCache.data;
    }
    try {
      const res = await fetch(ARPA_TORINO_SMOG_URL, { signal: AbortSignal.timeout(4500) });
      if (!res.ok) return this.arpaTorinoCache.data ?? undefined;
      const json = (await res.json()) as {
        nome_comune?: string;
        livello_day_0?: string;
        colore_livello_day_0?: string;
        data_day_0?: string;
        messaggio?: string;
      };
      const rawColor = (json.colore_livello_day_0 || '').toLowerCase();
      const color =
        rawColor === 'verde'
          ? 'verde'
          : rawColor === 'giallo'
            ? 'giallo'
            : rawColor === 'arancio'
              ? 'arancio'
              : rawColor === 'rosso'
                ? 'rosso'
                : 'unknown';
      const parsed: EnvironmentPointSummary['antiSmog'] = {
        level: json.livello_day_0 ?? '0',
        color,
        validity: json.data_day_0,
        city: json.nome_comune || 'Torino',
        note: json.messaggio,
        source: 'ARPA Piemonte',
      };
      this.arpaTorinoCache = { expiresAt: Date.now() + 30 * 60_000, data: parsed };
      return parsed;
    } catch {
      return this.arpaTorinoCache.data ?? undefined;
    }
  }

  async getPointSummary(lat: number, lon: number): Promise<EnvironmentPointSummary> {
    const key = `${(Math.round(lat * 20) / 20).toFixed(2)}:${(Math.round(lon * 20) / 20).toFixed(2)}`;
    const cached = this.pointCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m' +
      '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max&timezone=auto&forecast_days=1';
    const aqUrl =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      '&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone,alder_pollen,birch_pollen,grass_pollen,olive_pollen,ragweed_pollen&timezone=auto';

    const isItalyPoint = lat >= 35.0 && lat <= 47.6 && lon >= 6.0 && lon <= 19.2;
    const [weatherRes, aqRes, antiSmog, sensors] = await Promise.all([
      fetch(forecastUrl, { signal: AbortSignal.timeout(4500) }).catch(() => null),
      fetch(aqUrl, { signal: AbortSignal.timeout(4500) }).catch(() => null),
      this.getArpaTorinoAntiSmog(lat, lon),
      isItalyPoint ? this.ensureSensorsLoaded() : Promise.resolve([] as EverydayPoiRecord[]),
    ]);

    const summary: EnvironmentPointSummary = {
      lat,
      lon,
      updatedAt: new Date().toISOString(),
      antiSmog,
    };

    if (weatherRes && weatherRes.ok) {
      let w: { current?: Record<string, unknown>; daily?: Record<string, unknown[]> } | null = null;
      try {
        w = (await weatherRes.json()) as {
          current?: Record<string, unknown>;
          daily?: Record<string, unknown[]>;
        };
      } catch {
        w = null;
      }
      if (w) {
        const c = w.current ?? {};
        const d = w.daily ?? {};
        const wCode = toNum(c.weather_code);
        summary.weather = {
          tempC: toNum(c.temperature_2m),
          apparentTempC: toNum(c.apparent_temperature),
          humidityPct: toNum(c.relative_humidity_2m),
          windKmh: toNum(c.wind_speed_10m),
          precipMm: toNum(c.precipitation),
          weatherCode: wCode,
          label: describeWmoWeatherCode(wCode),
          forecastMaxC: toNum(d.temperature_2m_max?.[0]),
          forecastMinC: toNum(d.temperature_2m_min?.[0]),
          precipProbMaxPct: toNum(d.precipitation_probability_max?.[0]),
          uvIndexMax: toNum(d.uv_index_max?.[0]),
          source: 'Open-Meteo (CC BY 4.0)',
        };
      }
    }

    if (aqRes && aqRes.ok) {
      let a: { current?: Record<string, unknown> } | null = null;
      try {
        a = (await aqRes.json()) as { current?: Record<string, unknown> };
      } catch {
        a = null;
      }
      if (a) {
        const c = a.current ?? {};
        const eAqi = toNum(c.european_aqi);
        summary.airQuality = {
          europeanAqi: eAqi,
          aqiLabel: describeEuropeanAqi(eAqi),
          pm25: toNum(c.pm2_5),
          pm10: toNum(c.pm10),
          no2: toNum(c.nitrogen_dioxide),
          o3: toNum(c.ozone),
          source: 'Open-Meteo CAMS (CC BY 4.0)',
        };

        const grass = toNum(c.grass_pollen);
        const birch = toNum(c.birch_pollen);
        const olive = toNum(c.olive_pollen);
        const ragweed = toNum(c.ragweed_pollen);
        const alder = toNum(c.alder_pollen);
      const maxPollen = Math.max(grass ?? 0, birch ?? 0, olive ?? 0, ragweed ?? 0, alder ?? 0);
      const summaryLabel =
        maxPollen >= 50 ? 'Alto' : maxPollen >= 15 ? 'Moderato' : maxPollen > 0 ? 'Basso' : 'Assente';

        summary.pollen = {
          grass,
          birch,
          olive,
          ragweed,
          alder,
          summaryLabel,
          source: 'Open-Meteo Pollen',
        };
      }
    }

    let nearest: EverydayPoiRecord | undefined;
    let bestDist = 15_000;
    for (const s of sensors) {
      const dist = haversineDistanceMeters(lat, lon, s.lat, s.lon);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = s;
      }
    }
    if (nearest) {
      summary.nearestAirSensor = nearest;
    }

    if (summary.weather || summary.airQuality) {
      this.pointCache.set(key, { expiresAt: Date.now() + POINT_ENV_CACHE_TTL_MS, data: summary });
      if (this.pointCache.size > 160) {
        const oldest = this.pointCache.keys().next().value;
        if (oldest !== undefined) this.pointCache.delete(oldest);
      }
    }

    return summary;
  }
}
