export type VehicleType = 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus';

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
  shipSize?: 'small' | 'yacht' | 'large';
  shipType?: number;
  shipLengthM?: number;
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
  code?: string;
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

export interface FlightAirportInfo {
  iata?: string;
  icao?: string;
  name: string;
  city?: string;
  country?: string;
  lat: number;
  lon: number;
}

export interface MediaPhoto {
  url: string;
  thumbUrl?: string;
  author?: string;
  link?: string;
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
  photos?: MediaPhoto[];
  originAirport?: FlightAirportInfo;
  destinationAirport?: FlightAirportInfo;
  totalDistanceKm?: number;
  flownDistanceKm?: number;
  remainingDistanceKm?: number;
  progressPct?: number;
  estimatedArrivalMs?: number;
}

export interface ShipInfo {
  mmsi?: string;
  imo?: number;
  callsign?: string;
  destination?: string;
  eta?: string;
  flag?: string;
  shipTypeName?: string;
  lengthM?: number;
  beamM?: number;
  draughtM?: number;
  photoUrl?: string;
  photoThumbUrl?: string;
  photoAuthor?: string;
  photoLink?: string;
  photos?: MediaPhoto[];
  operator?: string;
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
  /** Full static route geometry or flown flight arc [[lat, lon], ...] */
  shape: Array<[number, number]>;
  /** Live recorded GPS breadcrumb trail [[lat, lon], ...] */
  trail: Array<[number, number]>;
  /** Projected forward trajectory or remaining great-circle flight arc [[lat, lon], ...] */
  projectedPath?: Array<[number, number]>;
  delaySec?: number;
  isCancelled?: boolean;
  flightInfo?: AircraftFlightInfo;
  shipInfo?: ShipInfo;
  source: 'gtfs' | 'trail' | 'flight';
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

export interface StopArrivalInfo {
  tripId?: string;
  vehicleId?: string;
  vehicleType: VehicleType;
  line: string;
  operator?: string;
  source?: string;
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

export interface FuelPriceEntry {
  fuel: string;
  price: number;
  isSelf: boolean;
  updatedAt?: string;
}

export interface FuelStationRecord {
  id: string;
  operator: string;
  brand: string;
  stationType: string;
  name: string;
  address: string;
  city: string;
  province: string;
  lat: number;
  lon: number;
  prices: FuelPriceEntry[];
}

export interface FuelStationsResponse {
  extractedAt?: string;
  totalStations: number;
  stations: FuelStationRecord[];
}

export type ParkingSourceId =
  | 'torino-5t'
  | 'firenze-opendata'
  | 'bologna-ods'
  | 'verona-amt3'
  | 'altoadige-odh';

export type ParkingAvailabilityLevel = 'ok' | 'low' | 'full';

export interface ParkingRecord {
  id: string;
  source: ParkingSourceId;
  name: string;
  city: string;
  operator?: string;
  address?: string;
  lat: number;
  lon: number;
  freeSpots: number | null;
  occupiedSpots: number | null;
  totalSpots: number | null;
  occupancyPct: number | null;
  availability: ParkingAvailabilityLevel;
  schedule?: string;
  tariffs?: string;
  updatedAt?: string;
}

export interface ParkingsResponse {
  total: number;
  sources: Record<ParkingSourceId, number>;
  parkings: ParkingRecord[];
}

export type MicromobilityVehicleCategory = 'scooter' | 'bike' | 'ebike' | 'moped' | 'station';

export type GbfsBrandKey =
  | 'lime'
  | 'dott'
  | 'bird'
  | 'cooltra'
  | 'bikemi'
  | 'nextbike'
  | 'veronabike'
  | 'zeus';

export interface GbfsSystemConfig {
  id: string;
  operator: string;
  brandKey: GbfsBrandKey;
  city: string;
  country: string;
  discoveryUrl: string;
  centerLat: number;
  centerLon: number;
  radiusKm: number;
}

export interface MicromobilityRecord {
  id: string;
  systemId: string;
  operator: string;
  brandKey: GbfsBrandKey;
  city: string;
  category: MicromobilityVehicleCategory;
  name?: string;
  lat: number;
  lon: number;
  batteryPct: number | null;
  rangeMeters: number | null;
  freeBikes: number | null;
  freeDocks: number | null;
  capacity: number | null;
  isRenting?: boolean;
  rentalUrl?: string;
  updatedAt?: string;
}

export interface MicromobilityResponse {
  total: number;
  systems: Array<{ id: string; operator: string; brandKey: GbfsBrandKey; city: string; count: number }>;
  items: MicromobilityRecord[];
}
