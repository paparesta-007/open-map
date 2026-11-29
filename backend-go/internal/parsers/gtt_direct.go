package parsers

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"google.golang.org/protobuf/proto"

	"livetracking-backend/internal/config"
)

type gttTripHint struct {
	tripID       string
	stopSequence *int
}

// GttDirectParser handles direct GTT Torino endpoints by fetching vehicle positions
// and trip updates concurrently and joining tripId + stopSequence by vehicle.id.
type GttDirectParser struct {
	client *http.Client
}

// NewGttDirectParser creates a GttDirectParser using the given HTTP client (or pooled default when nil).
func NewGttDirectParser(client *http.Client) *GttDirectParser {
	if client == nil {
		client = defaultHTTPClient
	}
	return &GttDirectParser{client: client}
}

func (p *GttDirectParser) ID() string {
	return "gtt-direct"
}

func (p *GttDirectParser) FetchAndParse(
	ctx context.Context,
	feedCfg *config.TransitFeedConfig,
	pctx FeedParserContext,
) ([]NormalizedVehicleEntity, error) {
	if feedCfg == nil {
		return nil, nil
	}

	var (
		wg        sync.WaitGroup
		buf       []byte
		fetchErr  error
		tripHints map[string]gttTripHint
	)

	wg.Add(2)
	go func() {
		defer wg.Done()
		buf, _, fetchErr = FetchBufferWithFallback(ctx, p.client, feedCfg, "application/octet-stream", 8*time.Second)
	}()
	go func() {
		defer wg.Done()
		tripHints = p.fetchGttTripHints(ctx, feedCfg.TripUpdatesURL)
	}()
	wg.Wait()

	if fetchErr != nil {
		return nil, fetchErr
	}

	entities, err := DecodeGtfsRtBuffer(ctx, buf, feedCfg, pctx)
	if err != nil {
		return nil, err
	}

	for i := range entities {
		v := &entities[i]
		if v.RawLabel == "" {
			v.RawLabel = strings.TrimSpace(stripTrailingU(v.RawVehicleID))
		}
		if hint, ok := tripHints[v.RawVehicleID]; ok {
			if v.TripID == "" {
				v.TripID = hint.tripID
			}
			if v.StopSequence == nil {
				v.StopSequence = hint.stopSequence
			}
		}
	}

	return entities, nil
}

func (p *GttDirectParser) fetchGttTripHints(ctx context.Context, tripUpdatesURL string) map[string]gttTripHint {
	hints := make(map[string]gttTripHint)
	if tripUpdatesURL == "" {
		return hints
	}

	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, tripUpdatesURL, nil)
	if err != nil {
		return hints
	}
	for k, v := range BuildHeadersForURL(tripUpdatesURL, nil, "application/octet-stream") {
		req.Header.Set(k, v)
	}

	resp, err := p.client.Do(req)
	if err != nil {
		return hints
	}
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxResponseBodyBytes))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || readErr != nil {
		return hints
	}

	var feed gtfs.FeedMessage
	if err := proto.Unmarshal(body, &feed); err != nil {
		return hints
	}

	for _, entity := range feed.Entity {
		tu := entity.GetTripUpdate()
		if tu == nil {
			continue
		}
		vehID := strings.TrimSpace(tu.GetVehicle().GetId())
		if vehID == "" {
			continue
		}

		var seq *int
		if stus := tu.GetStopTimeUpdate(); len(stus) > 0 && stus[0].StopSequence != nil && *stus[0].StopSequence > 0 {
			s := int(*stus[0].StopSequence)
			seq = &s
		}

		hints[vehID] = gttTripHint{
			tripID:       tu.GetTrip().GetTripId(),
			stopSequence: seq,
		}
	}

	return hints
}

func stripTrailingU(s string) string {
	if strings.HasSuffix(s, "U") || strings.HasSuffix(s, "u") {
		return s[:len(s)-1]
	}
	return s
}
