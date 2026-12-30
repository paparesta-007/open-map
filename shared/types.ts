export type VehicleType = 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus';

export type MapStyle = 'normal' | 'satellite' | '3d';

export type VehicleTrackingMode = 'fast' | 'normal' | 'livesim';

export type AircraftSizeCategory = 'heavy' | 'medium' | 'regional' | 'light' | 'helicopter';

export interface SmartCaringNotice {
  text: string;
  timestampMs?: number;
}

export interface ServiceAlertNotice {
  source: string;
  title: string;
  text: string;
  url?: string;
  timestampMs?: number;
  priority?: 'high' | 'normal';
}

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
  isLongDistance?: boolean;
  tripStatus?: 'live' | 'passed_stop' | 'completed' | 'scheduled';
  lastDetectedStopName?: string;
  lastDetectedTimeMs?: number;
  officialNotice?: string;
  anomalyType?: string;
  viaggiatrenoUrl?: string;
  smartCaringNotices?: SmartCaringNotice[];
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
  subscribed?: boolean;
  stats: StoreStats;
  vehicles: VehicleRecord[];
}

export interface DeltaPayload {
  type: 'delta';
  timestamp: number;
  stats: StoreStats;
  upserted: VehicleRecord[];
  removed: string[];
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
  /** Scheduled arrival epoch ms (e.g. ViaggiaTreno arrivo_teorico) */
  scheduledArrivalMs?: number;
  /** Live/estimated arrival epoch ms (e.g. ViaggiaTreno arrivoReale) */
  realArrivalMs?: number;
  /** Scheduled departure epoch ms (e.g. ViaggiaTreno partenza_teorica) */
  scheduledDepartureMs?: number;
  /** Live/estimated departure epoch ms (e.g. ViaggiaTreno partenzaReale) */
  realDepartureMs?: number;
  delaySec?: number;
  isPassed?: boolean;
  isNext?: boolean;
  /** Active or confirmed platform/track label (e.g. "Bin. 4") */
  platformLabel?: string;
  /** Scheduled / planned platform/track (e.g. "Bin. 4") */
  scheduledPlatform?: string;
  /** Confirmed live platform/track (e.g. "Bin. 4") */
  confirmedPlatform?: string;
  /** Whether platform is confirmed in real-time (true) or scheduled/planned (false) */
  isPlatformConfirmed?: boolean;
  /** Whether the train/vehicle is currently physically stopped at the station/platform */
  atPlatform?: boolean;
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
  previousStops?: RouteStopInfo[];
  upcomingStops: RouteStopInfo[];
  allStops: RouteStopInfo[];
  shape: Array<[number, number]>;
  trail: Array<[number, number]>;
  projectedPath?: Array<[number, number]>;
  delaySec?: number;
  isCancelled?: boolean;
  lastDetectedStopName?: string;
  lastDetectedTimeMs?: number;
  officialNotice?: string;
  anomalyType?: string;
  viaggiatrenoUrl?: string;
  smartCaringNotices?: SmartCaringNotice[];
  serviceAlerts?: ServiceAlertNotice[];
  flightInfo?: AircraftFlightInfo;
  shipInfo?: ShipInfo;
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
    }
  | {
      kind: 'fuel';
      id: string;
      brand: string;
      name: string;
      priceLabel?: string;
      x: number;
      y: number;
    }
  | {
      kind: 'webcam';
      id: string;
      title: string;
      city?: string;
      x: number;
      y: number;
    }
  | {
      kind: 'parking';
      id: string;
      name: string;
      city: string;
      freeLabel?: string;
      x: number;
      y: number;
    }
  | {
      kind: 'micromobility';
      id: string;
      operator: string;
      title: string;
      subtitle?: string;
      x: number;
      y: number;
    }
  | {
      kind: 'everyday';
      id: string;
      category: EverydayPoiCategory;
      title: string;
      subtitle?: string;
      badge?: string;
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
  city?: string;
  operator?: string;
  vehicleType: VehicleType;
  vehicleTypes?: VehicleType[];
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
  operator?: string;
  source?: string;
  destination?: string;
  origin?: string;
  movement?: 'departure' | 'arrival';
  stopId?: string;
  stopCode?: string;
  platformLabel?: string;
  scheduledPlatform?: string;
  confirmedPlatform?: string;
  isPlatformConfirmed?: boolean;
  atPlatform?: boolean;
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
  feedId?: string;
  operator?: string;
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

export interface WebcamsResponse {
  total: number;
  windyEnabled: boolean;
  webcams: WebcamRecord[];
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

export type MicromobilityVehicleCategory = 'scooter' | 'bike' | 'ebike' | 'moped' | 'car' | 'station';

export type GbfsBrandKey =
  | 'lime'
  | 'dott'
  | 'bird'
  | 'cooltra'
  | 'bikemi'
  | 'nextbike'
  | 'veronabike'
  | 'zeus'
  | 'amicar';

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

export interface LineSearchResult {
  feedId: string;
  city: string;
  operator: string;
  routeId: string;
  line: string;
  longName?: string;
  vehicleType: VehicleType;
  liveCount: number;
  center?: { lat: number; lon: number };
}

export interface PlaceSearchResult {
  id: string;
  name: string;
  subtitle?: string;
  kind: 'city' | 'address' | 'poi' | 'station' | 'airport' | 'parking' | 'coordinate' | 'point';
  lat: number;
  lon: number;
  feedId?: string;
  stopId?: string;
  stopCode?: string;
  vehicleType?: VehicleType;
}

export interface UnifiedSearchResponse {
  query: string;
  stops: MapStopPin[];
  routes: LineSearchResult[];
  vehicles: VehicleRecord[];
  airports: AirportPin[];
  parkings: ParkingRecord[];
  fuelStations: FuelStationRecord[];
  micromobility: MicromobilityRecord[];
  webcams: WebcamRecord[];
  places: PlaceSearchResult[];
}

export interface TripPlannerPoint {
  lat: number;
  lon: number;
  name?: string;
  stopId?: string;
  feedId?: string;
}

export type RouteLegMode = 'walk' | 'transit' | 'car' | 'bike' | 'micromobility' | 'flight';

export interface RouteStepInstruction {
  instruction: string;
  distanceMeters: number;
  durationSec: number;
  streetName?: string;
}

export interface TripLeg {
  mode: RouteLegMode;
  vehicleType?: VehicleType;
  fromName: string;
  toName: string;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  distanceMeters: number;
  durationSec: number;
  departureMs?: number;
  arrivalMs?: number;
  scheduledDepartureMs?: number;
  scheduledArrivalMs?: number;
  boardingDeltaSec?: number;
  alightingDeltaSec?: number;
  liveTimingStatus?: 'on_time' | 'delayed' | 'early' | 'cancelled';
  liveNote?: string;
  line?: string;
  operator?: string;
  source?: string;
  headsign?: string;
  stopCount?: number;
  intermediateStops?: Array<{ stopId?: string; name: string; lat: number; lon: number; timeMs?: number }>;
  fullTripStops?: Array<{
    stopId?: string;
    name: string;
    lat: number;
    lon: number;
    timeMs?: number;
    role: 'before' | 'board' | 'ride' | 'alight' | 'after';
  }>;
  delaySec?: number;
  isLive?: boolean;
  vehicleId?: string;
  tripId?: string;
  canInspectLive?: boolean;
  platformLabel?: string;
  scheduledPlatform?: string;
  confirmedPlatform?: string;
  isPlatformConfirmed?: boolean;
  shape: Array<[number, number]>;
  steps?: RouteStepInstruction[];
}

export type TransferSyncStatus = 'safe' | 'tight' | 'at_risk' | 'missed' | 'rescued';

export interface TransferSyncInfo {
  fromLine: string;
  toLine: string;
  stopName: string;
  scheduledMarginSec: number;
  liveMarginSec: number;
  walkSec: number;
  status: TransferSyncStatus;
  missedConnectionTimeMs?: number;
  recoveredDepartureMs?: number;
  note?: string;
}

export interface CoincidenceSummary {
  status: TransferSyncStatus;
  headline: string;
  transfers: TransferSyncInfo[];
}

export type TripOptionCategory =
  | 'fastest'
  | 'safest'
  | 'cheapest'
  | 'greenest'
  | 'direct'
  | 'live';

export type TripSortMode =
  | 'recommended'
  | 'fastest'
  | 'safest'
  | 'departure'
  | 'fewest_transfers'
  | 'cheapest'
  | 'greenest';

export type TripModeFilter = 'all' | 'transit' | 'train' | 'car' | 'bike' | 'walk';

export type TripSafetyLevel = 'assured' | 'tight' | 'at_risk' | 'missed';

export type TripOptionSummaryMode =
  | 'transit'
  | 'train'
  | 'car'
  | 'car_park'
  | 'bike'
  | 'micromobility'
  | 'walk'
  | 'flight'
  | 'multimodal';

export interface TripOption {
  id: string;
  modeSummary: TripOptionSummaryMode;
  modeBucket?: 'scheduled' | 'instant';
  title: string;
  subtitle: string;
  originStopHint?: string;
  walkMinutes?: number;
  totalDurationSec: number;
  totalDistanceMeters: number;
  walkingDistanceMeters: number;
  transfers: number;
  departureMs: number;
  arrivalMs: number;
  estimatedCostEur?: number;
  co2Grams?: number;
  hasLiveData?: boolean;
  safetyLevel?: TripSafetyLevel;
  safetyBadge?: string;
  minTransferMarginSec?: number;
  reliabilityPct?: number;
  recommendationLabel?: string;
  tags: TripOptionCategory[];
  legs: TripLeg[];
  coincidenceSummary?: CoincidenceSummary;
  parkingSearchSec?: number;
  selectedParking?: ParkingRecord;
  parkingSuggestions?: ParkingRecord[];
  sharingSuggestion?: MicromobilityRecord;
  fuelEstimate?: {
    fuelType: string;
    liters: number;
    estimatedEur: number;
    avgPricePerLiter: number;
  };
  warning?: string;
}

export interface TripPlanResponse {
  from: TripPlannerPoint;
  to: TripPlannerPoint;
  departureMs: number;
  arriveByMs?: number;
  computedAtMs?: number;
  straightDistanceMeters: number;
  recommendedOptionId?: string;
  appliedSort?: TripSortMode;
  appliedMode?: TripModeFilter;
  availableModes?: Array<{ id: TripModeFilter; label: string; count: number }>;
  sortTabs?: Array<{ id: TripSortMode; label: string }>;
  options: TripOption[];
  warnings?: string[];
}

export interface LineTimetableStop {
  stopId: string;
  stopCode?: string;
  stopName: string;
  lat: number;
  lon: number;
  offsetMin: number;
}

export interface LineTimetableTrip {
  tripId: string;
  vehicleId?: string;
  originName?: string;
  headsign: string;
  departureSec: number;
  departureMs: number;
  realTimeDepartureMs: number;
  arrivalMs?: number;
  targetStopMs?: number;
  targetStopSchedMs?: number;
  delaySec?: number;
  isLive: boolean;
  isCancelled?: boolean;
  isPassed: boolean;
  platformLabel?: string;
  scheduledPlatform?: string;
  confirmedPlatform?: string;
  isPlatformConfirmed?: boolean;
  stopEpochMs: Array<number | null>;
}

export interface LineTimetableDirection {
  directionId: number;
  headsign: string;
  shape: Array<[number, number]>;
  stops: LineTimetableStop[];
  trips: LineTimetableTrip[];
}

export interface LineTimetableResponse {
  feedId: string;
  line: string;
  longName?: string;
  operator: string;
  city: string;
  vehicleType: VehicleType;
  liveVehiclesCount: number;
  scheduleSource: 'gtfs_static_rt' | 'scheduled_overlay' | 'live_only';
  filterStopName?: string;
  directions: LineTimetableDirection[];
}

export interface NearbyHubResponse {
  lat: number;
  lon: number;
  stops: Array<MapStopPin & { distanceMeters: number; nextArrivals?: StopArrivalInfo[] }>;
  cheapestFuel?: {
    station: FuelStationRecord;
    bestPrice: number;
    fuelType: string;
    distanceMeters: number;
  };
  bestParking?: {
    parking: ParkingRecord;
    distanceMeters: number;
  };
  nearestSharing?: {
    item: MicromobilityRecord;
    distanceMeters: number;
  };
  nearestAirport?: {
    airport: AirportPin;
    distanceMeters: number;
  };
}

export type FavoriteKind = 'stop' | 'line' | 'vehicle' | 'parking' | 'fuel' | 'airport' | 'place';

export interface FavoriteItem {
  id: string;
  kind: FavoriteKind;
  title: string;
  subtitle?: string;
  lat: number;
  lon: number;
  feedId?: string;
  stopId?: string;
  stopCode?: string;
  vehicleId?: string;
  vehicleType?: VehicleType;
  line?: string;
  airportCode?: string;
  savedAt: number;
}

export interface RecentTripRecord {
  from: TripPlannerPoint;
  to: TripPlannerPoint;
  savedAt: number;
}

export interface DepartureReminder {
  id: string;
  line: string;
  destination: string;
  stopName: string;
  targetMs: number;
  notifyBeforeMin: number;
  fired?: boolean;
}

export type EverydayLayerKey = 'ev' | 'air' | 'traffic' | 'locker' | 'alerts' | 'essentials';

export type EverydayEssentialsSubfilter = 'all' | 'pharmacy' | 'aed' | 'water';

export type EverydayPoiCategory =
  | 'ev'
  | 'air'
  | 'traffic'
  | 'locker'
  | 'alert'
  | 'pharmacy'
  | 'aed'
  | 'water';

export interface EverydayPoiRecord {
  id: string;
  layer: EverydayLayerKey;
  category: EverydayPoiCategory;
  title: string;
  subtitle?: string;
  lat: number;
  lon: number;
  source: string;
  status?: 'ok' | 'warn' | 'critical' | 'neutral';
  badge?: string;
  updatedAt?: string;
  url?: string;
  address?: string;
  phone?: string;
  openingHours?: string;
  metrics?: Record<string, string | number | boolean | null>;
}

export interface ZtlZonePolygon {
  id: string;
  name: string;
  city: string;
  source: string;
  activeNow?: boolean;
  statusLabel?: string;
  scheduleText?: string;
  geometry:
    | {
        type: 'Polygon';
        coordinates: number[][][];
      }
    | {
        type: 'MultiPolygon';
        coordinates: number[][][][];
      };
}

export interface EverydayOverlayResponse {
  total: number;
  counts: Partial<Record<EverydayLayerKey, number>>;
  items: EverydayPoiRecord[];
  ztlZones: ZtlZonePolygon[];
}

export interface EnvironmentPointSummary {
  lat: number;
  lon: number;
  updatedAt: string;
  weather?: {
    tempC: number | null;
    apparentTempC: number | null;
    humidityPct: number | null;
    windKmh: number | null;
    precipMm: number | null;
    weatherCode: number | null;
    label: string;
    forecastMaxC: number | null;
    forecastMinC: number | null;
    precipProbMaxPct: number | null;
    uvIndexMax: number | null;
    source: string;
  };
  airQuality?: {
    europeanAqi: number | null;
    aqiLabel: string;
    pm25: number | null;
    pm10: number | null;
    no2: number | null;
    o3: number | null;
    source: string;
  };
  pollen?: {
    grass: number | null;
    birch: number | null;
    olive: number | null;
    ragweed: number | null;
    alder: number | null;
    summaryLabel: string;
    source: string;
  };
  antiSmog?: {
    level: string;
    color: 'verde' | 'giallo' | 'arancio' | 'rosso' | 'unknown';
    validity?: string;
    city: string;
    note?: string;
    source: string;
  };
  nearestAirSensor?: EverydayPoiRecord;
}

export interface TimetableTarget {
  feedId: string;
  line: string;
  label?: string;
  stopId?: string;
  stopName?: string;
  lat?: number;
  lon?: number;
  autoNearestStop?: boolean;
}

export interface LineMapFocus {
  feedId: string;
  line: string;
  vehicleType?: VehicleType;
  shapes: StopLineShape[];
  vehicleIds: string[];
  activeDirectionFilter: string;
}
