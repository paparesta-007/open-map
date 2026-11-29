package models

// VehicleType represents supported transit, aviation, and maritime modes.
type VehicleType string

const (
	VehicleAircraft VehicleType = "aircraft"
	VehicleShip     VehicleType = "ship"
	VehicleTrain    VehicleType = "train"
	VehicleMetro    VehicleType = "metro"
	VehicleTram     VehicleType = "tram"
	VehicleBus      VehicleType = "bus"
)

var AllVehicleTypes = []VehicleType{
	VehicleAircraft,
	VehicleShip,
	VehicleTrain,
	VehicleMetro,
	VehicleTram,
	VehicleBus,
}

type AircraftSizeCategory string

const (
	AircraftHeavy      AircraftSizeCategory = "heavy"
	AircraftMedium     AircraftSizeCategory = "medium"
	AircraftRegional   AircraftSizeCategory = "regional"
	AircraftLight      AircraftSizeCategory = "light"
	AircraftHelicopter AircraftSizeCategory = "helicopter"
)

// CoordPair serializes identically to TS `[number, number]` ([lat, lon]).
type CoordPair [2]float64

type VehicleMeta struct {
	Operator            string               `json:"operator,omitempty"`
	City                string               `json:"city,omitempty"`
	RouteID             string               `json:"routeId,omitempty"`
	RawRouteID          string               `json:"rawRouteId,omitempty"`
	TripID              string               `json:"tripId,omitempty"`
	DirectionID         *int                 `json:"directionId,omitempty"`
	VehicleRawID        string               `json:"vehicleRawId,omitempty"`
	StopID              string               `json:"stopId,omitempty"`
	StopSequence        *int                 `json:"stopSequence,omitempty"`
	CurrentStatus       string               `json:"currentStatus,omitempty"`
	Squawk              string               `json:"squawk,omitempty"`
	Origin              string               `json:"origin,omitempty"`
	Destination         string               `json:"destination,omitempty"`
	MMSI                string               `json:"mmsi,omitempty"`
	ShipSize            string               `json:"shipSize,omitempty"`
	ShipType            *int                 `json:"shipType,omitempty"`
	ShipLengthM         *float64             `json:"shipLengthM,omitempty"`
	Registration        string               `json:"registration,omitempty"`
	AircraftType        string               `json:"aircraftType,omitempty"`
	AircraftSize        AircraftSizeCategory `json:"aircraftSize,omitempty"`
	IsHelicopter        *bool                `json:"isHelicopter,omitempty"`
	IsScheduled         *bool                `json:"isScheduled,omitempty"`
	IsLongDistance      *bool                `json:"isLongDistance,omitempty"`
	TripStatus          string               `json:"tripStatus,omitempty"`
	LastDetectedStop    string               `json:"lastDetectedStopName,omitempty"`
	LastDetectedTimeMs  *int64               `json:"lastDetectedTimeMs,omitempty"`
	OfficialNotice      string               `json:"officialNotice,omitempty"`
	AnomalyType         string               `json:"anomalyType,omitempty"`
	Source              string               `json:"source,omitempty"`
}

type VehicleRecord struct {
	ID        string       `json:"id"`
	Type      VehicleType  `json:"type"`
	Callsign  string       `json:"callsign"`
	Lat       float64      `json:"lat"`
	Lon       float64      `json:"lon"`
	Altitude  float64      `json:"altitude"`
	Speed     float64      `json:"speed"`
	Heading   float64      `json:"heading"`
	UpdatedAt int64        `json:"updatedAt"`
	Meta      *VehicleMeta `json:"meta,omitempty"`
}

type BoundingBox struct {
	MinLat float64 `json:"minLat"`
	MaxLat float64 `json:"maxLat"`
	MinLon float64 `json:"minLon"`
	MaxLon float64 `json:"maxLon"`
}

type StoreStats struct {
	Aircraft int `json:"aircraft"`
	Ship     int `json:"ship"`
	Train    int `json:"train"`
	Metro    int `json:"metro"`
	Tram     int `json:"tram"`
	Bus      int `json:"bus"`
	Total    int `json:"total"`
}

type ClientSubscribeMessage struct {
	Type     string        `json:"type"`
	BBox     BoundingBox   `json:"bbox"`
	Altitude *float64      `json:"altitude,omitempty"`
	Filters  []VehicleType `json:"filters,omitempty"`
	Search   string        `json:"search,omitempty"`
	Delta    bool          `json:"delta,omitempty"`
}

type WsSnapshotMessage struct {
	Type       string          `json:"type"`
	Timestamp  int64           `json:"timestamp"`
	Subscribed bool            `json:"subscribed"`
	Stats      StoreStats      `json:"stats"`
	Vehicles   []VehicleRecord `json:"vehicles"`
}

