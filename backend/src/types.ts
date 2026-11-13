export type VehicleType = 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus';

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
  /** Altitude in meters above sea level */
  altitude: number;
  /** Ground speed in meters per second */
  speed: number;
  /** True heading in degrees [0, 360) clockwise from North */
  heading: number;
  /** Epoch milliseconds when this record was updated */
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

export interface ClientSubscribeMessage {
  type: 'subscribe';
  bbox: BoundingBox;
  altitude?: number;
  filters?: VehicleType[];
  search?: string;
}

export interface RouteStopInfo {
  id: string;
  name: string;
  lat: number;
  lon: number;
  sequence?: number;
  /** Estimated arrival/departure epoch ms */
  arrivalTimeMs?: number;
  /** Scheduled (planned) arrival epoch ms (ETA) */
  scheduledTimeMs?: number;
  /** Real-time predicted/actual arrival epoch ms (RTA) */
  realTimeMs?: number;
  /** Delay in seconds (positive = late, negative = early) */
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
  previousStops: RouteStopInfo[];
  upcomingStops: RouteStopInfo[];
  allStops: RouteStopInfo[];
  /** Full static route geometry [[lat, lon], ...] */
  shape: Array<[number, number]>;
  /** Live recorded GPS breadcrumb trail [[lat, lon], ...] */
  trail: Array<[number, number]>;
  /** Projected forward trajectory [[lat, lon], ...] (for aircraft/ships) */
  projectedPath?: Array<[number, number]>;
  delaySec?: number;
  source: 'gtfs' | 'trail';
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
