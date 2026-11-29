package parsers

import (
	"context"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"google.golang.org/protobuf/proto"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/geo"
)

// GtfsRtParser decodes standard GTFS-RT VehiclePositions (and optional in-feed TripUpdates).
type GtfsRtParser struct {
	client *http.Client
}

// NewGtfsRtParser creates a GtfsRtParser using the given HTTP client (or a pooled default when nil).
func NewGtfsRtParser(client *http.Client) *GtfsRtParser {
	if client == nil {
		client = defaultHTTPClient
	}
	return &GtfsRtParser{client: client}
}

func (p *GtfsRtParser) ID() string {
	return "gtfs-rt"
}

func (p *GtfsRtParser) FetchAndParse(
	ctx context.Context,
	feedCfg *config.TransitFeedConfig,
	pctx FeedParserContext,
) ([]NormalizedVehicleEntity, error) {
	buf, _, err := FetchBufferWithFallback(ctx, p.client, feedCfg, DefaultAcceptProtobuf, 14*time.Second)
	if err != nil {
		return nil, err
	}
	return DecodeGtfsRtBuffer(ctx, buf, feedCfg, pctx)
}

// DecodeGtfsRtBuffer decodes raw GTFS-RT FeedMessage protobuf bytes into normalized vehicle entities.
func DecodeGtfsRtBuffer(
	ctx context.Context,
	data []byte,
	feedCfg *config.TransitFeedConfig,
	pctx FeedParserContext,
) ([]NormalizedVehicleEntity, error) {
	var feed gtfs.FeedMessage
	if err := proto.Unmarshal(data, &feed); err != nil {
		return nil, err
	}

	// Collect next stops from TripUpdates in the same feed (used when VehiclePosition omits GPS lat/lon, e.g. NYC MTA Subway).
	nextStopsByTrip := make(map[string][]string)
	needsStopLookup := false
	for _, entity := range feed.Entity {
		if tu := entity.GetTripUpdate(); tu != nil && tu.GetTrip() != nil {
			tripID := tu.GetTrip().GetTripId()
			stus := tu.GetStopTimeUpdate()
			if tripID != "" && len(stus) > 0 {
				stops := make([]string, 0, len(stus))
				for _, s := range stus {
					if sid := s.GetStopId(); sid != "" {
						stops = append(stops, sid)
					}
				}
				if len(stops) > 0 {
					nextStopsByTrip[tripID] = stops
				}
			}
		}
		if vp := entity.GetVehicle(); vp != nil && vp.GetStopId() != "" {
			pos := vp.GetPosition()
			if pos == nil || pos.Latitude == nil || pos.Longitude == nil || (*pos.Latitude == 0 && *pos.Longitude == 0) {
				needsStopLookup = true
			}
		}
	}

	var stopCoords map[string]StopCoord
	if needsStopLookup && pctx != nil && feedCfg != nil {
		stopCoords, _ = pctx.GetFeedStopsMap(ctx, feedCfg)
	}

	out := make([]NormalizedVehicleEntity, 0, len(feed.Entity))
	for _, entity := range feed.Entity {
		vp := entity.GetVehicle()
		if vp == nil {
			continue
		}

		pos := vp.GetPosition()
		var lat, lon float64
		hasPos := pos != nil && pos.Latitude != nil && pos.Longitude != nil
		if hasPos {
			lat = float64(*pos.Latitude)
			lon = float64(*pos.Longitude)
		}

		resolvedFromStop := false
		if (!hasPos || (lat == 0 && lon == 0)) && vp.GetStopId() != "" && len(stopCoords) > 0 {
			if st, ok := stopCoords[vp.GetStopId()]; ok {
				lat = st.Lat
				lon = st.Lon
				hasPos = true
				resolvedFromStop = true
			}
		}

		if !hasPos {
			continue
		}
		if !geo.IsFinite(lat) || !geo.IsFinite(lon) || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
			continue
		}
		if lat == 0 && lon == 0 {
			continue
		}

		var rawVehicleID string
		if vp.Vehicle != nil && vp.Vehicle.Id != nil && *vp.Vehicle.Id != "" {
			rawVehicleID = *vp.Vehicle.Id
		} else if entity.Id != nil && *entity.Id != "" {
			rawVehicleID = *entity.Id
		} else {
			rawVehicleID = strconv.Itoa(len(out))
		}

		rawLabel := strings.TrimSpace(vp.GetVehicle().GetLabel())
		rawRouteID := strings.TrimSpace(vp.GetTrip().GetRouteId())
		tripID := vp.GetTrip().GetTripId()

		var directionID *int
		if vp.Trip != nil && vp.Trip.DirectionId != nil {
			d := int(*vp.Trip.DirectionId)
			directionID = &d
		}

		stopID := vp.GetStopId()
		var stopSequence *int
		if vp.CurrentStopSequence != nil && *vp.CurrentStopSequence > 0 {
			seq := int(*vp.CurrentStopSequence)
			stopSequence = &seq
		}

		var currentStatus string
		if vp.CurrentStatus != nil {
			currentStatus = vp.CurrentStatus.String()
		}

		var speedPtr *float64
		if pos != nil && pos.Speed != nil && *pos.Speed > 0 {
			sp := float64(*pos.Speed)
			if geo.IsFinite(sp) {
				speedPtr = &sp
			}
		}

		var bearingPtr *float64
		if pos != nil && pos.Bearing != nil && *pos.Bearing > 0 {
			br := float64(*pos.Bearing)
			if geo.IsFinite(br) {
				bearingPtr = &br
			}
		}

		var nextStopCoord *StopCoord
		if resolvedFromStop && tripID != "" && len(stopCoords) > 0 && stopID != "" {
			if tripStops := nextStopsByTrip[tripID]; len(tripStops) >= 2 {
				idx := -1
				for i, s := range tripStops {
					if s == stopID {
						idx = i
						break
					}
				}
				nextID := tripStops[1]
				if idx >= 0 && idx+1 < len(tripStops) {
					nextID = tripStops[idx+1]
				}
				if nextID != "" {
					if st, ok := stopCoords[nextID]; ok {
						cp := st
						nextStopCoord = &cp
					}
				}
			}
		}

		out = append(out, NormalizedVehicleEntity{
			RawVehicleID:     rawVehicleID,
			RawLabel:         rawLabel,
			RawRouteID:       rawRouteID,
			Lat:              lat,
			Lon:              lon,
			Speed:            speedPtr,
			Bearing:          bearingPtr,
			TripID:           tripID,
			DirectionID:      directionID,
			StopID:           stopID,
			StopSequence:     stopSequence,
			CurrentStatus:    currentStatus,
			ResolvedFromStop: resolvedFromStop,
			NextStopCoord:    nextStopCoord,
		})
	}

	return out, nil
}