type WsDeltaMessage struct {
	Type      string          `json:"type"`
	Timestamp int64           `json:"timestamp"`
	Stats     StoreStats      `json:"stats"`
	Upserted  []VehicleRecord `json:"upserted"`
	Removed   []string        `json:"removed"`
}

type RouteStopInfo struct {
	ID                  string  `json:"id"`
	Code                string  `json:"code,omitempty"`
	Name                string  `json:"name"`
	Lat                 float64 `json:"lat"`
	Lon                 float64 `json:"lon"`
	Sequence            *int    `json:"sequence,omitempty"`
	ArrivalTimeMs       *int64  `json:"arrivalTimeMs,omitempty"`
	ScheduledTimeMs     *int64  `json:"scheduledTimeMs,omitempty"`
	RealTimeMs          *int64  `json:"realTimeMs,omitempty"`
	DelaySec            *int    `json:"delaySec,omitempty"`
	IsPassed            *bool   `json:"isPassed,omitempty"`
	IsNext              *bool   `json:"isNext,omitempty"`
	PlatformLabel       string  `json:"platformLabel,omitempty"`
	ScheduledPlatform   string  `json:"scheduledPlatform,omitempty"`
	ConfirmedPlatform   string  `json:"confirmedPlatform,omitempty"`
	IsPlatformConfirmed *bool   `json:"isPlatformConfirmed,omitempty"`
	AtPlatform          *bool   `json:"atPlatform,omitempty"`
}

