export type VehicleType = 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus';

export type MapStyle = 'normal' | 'satellite' | '3d';

export type AircraftSizeCategory = 'heavy' | 'medium' | 'regional' | 'light' | 'helicopter';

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
  destination?: string;
  mmsi?: string;
  registration?: string;
  aircraftType?: string;
  aircraftSize?: AircraftSizeCategory;
  isHelicopter?: boolean;
  isScheduled?: boolean;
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
  code?: string;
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

export interface FlightAirportInfo {
  iata?: string;
  icao?: string;
  name: string;
  city?: string;
  country?: string;
  lat: number;
  lon: number;
}

export interface AircraftFlightInfo {
  airline?: string;
  callsignIata?: string;
  callsignIcao?: string;
  aircraftModel?: string;
  manufacturer?: string;
  registration?: string;
  country?: string;
  owner?: string;
  photoUrl?: string;
  photoThumbUrl?: string;
  photoAuthor?: string;
  photoLink?: string;
  originAirport?: FlightAirportInfo;
  destinationAirport?: FlightAirportInfo;
  totalDistanceKm?: number;
  flownDistanceKm?: number;
  remainingDistanceKm?: number;
  progressPct?: number;
  estimatedArrivalMs?: number;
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
  isCancelled?: boolean;
  flightInfo?: AircraftFlightInfo;
  source: 'gtfs' | 'trail' | 'flight';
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
    }
  | {
      kind: 'airport';
      iata: string;
      name: string;
      city: string;
      x: number;
      y: number;
    };

export interface FitBoundsTarget {
  points: Array<[number, number]>;
  nonce: number;
}

export interface MapStopPin {
  stopId: string;
  stopCode?: string;
  stopName: string;
  desc?: string;
  feedId: string;
  vehicleType: VehicleType;
  lat: number;
  lon: number;
  twinCount?: number;
}

export interface SiblingStopInfo {
  stopId: string;
  stopCode?: string;
  stopName: string;
  desc?: string;
  feedId: string;
  lat: number;
  lon: number;
  distanceMeters: number;
  directionLabel?: string;
  headsigns: string[];
  lines: string[];
}

export interface StopSelection {
  stopId: string;
  stopCode?: string;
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
  stopId?: string;
  stopCode?: string;
  platformLabel?: string;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  delaySec?: number;
  isCancelled?: boolean;
  isLive?: boolean;
  isPassed?: boolean;
}

export interface StopLineBranchStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  isTerminus?: boolean;
}

export interface StopLineShape {
  line: string;
  branchId?: string;
  headsign?: string;
  vehicleType: VehicleType;
  shape: Array<[number, number]>;
  stops?: StopLineBranchStop[];
  vehicleIds: string[];
}

export interface StopArrivalsResponse {
  stopId: string;
  stopCode?: string;
  stopName: string;
  desc?: string;
  feedId?: string;
  lat?: number;
  lon?: number;
  directionLabel?: string;
  lines: string[];
  siblingStops: SiblingStopInfo[];
  arrivals: StopArrivalInfo[];
  lineShapes?: StopLineShape[];
  servingVehicleIds?: string[];
}

export interface AirportPin {
  iata: string;
  icao: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
}

export interface AirportBoardFlight {
  vehicleId: string;
  callsign: string;
  airline?: string;
  aircraftModel?: string;
  aircraftSize?: AircraftSizeCategory;
  registration?: string;
  remoteIata?: string;
  remoteIcao?: string;
  remoteCity?: string;
  remoteName?: string;
  altitudeM: number;
  speedKts: number;
  distanceKm: number;
  etaMs?: number;
  status: 'in_approach' | 'landed' | 'departing' | 'en_route';
}

export interface AirportBoardResponse {
  airport: AirportPin;
  departures: AirportBoardFlight[];
  arrivals: AirportBoardFlight[];
  updatedAt: number;
}
