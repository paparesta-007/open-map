export type VehicleType = 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus';

export type MapStyle = 'normal' | 'satellite' | '3d';

export interface VehicleMeta {
  operator?: string;
  city?: string;
  routeId?: string;
  rawRouteId?: string;
  tripId?: string;
  directionId?: number;
  vehicleRawId?: string;
  stopId?: string;
  stopSequence?: number;
  currentStatus?: string;
  squawk?: string;
  origin?: string;
  mmsi?: string;
  registration?: string;
  aircraftType?: string;
  isHelicopter?: boolean;
  source?: string;
}

export interface VehicleRecord {
  id: string;
  type: VehicleType;
  callsign: string;
  lat: number;
  lon: number;
  altitude: number;
  speed: number;
  heading: number;
  updatedAt: number;
  meta?: VehicleMeta;
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export type StoreStats = Record<VehicleType, number> & {
  total: number;
};

export interface SnapshotPayload {
  type: 'snapshot';
  timestamp: number;
  stats: StoreStats;
  vehicles: VehicleRecord[];
}

export interface RegionPreset {
  label: string;
  lat: number;
  lon: number;
  altitude: number;
}

export interface RouteStopInfo {
  id: string;
  name: string;
  lat: number;
  lon: number;
  sequence?: number;
  arrivalTimeMs?: number;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  delaySec?: number;
  isPassed?: boolean;
  isNext?: boolean;
}

export interface VehicleRouteDetails {
  vehicleId: string;
  routeShortName?: string;
  routeLongName?: string;
  destination?: string;
  nextStop?: RouteStopInfo;
  previousStops?: RouteStopInfo[];
  upcomingStops: RouteStopInfo[];
  allStops: RouteStopInfo[];
  shape: Array<[number, number]>;
  trail: Array<[number, number]>;
  projectedPath?: Array<[number, number]>;
  delaySec?: number;
  source: 'gtfs' | 'trail';
}

export type HoveredItemInfo =
  | {
      kind: 'vehicle';
      vehicle: VehicleRecord;
      x: number;
      y: number;
    }
  | {
      kind: 'stop';
      stopName: string;
      etaLabel?: string;
      x: number;
      y: number;
    };

export interface FitBoundsTarget {
  points: Array<[number, number]>;
  nonce: number;
}

export interface StopSelection {
  stopId: string;
  stopName: string;
  feedId?: string;
  lat?: number;
  lon?: number;
}

export interface StopArrivalInfo {
  tripId?: string;
  vehicleId?: string;
  vehicleType: VehicleType;
  line: string;
  destination?: string;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  delaySec?: number;
  isPassed?: boolean;
}

export interface StopArrivalsResponse {
  stopId: string;
  stopName: string;
  lat?: number;
  lon?: number;
  arrivals: StopArrivalInfo[];
}