type FlightAirportInfo struct {
	IATA    string  `json:"iata,omitempty"`
	ICAO    string  `json:"icao,omitempty"`
	Name    string  `json:"name"`
	City    string  `json:"city,omitempty"`
	Country string  `json:"country,omitempty"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
}

type MediaPhoto struct {
	URL      string `json:"url"`
	ThumbURL string `json:"thumbUrl,omitempty"`
	Author   string `json:"author,omitempty"`
	Link     string `json:"link,omitempty"`
}

type AircraftFlightInfo struct {
	Airline             string             `json:"airline,omitempty"`
	CallsignIATA        string             `json:"callsignIata,omitempty"`
	CallsignICAO        string             `json:"callsignIcao,omitempty"`
	AircraftModel       string             `json:"aircraftModel,omitempty"`
	Manufacturer        string             `json:"manufacturer,omitempty"`
	Registration        string             `json:"registration,omitempty"`
	Country             string             `json:"country,omitempty"`
	Owner               string             `json:"owner,omitempty"`
	PhotoURL            string             `json:"photoUrl,omitempty"`
	PhotoThumbURL       string             `json:"photoThumbUrl,omitempty"`
	PhotoAuthor         string             `json:"photoAuthor,omitempty"`
	PhotoLink           string             `json:"photoLink,omitempty"`
	Photos              []MediaPhoto       `json:"photos,omitempty"`
	OriginAirport       *FlightAirportInfo `json:"originAirport,omitempty"`
	DestinationAirport  *FlightAirportInfo `json:"destinationAirport,omitempty"`
	TotalDistanceKm     *float64           `json:"totalDistanceKm,omitempty"`
	FlownDistanceKm     *float64           `json:"flownDistanceKm,omitempty"`
	RemainingDistanceKm *float64           `json:"remainingDistanceKm,omitempty"`
	ProgressPct         *float64           `json:"progressPct,omitempty"`
	EstimatedArrivalMs  *int64             `json:"estimatedArrivalMs,omitempty"`
}

type ShipInfo struct {
	MMSI          string       `json:"mmsi,omitempty"`
	IMO           *int         `json:"imo,omitempty"`
	Callsign      string       `json:"callsign,omitempty"`
	Destination   string       `json:"destination,omitempty"`
	ETA           string       `json:"eta,omitempty"`
	Flag          string       `json:"flag,omitempty"`
	ShipTypeName  string       `json:"shipTypeName,omitempty"`
	LengthM       *float64     `json:"lengthM,omitempty"`
	BeamM         *float64     `json:"beamM,omitempty"`
	DraughtM      *float64     `json:"draughtM,omitempty"`
	PhotoURL      string       `json:"photoUrl,omitempty"`
	PhotoThumbURL string       `json:"photoThumbUrl,omitempty"`
	PhotoAuthor   string       `json:"photoAuthor,omitempty"`
	PhotoLink     string       `json:"photoLink,omitempty"`
	Photos        []MediaPhoto `json:"photos,omitempty"`
	Operator      string       `json:"operator,omitempty"`
}

type VehicleRouteDetails struct {
	VehicleID      string              `json:"vehicleId"`
	RouteShortName string              `json:"routeShortName,omitempty"`
	RouteLongName  string              `json:"routeLongName,omitempty"`
	Destination    string              `json:"destination,omitempty"`
	NextStop       *RouteStopInfo      `json:"nextStop,omitempty"`
	PreviousStops  []RouteStopInfo     `json:"previousStops"`
	UpcomingStops  []RouteStopInfo     `json:"upcomingStops"`
	AllStops       []RouteStopInfo     `json:"allStops"`
	Shape          []CoordPair         `json:"shape"`
	Trail          []CoordPair         `json:"trail"`
	ProjectedPath  []CoordPair         `json:"projectedPath,omitempty"`
	DelaySec       *int                `json:"delaySec,omitempty"`
	IsCancelled    *bool               `json:"isCancelled,omitempty"`
	FlightInfo     *AircraftFlightInfo `json:"flightInfo,omitempty"`
	ShipInfo       *ShipInfo           `json:"shipInfo,omitempty"`
	Source         string              `json:"source"`
}

type MapStopPin struct {
	StopID      string      `json:"stopId"`
	StopCode    string      `json:"stopCode,omitempty"`
	StopName    string      `json:"stopName"`
	Desc        string      `json:"desc,omitempty"`
	FeedID      string      `json:"feedId"`
	VehicleType VehicleType `json:"vehicleType"`
	Lat         float64     `json:"lat"`
	Lon         float64     `json:"lon"`
	TwinCount   *int        `json:"twinCount,omitempty"`
}

type SiblingStopInfo struct {
	StopID         string   `json:"stopId"`
	StopCode       string   `json:"stopCode,omitempty"`
	StopName       string   `json:"stopName"`
	Desc           string   `json:"desc,omitempty"`
	FeedID         string   `json:"feedId"`
	Lat            float64  `json:"lat"`
	Lon            float64  `json:"lon"`
	DistanceMeters float64  `json:"distanceMeters"`
	DirectionLabel string   `json:"directionLabel,omitempty"`
	Headsigns      []string `json:"headsigns"`
	Lines          []string `json:"lines"`
}

type StopArrivalInfo struct {
	TripID              string      `json:"tripId,omitempty"`
	VehicleID           string      `json:"vehicleId,omitempty"`
	VehicleType         VehicleType `json:"vehicleType"`
	Line                string      `json:"line"`
	Operator            string      `json:"operator,omitempty"`
	Source              string      `json:"source,omitempty"`
	Destination         string      `json:"destination,omitempty"`
	Origin              string      `json:"origin,omitempty"`
	Movement            string      `json:"movement,omitempty"`
	StopID              string      `json:"stopId,omitempty"`
	StopCode            string      `json:"stopCode,omitempty"`
	PlatformLabel       string      `json:"platformLabel,omitempty"`
	ScheduledPlatform   string      `json:"scheduledPlatform,omitempty"`
	ConfirmedPlatform   string      `json:"confirmedPlatform,omitempty"`
	IsPlatformConfirmed *bool       `json:"isPlatformConfirmed,omitempty"`
	AtPlatform          *bool       `json:"atPlatform,omitempty"`
	ScheduledTimeMs     *int64      `json:"scheduledTimeMs,omitempty"`
	RealTimeMs          *int64      `json:"realTimeMs,omitempty"`
	DelaySec            *int        `json:"delaySec,omitempty"`
	IsCancelled         *bool       `json:"isCancelled,omitempty"`
	IsLive              *bool       `json:"isLive,omitempty"`
	IsPassed            *bool       `json:"isPassed,omitempty"`
}

type StopLineBranchStop struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Lat        float64 `json:"lat"`
	Lon        float64 `json:"lon"`
	IsTerminus *bool   `json:"isTerminus,omitempty"`
}

type StopLineShape struct {
	Line        string               `json:"line"`
	BranchID    string               `json:"branchId,omitempty"`
	Headsign    string               `json:"headsign,omitempty"`
	VehicleType VehicleType          `json:"vehicleType"`
	Shape       []CoordPair          `json:"shape"`
	Stops       []StopLineBranchStop `json:"stops,omitempty"`
	VehicleIDs  []string             `json:"vehicleIds"`
}

type StopArrivalsResponse struct {
	StopID            string            `json:"stopId"`
	StopCode          string            `json:"stopCode,omitempty"`
	StopName          string            `json:"stopName"`
	Desc              string            `json:"desc,omitempty"`
	FeedID            string            `json:"feedId,omitempty"`
	Lat               *float64          `json:"lat,omitempty"`
	Lon               *float64          `json:"lon,omitempty"`
	DirectionLabel    string            `json:"directionLabel,omitempty"`
	Lines             []string          `json:"lines"`
	SiblingStops      []SiblingStopInfo `json:"siblingStops"`
	Arrivals          []StopArrivalInfo `json:"arrivals"`
	LineShapes        []StopLineShape   `json:"lineShapes,omitempty"`
	ServingVehicleIDs []string          `json:"servingVehicleIds,omitempty"`
}

type AirportPin struct {
	IATA    string  `json:"iata"`
	ICAO    string  `json:"icao"`
	Name    string  `json:"name"`
	City    string  `json:"city"`
	Country string  `json:"country"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
}

