import type {
  AirportBoardResponse,
  AirportPin,
  BoundingBox,
  EnvironmentPointSummary,
  EverydayEssentialsSubfilter,
  EverydayLayerKey,
  EverydayOverlayResponse,
  FuelStationsResponse,
  LineTimetableResponse,
  MapStopPin,
  MicromobilityResponse,
  NearbyHubResponse,
  ParkingsResponse,
  PlaceSearchResult,
  StopArrivalsResponse,
  TripModeFilter,
  TripPlanResponse,
  TripSortMode,
  UnifiedSearchResponse,
  VehicleRecord,
  VehicleRouteDetails,
  VehicleType,
  WebcamRecord,
} from '../types';

export const PRODUCTION_API_BASE = 'https://api.margined.it';

export interface LiveStreamSubscription {
  bbox: BoundingBox;
  altitude: number;
  filters: VehicleType[];
  search?: string;
  delta?: boolean;
}

export function buildWsUrlFromHttp(httpBase: string): string {
  const trimmed = httpBase.replace(/\/+$/, '');
  if (!trimmed) return 'wss://api.margined.it/ws';
  return `${trimmed.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:')}/ws`;
}

export function buildSubscribePayload(sub: LiveStreamSubscription): string {
  return JSON.stringify({
    type: 'subscribe',
    bbox: sub.bbox,
    altitude: sub.altitude,
    filters: sub.filters,
    search: sub.search ?? '',
    delta: sub.delta ?? true,
  });
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, signal ? { signal } : undefined);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface StopsBBoxResult {
  stops: MapStopPin[];
  partial?: boolean;
  truncated?: boolean;
}