type AirportBoardFlight struct {
	VehicleID     string               `json:"vehicleId"`
	Callsign      string               `json:"callsign"`
	Airline       string               `json:"airline,omitempty"`
	AircraftModel string               `json:"aircraftModel,omitempty"`
	AircraftSize  AircraftSizeCategory `json:"aircraftSize,omitempty"`
	Registration  string               `json:"registration,omitempty"`
	RemoteIATA    string               `json:"remoteIata,omitempty"`
	RemoteICAO    string               `json:"remoteIcao,omitempty"`
	RemoteCity    string               `json:"remoteCity,omitempty"`
	RemoteName    string               `json:"remoteName,omitempty"`
	AltitudeM     float64              `json:"altitudeM"`
	SpeedKts      float64              `json:"speedKts"`
	DistanceKm    float64              `json:"distanceKm"`
	ETAMs         *int64               `json:"etaMs,omitempty"`
	Status        string               `json:"status"`
}

type AirportBoardResponse struct {
	Airport    AirportPin           `json:"airport"`
	Departures []AirportBoardFlight `json:"departures"`
	Arrivals   []AirportBoardFlight `json:"arrivals"`
	UpdatedAt  int64                `json:"updatedAt"`
}

type FuelPriceEntry struct {
	Fuel      string  `json:"fuel"`
	Price     float64 `json:"price"`
	IsSelf    bool    `json:"isSelf"`
	UpdatedAt string  `json:"updatedAt,omitempty"`
}

type FuelStationRecord struct {
	ID          string           `json:"id"`
	Operator    string           `json:"operator"`
	Brand       string           `json:"brand"`
	StationType string           `json:"stationType"`
	Name        string           `json:"name"`
	Address     string           `json:"address"`
	City        string           `json:"city"`
	Province    string           `json:"province"`
	Lat         float64          `json:"lat"`
	Lon         float64          `json:"lon"`
	Prices      []FuelPriceEntry `json:"prices"`
}

type FuelStationsResponse struct {
	ExtractedAt   string              `json:"extractedAt,omitempty"`
	TotalStations int                 `json:"totalStations"`
	Stations      []FuelStationRecord `json:"stations"`
}

type ParkingRecord struct {
	ID            string   `json:"id"`
	Source        string   `json:"source"`
	Name          string   `json:"name"`
	City          string   `json:"city"`
	Operator      string   `json:"operator,omitempty"`
	Address       string   `json:"address,omitempty"`
	Lat           float64  `json:"lat"`
	Lon           float64  `json:"lon"`
	FreeSpots     *int     `json:"freeSpots"`
	OccupiedSpots *int     `json:"occupiedSpots"`
	TotalSpots    *int     `json:"totalSpots"`
	OccupancyPct  *float64 `json:"occupancyPct"`
	Availability  string   `json:"availability"`
	Schedule      string   `json:"schedule,omitempty"`
	Tariffs       string   `json:"tariffs,omitempty"`
	UpdatedAt     string   `json:"updatedAt,omitempty"`
}

type ParkingsResponse struct {
	Total    int            `json:"total"`
	Sources  map[string]int `json:"sources"`
	Parkings []ParkingRecord `json:"parkings"`
}

type MicromobilityRecord struct {
	ID          string   `json:"id"`
	SystemID    string   `json:"systemId"`
	Operator    string   `json:"operator"`
	BrandKey    string   `json:"brandKey"`
	City        string   `json:"city"`
	Category    string   `json:"category"`
	Name        string   `json:"name,omitempty"`
	Lat         float64  `json:"lat"`
	Lon         float64  `json:"lon"`
	BatteryPct  *float64 `json:"batteryPct"`
	RangeMeters *float64 `json:"rangeMeters"`
	FreeBikes   *int     `json:"freeBikes"`
	FreeDocks   *int     `json:"freeDocks"`
	Capacity    *int     `json:"capacity"`
	IsRenting   *bool    `json:"isRenting,omitempty"`
	RentalURL   string   `json:"rentalUrl,omitempty"`
	UpdatedAt   string   `json:"updatedAt,omitempty"`
}

type GbfsSystemSummary struct {
	ID       string `json:"id"`
	Operator string `json:"operator"`
	BrandKey string `json:"brandKey"`
	City     string `json:"city"`
	Count    int    `json:"count"`
}

type MicromobilityResponse struct {
	Total   int                   `json:"total"`
	Systems []GbfsSystemSummary   `json:"systems"`
	Items   []MicromobilityRecord `json:"items"`
}

type WebcamRecord struct {
	ID          string  `json:"id"`
	Title       string  `json:"title"`
	City        string  `json:"city,omitempty"`
	Region      string  `json:"region,omitempty"`
	Country     string  `json:"country"`
	Category    string  `json:"category"`
	Lat         float64 `json:"lat"`
	Lon         float64 `json:"lon"`
	PreviewURL  string  `json:"previewUrl,omitempty"`
	PlayerURL   string  `json:"playerUrl,omitempty"`
	ExternalURL string  `json:"externalUrl,omitempty"`
	Source      string  `json:"source"`
	UpdatedAt   int64   `json:"updatedAt"`
}

type LatLonCenter struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

type LineSearchResult struct {
	FeedID      string        `json:"feedId"`
	City        string        `json:"city"`
	Operator    string        `json:"operator"`
	RouteID     string        `json:"routeId"`
	Line        string        `json:"line"`
	LongName    string        `json:"longName,omitempty"`
	VehicleType VehicleType   `json:"vehicleType"`
	LiveCount   int           `json:"liveCount"`
	Center      *LatLonCenter `json:"center,omitempty"`
}

type PlaceSearchResult struct {
	ID          string      `json:"id"`
	Name        string      `json:"name"`
	Subtitle    string      `json:"subtitle,omitempty"`
	Kind        string      `json:"kind"`
	Lat         float64     `json:"lat"`
	Lon         float64     `json:"lon"`
	FeedID      string      `json:"feedId,omitempty"`
	StopID      string      `json:"stopId,omitempty"`
	StopCode    string      `json:"stopCode,omitempty"`
	VehicleType VehicleType `json:"vehicleType,omitempty"`
}

type UnifiedSearchResponse struct {
	Query         string                `json:"query"`
	Stops         []MapStopPin          `json:"stops"`
	Routes        []LineSearchResult    `json:"routes"`
	Vehicles      []VehicleRecord       `json:"vehicles"`
	Airports      []AirportPin          `json:"airports"`
	Parkings      []ParkingRecord       `json:"parkings"`
	FuelStations  []FuelStationRecord   `json:"fuelStations"`
	Micromobility []MicromobilityRecord `json:"micromobility"`
	Webcams       []WebcamRecord        `json:"webcams"`
	Places        []PlaceSearchResult   `json:"places"`
}

type TripPlannerPoint struct {
	Lat    float64 `json:"lat"`
	Lon    float64 `json:"lon"`
	Name   string  `json:"name,omitempty"`
	StopID string  `json:"stopId,omitempty"`
	FeedID string  `json:"feedId,omitempty"`
}

type RouteStepInstruction struct {
	Instruction    string  `json:"instruction"`
	DistanceMeters float64 `json:"distanceMeters"`
	DurationSec    float64 `json:"durationSec"`
	StreetName     string  `json:"streetName,omitempty"`
}

type LegIntermediateStop struct {
	StopID string  `json:"stopId,omitempty"`
	Name   string  `json:"name"`
	Lat    float64 `json:"lat"`
	Lon    float64 `json:"lon"`
}

type TripLeg struct {
	Mode                 string                 `json:"mode"`
	VehicleType          VehicleType            `json:"vehicleType,omitempty"`
	FromName             string                 `json:"fromName"`
	ToName               string                 `json:"toName"`
	FromLat              float64                `json:"fromLat"`
	FromLon              float64                `json:"fromLon"`
	ToLat                float64                `json:"toLat"`
	ToLon                float64                `json:"toLon"`
	DistanceMeters       float64                `json:"distanceMeters"`
	DurationSec          float64                `json:"durationSec"`
	DepartureMs          *int64                 `json:"departureMs,omitempty"`
	ArrivalMs            *int64                 `json:"arrivalMs,omitempty"`
	ScheduledDepartureMs *int64                 `json:"scheduledDepartureMs,omitempty"`
	ScheduledArrivalMs   *int64                 `json:"scheduledArrivalMs,omitempty"`
	BoardingDeltaSec     *int                   `json:"boardingDeltaSec,omitempty"`
	AlightingDeltaSec    *int                   `json:"alightingDeltaSec,omitempty"`
	LiveTimingStatus     string                 `json:"liveTimingStatus,omitempty"`
	LiveNote             string                 `json:"liveNote,omitempty"`
	Line                 string                 `json:"line,omitempty"`
	Operator             string                 `json:"operator,omitempty"`
	Source               string                 `json:"source,omitempty"`
	Headsign             string                 `json:"headsign,omitempty"`
	StopCount            *int                   `json:"stopCount,omitempty"`
	IntermediateStops    []LegIntermediateStop  `json:"intermediateStops,omitempty"`
	DelaySec             *int                   `json:"delaySec,omitempty"`
	IsLive               *bool                  `json:"isLive,omitempty"`
	VehicleID            string                 `json:"vehicleId,omitempty"`
	TripID               string                 `json:"tripId,omitempty"`
	CanInspectLive       *bool                  `json:"canInspectLive,omitempty"`
	PlatformLabel        string                 `json:"platformLabel,omitempty"`
	ScheduledPlatform    string                 `json:"scheduledPlatform,omitempty"`
	ConfirmedPlatform    string                 `json:"confirmedPlatform,omitempty"`
	IsPlatformConfirmed  *bool                  `json:"isPlatformConfirmed,omitempty"`
	Shape                []CoordPair            `json:"shape"`
	Steps                []RouteStepInstruction `json:"steps,omitempty"`
}