export function createLiveTrackingClient(getBaseUrl: () => string) {
  const base = () => getBaseUrl().replace(/\/+$/, '');

  return {
    getWsUrl: () => buildWsUrlFromHttp(base()),

    prewarmViewport: (lat: number, lon: number, signal?: AbortSignal) =>
      fetch(`${base()}/api/prewarm?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`, { signal }).catch(
        () => undefined,
      ),

    getStopsInBounds: async (
      bbox: BoundingBox,
      onlyTrainStations = false,
      signal?: AbortSignal,
    ): Promise<StopsBBoxResult> => {
      const snapDown = (v: number) => Math.floor(v * 100) / 100;
      const snapUp = (v: number) => Math.ceil(v * 100) / 100;
      const params = new URLSearchParams({
        minLat: snapDown(bbox.minLat).toFixed(2),
        maxLat: snapUp(bbox.maxLat).toFixed(2),
        minLon: snapDown(bbox.minLon).toFixed(2),
        maxLon: snapUp(bbox.maxLon).toFixed(2),
      });
      if (onlyTrainStations) params.set('onlyTrainStations', 'true');
      const data = await fetchJson<{ stops?: MapStopPin[]; partial?: boolean; truncated?: boolean }>(
        `${base()}/api/stops/bbox?${params.toString()}`,
        signal,
      );
      return {
        stops: data.stops ?? [],
        partial: data.partial,
        truncated: data.truncated,
      };
    },

    getNearbyStop: async (
      lat: number,
      lon: number,
      radiusMeters = 55,
      opts?: { name?: string; preferType?: VehicleType },
    ): Promise<MapStopPin | null> => {
      try {
        const params = new URLSearchParams({
          lat: String(lat),
          lon: String(lon),
          radius: String(radiusMeters),
        });
        if (opts?.name) params.set('name', opts.name);
        if (opts?.preferType) params.set('preferType', opts.preferType);
        return await fetchJson<MapStopPin>(`${base()}/api/stops/nearby?${params.toString()}`);
      } catch {
        return null;
      }
    },

    getStopArrivals: (
      stopId: string,
      opts?: {
        feedId?: string;
        lat?: number;
        lon?: number;
        name?: string;
        includeSiblings?: boolean;
      },
      signal?: AbortSignal,
    ): Promise<StopArrivalsResponse> => {
      const params = new URLSearchParams();
      if (opts?.feedId) params.set('feedId', opts.feedId);
      if (opts?.lat !== undefined) params.set('lat', String(opts.lat));
      if (opts?.lon !== undefined) params.set('lon', String(opts.lon));
      if (opts?.name) params.set('name', opts.name);
      if (opts?.includeSiblings !== undefined) {
        params.set('includeSiblings', String(opts.includeSiblings));
      }
      return fetchJson<StopArrivalsResponse>(
        `${base()}/api/stops/${encodeURIComponent(stopId)}/arrivals?${params.toString()}`,
        signal,
      );
    },

    getVehicleRoute: (vehicleId: string, signal?: AbortSignal): Promise<VehicleRouteDetails> =>
      fetchJson<VehicleRouteDetails>(
        `${base()}/api/vehicles/${encodeURIComponent(vehicleId)}/route`,
        signal,
      ),

    getTripStatus: (
      paramsObj: Record<string, string | number | boolean | undefined>,
      signal?: AbortSignal,
    ): Promise<{ vehicle: VehicleRecord; route: VehicleRouteDetails }> => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(paramsObj)) {
        if (v !== undefined && v !== '') params.set(k, String(v));
      }
      return fetchJson<{ vehicle: VehicleRecord; route: VehicleRouteDetails }>(
        `${base()}/api/trips/status?${params.toString()}`,
        signal,
      );
    },

    getLineShape: async (feedId: string, line: string): Promise<Array<[number, number]>> => {
      try {
        const params = new URLSearchParams({ feedId, line });
        const json = await fetchJson<{ shape?: Array<[number, number]> }>(
          `${base()}/api/lines/shape?${params.toString()}`,
        );
        return json.shape ?? [];
      } catch {
        return [];
      }
    },

    getLineTimetable: (
      paramsObj: {
        feedId: string;
        line: string;
        stopId?: string;
        stopName?: string;
        lat?: number;
        lon?: number;
      },
      signal?: AbortSignal,
    ): Promise<LineTimetableResponse> => {
      const params = new URLSearchParams({
        feedId: paramsObj.feedId,
        line: paramsObj.line,
      });
      if (paramsObj.stopId) params.set('stopId', paramsObj.stopId);
      if (paramsObj.stopName) params.set('stopName', paramsObj.stopName);
      if (paramsObj.lat !== undefined) params.set('lat', String(paramsObj.lat));
      if (paramsObj.lon !== undefined) params.set('lon', String(paramsObj.lon));
      return fetchJson<LineTimetableResponse>(
        `${base()}/api/lines/timetable?${params.toString()}`,
        signal,
      );
    },

    searchUnified: (
      query: string,
      opts?: { lat?: number; lon?: number; limit?: number; remotePlaces?: boolean },
      signal?: AbortSignal,
    ): Promise<UnifiedSearchResponse> => {
      const params = new URLSearchParams({
        q: query,
        limit: String(opts?.limit ?? 8),
      });
      if (opts?.lat !== undefined && opts?.lon !== undefined) {
        params.set('lat', String(opts.lat));
        params.set('lon', String(opts.lon));
      }
      if (opts?.remotePlaces === false) params.set('remotePlaces', 'false');
      return fetchJson<UnifiedSearchResponse>(`${base()}/api/search?${params.toString()}`, signal);
    },

    reverseGeocode: async (
      lat: number,
      lon: number,
      name?: string,
      signal?: AbortSignal,
    ): Promise<PlaceSearchResult | null> => {
      const params = new URLSearchParams({ lat: String(lat), lon: String(lon) });
      if (name) params.set('name', name);
      const res = await fetchJson<{ place?: PlaceSearchResult | null }>(
        `${base()}/api/reverse?${params.toString()}`,
        signal,
      );
      return res.place ?? null;
    },

    planTrip: (
      opts: {
        fromLat: number;
        fromLon: number;
        fromName?: string;
        toLat: number;
        toLon: number;
        toName?: string;
        departureMs?: number;
        arriveByMs?: number;
        sort?: TripSortMode;
        mode?: TripModeFilter;
      },
      signal?: AbortSignal,
    ): Promise<TripPlanResponse> => {
      const params = new URLSearchParams({
        fromLat: String(opts.fromLat),
        fromLon: String(opts.fromLon),
        toLat: String(opts.toLat),
        toLon: String(opts.toLon),
      });
      if (opts.fromName) params.set('fromName', opts.fromName);
      if (opts.toName) params.set('toName', opts.toName);
      if (opts.departureMs !== undefined) params.set('departureMs', String(opts.departureMs));
      if (opts.arriveByMs !== undefined) params.set('arriveByMs', String(opts.arriveByMs));
      if (opts.sort) params.set('sort', opts.sort);
      if (opts.mode) params.set('mode', opts.mode);
      return fetchJson<TripPlanResponse>(`${base()}/api/plan?${params.toString()}`, signal);
    },

    getNearbyHub: (
      lat: number,
      lon: number,
      radius = 850,
      signal?: AbortSignal,
      fuelType?: string,
    ): Promise<NearbyHubResponse> =>
      fetchJson<NearbyHubResponse>(
        `${base()}/api/nearby?lat=${lat}&lon=${lon}&radius=${radius}${fuelType ? `&fuelType=${encodeURIComponent(fuelType)}` : ''}`,
        signal,
      ),

    getAirportsInBounds: async (
      bbox: BoundingBox,
      signal?: AbortSignal,
    ): Promise<AirportPin[]> => {
      const params = new URLSearchParams({
        minLat: String(bbox.minLat),
        maxLat: String(bbox.maxLat),
        minLon: String(bbox.minLon),
        maxLon: String(bbox.maxLon),
      });
      const res = await fetchJson<{ airports?: AirportPin[] }>(
        `${base()}/api/airports/bbox?${params.toString()}`,
        signal,
      );
      return res.airports ?? [];
    },

    getAirportBoard: (code: string, signal?: AbortSignal): Promise<AirportBoardResponse> =>
      fetchJson<AirportBoardResponse>(
        `${base()}/api/airports/${encodeURIComponent(code)}/board`,
        signal,
      ),

    getParkingsInBounds: (
      bbox: BoundingBox,
      max = 220,
      signal?: AbortSignal,
    ): Promise<ParkingsResponse> => {
      const params = new URLSearchParams({
        minLat: bbox.minLat.toFixed(2),
        maxLat: bbox.maxLat.toFixed(2),
        minLon: bbox.minLon.toFixed(2),
        maxLon: bbox.maxLon.toFixed(2),
        max: String(max),
      });
      return fetchJson<ParkingsResponse>(
        `${base()}/api/parkings/bbox?${params.toString()}`,
        signal,
      );
    },

    getFuelInBounds: (
      bbox: BoundingBox,
      opts?: { fuelType?: string; selfOnly?: boolean; max?: number },
      signal?: AbortSignal,
    ): Promise<FuelStationsResponse> => {
      const params = new URLSearchParams({
        minLat: bbox.minLat.toFixed(2),
        maxLat: bbox.maxLat.toFixed(2),
        minLon: bbox.minLon.toFixed(2),
        maxLon: bbox.maxLon.toFixed(2),
        max: String(opts?.max ?? 240),
      });
      if (opts?.fuelType) params.set('fuel', opts.fuelType);
      if (opts?.selfOnly) params.set('selfOnly', 'true');
      return fetchJson<FuelStationsResponse>(
        `${base()}/api/fuel/bbox?${params.toString()}`,
        signal,
      );
    },

    getMicromobilityInBounds: (
      bbox: BoundingBox,
      max = 260,
      signal?: AbortSignal,
    ): Promise<MicromobilityResponse> => {
      const params = new URLSearchParams({
        minLat: bbox.minLat.toFixed(2),
        maxLat: bbox.maxLat.toFixed(2),
        minLon: bbox.minLon.toFixed(2),
        maxLon: bbox.maxLon.toFixed(2),
        max: String(max),
      });
      return fetchJson<MicromobilityResponse>(
        `${base()}/api/micromobility/bbox?${params.toString()}`,
        signal,
      );
    },

    getWebcamsInBounds: async (
      bbox: BoundingBox,
      max = 90,
      signal?: AbortSignal,
    ): Promise<WebcamRecord[]> => {
      const params = new URLSearchParams({
        minLat: bbox.minLat.toFixed(2),
        maxLat: bbox.maxLat.toFixed(2),
        minLon: bbox.minLon.toFixed(2),
        maxLon: bbox.maxLon.toFixed(2),
        max: String(max),
      });
      const res = await fetchJson<{ webcams?: WebcamRecord[] }>(
        `${base()}/api/webcams/bbox?${params.toString()}`,
        signal,
      );
      return res.webcams ?? [];
    },

    getEverydayInBounds: (
      bbox: BoundingBox,
      layers: EverydayLayerKey[],
      essentialsType: EverydayEssentialsSubfilter = 'all',
      max = 260,
      signal?: AbortSignal,
    ): Promise<EverydayOverlayResponse> => {
      const params = new URLSearchParams({
        minLat: bbox.minLat.toFixed(2),
        maxLat: bbox.maxLat.toFixed(2),
        minLon: bbox.minLon.toFixed(2),
        maxLon: bbox.maxLon.toFixed(2),
        layers: layers.join(','),
        essentialsType,
        max: String(max),
      });
      return fetchJson<EverydayOverlayResponse>(
        `${base()}/api/everyday/bbox?${params.toString()}`,
        signal,
      );
    },

    getEnvironmentPoint: (
      lat: number,
      lon: number,
      signal?: AbortSignal,
    ): Promise<EnvironmentPointSummary> =>
      fetchJson<EnvironmentPointSummary>(
        `${base()}/api/environment/point?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
        signal,
      ),
  };
}