type TransferSyncInfo struct {
	FromLine               string `json:"fromLine"`
	ToLine                 string `json:"toLine"`
	StopName               string `json:"stopName"`
	ScheduledMarginSec     int    `json:"scheduledMarginSec"`
	LiveMarginSec          int    `json:"liveMarginSec"`
	WalkSec                int    `json:"walkSec"`
	Status                 string `json:"status"`
	MissedConnectionTimeMs *int64 `json:"missedConnectionTimeMs,omitempty"`
	RecoveredDepartureMs   *int64 `json:"recoveredDepartureMs,omitempty"`
	Note                   string `json:"note,omitempty"`
}

type CoincidenceSummary struct {
	Status    string             `json:"status"`
	Headline  string             `json:"headline"`
	Transfers []TransferSyncInfo `json:"transfers"`
}

type FuelEstimate struct {
	FuelType          string  `json:"fuelType"`
	Liters            float64 `json:"liters"`
	EstimatedEur      float64 `json:"estimatedEur"`
	AvgPricePerLiter  float64 `json:"avgPricePerLiter"`
}

type TripOption struct {
	ID                    string               `json:"id"`
	ModeSummary           string               `json:"modeSummary"`
	ModeBucket            string               `json:"modeBucket,omitempty"`
	Title                 string               `json:"title"`
	Subtitle              string               `json:"subtitle"`
	OriginStopHint        string               `json:"originStopHint,omitempty"`
	WalkMinutes           *float64             `json:"walkMinutes,omitempty"`
	TotalDurationSec      float64              `json:"totalDurationSec"`
	TotalDistanceMeters   float64              `json:"totalDistanceMeters"`
	WalkingDistanceMeters float64              `json:"walkingDistanceMeters"`
	Transfers             int                  `json:"transfers"`
	DepartureMs           int64                `json:"departureMs"`
	ArrivalMs             int64                `json:"arrivalMs"`
	EstimatedCostEur      *float64             `json:"estimatedCostEur,omitempty"`
	Co2Grams              *float64             `json:"co2Grams,omitempty"`
	HasLiveData           *bool                `json:"hasLiveData,omitempty"`
	SafetyLevel           string               `json:"safetyLevel,omitempty"`
	SafetyBadge           string               `json:"safetyBadge,omitempty"`
	MinTransferMarginSec  *int                 `json:"minTransferMarginSec,omitempty"`
	ReliabilityPct        *int                 `json:"reliabilityPct,omitempty"`
	RecommendationLabel   string               `json:"recommendationLabel,omitempty"`
	Tags                  []string             `json:"tags"`
	Legs                  []TripLeg            `json:"legs"`
	CoincidenceSummary    *CoincidenceSummary  `json:"coincidenceSummary,omitempty"`
	ParkingSearchSec      *int                 `json:"parkingSearchSec,omitempty"`
	SelectedParking       *ParkingRecord       `json:"selectedParking,omitempty"`
	ParkingSuggestions    []ParkingRecord      `json:"parkingSuggestions,omitempty"`
	SharingSuggestion     *MicromobilityRecord `json:"sharingSuggestion,omitempty"`
	FuelEstimate          *FuelEstimate        `json:"fuelEstimate,omitempty"`
	Warning               string               `json:"warning,omitempty"`
}

type ModeAvailabilityTab struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

type SortTabOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type TripPlanResponse struct {
	From                  TripPlannerPoint      `json:"from"`
	To                    TripPlannerPoint      `json:"to"`
	DepartureMs           int64                 `json:"departureMs"`
	ArriveByMs            *int64                `json:"arriveByMs,omitempty"`
	ComputedAtMs          *int64                `json:"computedAtMs,omitempty"`
	StraightDistanceMeters float64              `json:"straightDistanceMeters"`
	RecommendedOptionID   string                `json:"recommendedOptionId,omitempty"`
	AppliedSort           string                `json:"appliedSort,omitempty"`
	AppliedMode           string                `json:"appliedMode,omitempty"`
	AvailableModes        []ModeAvailabilityTab `json:"availableModes,omitempty"`
	SortTabs              []SortTabOption       `json:"sortTabs,omitempty"`
	Options               []TripOption          `json:"options"`
	Warnings              []string              `json:"warnings,omitempty"`
}

type LineTimetableStop struct {
	StopID    string  `json:"stopId"`
	StopCode  string  `json:"stopCode,omitempty"`
	StopName  string  `json:"stopName"`
	Lat       float64 `json:"lat"`
	Lon       float64 `json:"lon"`
	OffsetMin float64 `json:"offsetMin"`
}

type LineTimetableTrip struct {
	TripID               string   `json:"tripId"`
	VehicleID            string   `json:"vehicleId,omitempty"`
	OriginName           string   `json:"originName,omitempty"`
	Headsign             string   `json:"headsign"`
	DepartureSec         int      `json:"departureSec"`
	DepartureMs          int64    `json:"departureMs"`
	RealTimeDepartureMs  int64    `json:"realTimeDepartureMs"`
	ArrivalMs            *int64   `json:"arrivalMs,omitempty"`
	TargetStopMs         *int64   `json:"targetStopMs,omitempty"`
	TargetStopSchedMs    *int64   `json:"targetStopSchedMs,omitempty"`
	DelaySec             *int     `json:"delaySec,omitempty"`
	IsLive               bool     `json:"isLive"`
	IsCancelled          *bool    `json:"isCancelled,omitempty"`
	IsPassed             bool     `json:"isPassed"`
	PlatformLabel        string   `json:"platformLabel,omitempty"`
	ScheduledPlatform    string   `json:"scheduledPlatform,omitempty"`
	ConfirmedPlatform    string   `json:"confirmedPlatform,omitempty"`
	IsPlatformConfirmed  *bool    `json:"isPlatformConfirmed,omitempty"`
	StopEpochMs          []*int64 `json:"stopEpochMs"`
}

type LineTimetableDirection struct {
	DirectionID int                 `json:"directionId"`
	Headsign    string              `json:"headsign"`
	Shape       []CoordPair         `json:"shape"`
	Stops       []LineTimetableStop `json:"stops"`
	Trips       []LineTimetableTrip `json:"trips"`
}

type LineTimetableResponse struct {
	FeedID             string                   `json:"feedId"`
	Line               string                   `json:"line"`
	LongName           string                   `json:"longName,omitempty"`
	Operator           string                   `json:"operator"`
	City               string                   `json:"city"`
	VehicleType        VehicleType              `json:"vehicleType"`
	LiveVehiclesCount  int                      `json:"liveVehiclesCount"`
	ScheduleSource     string                   `json:"scheduleSource"`
	FilterStopName     string                   `json:"filterStopName,omitempty"`
	Directions         []LineTimetableDirection `json:"directions"`
}

type NearbyStopPin struct {
	MapStopPin
	DistanceMeters float64           `json:"distanceMeters"`
	NextArrivals   []StopArrivalInfo `json:"nextArrivals,omitempty"`
}

type NearbyCheapestFuel struct {
	Station        FuelStationRecord `json:"station"`
	BestPrice      float64           `json:"bestPrice"`
	FuelType       string            `json:"fuelType"`
	DistanceMeters float64           `json:"distanceMeters"`
}

type NearbyBestParking struct {
	Parking        ParkingRecord `json:"parking"`
	DistanceMeters float64       `json:"distanceMeters"`
}

type NearbySharingItem struct {
	Item           MicromobilityRecord `json:"item"`
	DistanceMeters float64             `json:"distanceMeters"`
}

type NearbyAirportItem struct {
	Airport        AirportPin `json:"airport"`
	DistanceMeters float64    `json:"distanceMeters"`
}

type NearbyHubResponse struct {
	Lat            float64             `json:"lat"`
	Lon            float64             `json:"lon"`
	Stops          []NearbyStopPin     `json:"stops"`
	CheapestFuel   *NearbyCheapestFuel `json:"cheapestFuel,omitempty"`
	BestParking    *NearbyBestParking  `json:"bestParking,omitempty"`
	NearestSharing *NearbySharingItem  `json:"nearestSharing,omitempty"`
	NearestAirport *NearbyAirportItem  `json:"nearestAirport,omitempty"`
}

type EverydayLayerKey string

const (
	LayerEV         EverydayLayerKey = "ev"
	LayerAir        EverydayLayerKey = "air"
	LayerTraffic    EverydayLayerKey = "traffic"
	LayerLocker     EverydayLayerKey = "locker"
	LayerAlerts     EverydayLayerKey = "alerts"
	LayerEssentials EverydayLayerKey = "essentials"
)

type EverydayPoiRecord struct {
	ID           string         `json:"id"`
	Layer        string         `json:"layer"`
	Category     string         `json:"category"`
	Title        string         `json:"title"`
	Subtitle     string         `json:"subtitle,omitempty"`
	Lat          float64        `json:"lat"`
	Lon          float64        `json:"lon"`
	Source       string         `json:"source"`
	Status       string         `json:"status,omitempty"`
	Badge        string         `json:"badge,omitempty"`
	UpdatedAt    string         `json:"updatedAt,omitempty"`
	URL          string         `json:"url,omitempty"`
	Address      string         `json:"address,omitempty"`
	Phone        string         `json:"phone,omitempty"`
	OpeningHours string         `json:"openingHours,omitempty"`
	Metrics      map[string]any `json:"metrics,omitempty"`
}

type ZtlZonePolygon struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	City         string `json:"city"`
	Source       string `json:"source"`
	ActiveNow    *bool  `json:"activeNow,omitempty"`
	StatusLabel  string `json:"statusLabel,omitempty"`
	ScheduleText string `json:"scheduleText,omitempty"`
	Geometry     any    `json:"geometry"`
}

type EverydayOverlayResponse struct {
	Total    int                 `json:"total"`
	Counts   map[string]int      `json:"counts"`
	Items    []EverydayPoiRecord `json:"items"`
	ZtlZones []ZtlZonePolygon    `json:"ztlZones"`
}

type WeatherSummary struct {
	TempC            *float64 `json:"tempC"`
	ApparentTempC    *float64 `json:"apparentTempC"`
	HumidityPct      *float64 `json:"humidityPct"`
	WindKmh          *float64 `json:"windKmh"`
	PrecipMm         *float64 `json:"precipMm"`
	WeatherCode      *int     `json:"weatherCode"`
	Label            string   `json:"label"`
	ForecastMaxC     *float64 `json:"forecastMaxC"`
	ForecastMinC     *float64 `json:"forecastMinC"`
	PrecipProbMaxPct *float64 `json:"precipProbMaxPct"`
	UvIndexMax       *float64 `json:"uvIndexMax"`
	Source           string   `json:"source"`
}

type AirQualitySummary struct {
	EuropeanAqi *float64 `json:"europeanAqi"`
	AqiLabel    string   `json:"aqiLabel"`
	PM25        *float64 `json:"pm25"`
	PM10        *float64 `json:"pm10"`
	NO2         *float64 `json:"no2"`
	O3          *float64 `json:"o3"`
	Source      string   `json:"source"`
}

type PollenSummary struct {
	Grass        *float64 `json:"grass"`
	Birch        *float64 `json:"birch"`
	Olive        *float64 `json:"olive"`
	Ragweed      *float64 `json:"ragweed"`
	Alder        *float64 `json:"alder"`
	SummaryLabel string   `json:"summaryLabel"`
	Source       string   `json:"source"`
}

type AntiSmogSummary struct {
	Level    string `json:"level"`
	Color    string `json:"color"`
	Validity string `json:"validity,omitempty"`
	City     string `json:"city"`
	Note     string `json:"note,omitempty"`
	Source   string `json:"source"`
}

type EnvironmentPointSummary struct {
	Lat              float64            `json:"lat"`
	Lon              float64            `json:"lon"`
	UpdatedAt        string             `json:"updatedAt"`
	Weather          *WeatherSummary    `json:"weather,omitempty"`
	AirQuality       *AirQualitySummary `json:"airQuality,omitempty"`
	Pollen           *PollenSummary     `json:"pollen,omitempty"`
	AntiSmog         *AntiSmogSummary   `json:"antiSmog,omitempty"`
	NearestAirSensor *EverydayPoiRecord `json:"nearestAirSensor,omitempty"`
}

type LineAreaEntry struct {
	FeedID      string      `json:"feedId"`
	Line        string      `json:"line"`
	LongName    string      `json:"longName,omitempty"`
	VehicleType VehicleType `json:"vehicleType"`
	Operator    string      `json:"operator"`
	City        string      `json:"city"`
	Shapes      [][]CoordPair `json:"shapes"`
	LiveCount   int         `json:"liveCount"`
}
