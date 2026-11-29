package parsers

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/models"
)

const (
	// DefaultUserAgent identifies LiveTracking3D outbound feed requests.
	DefaultUserAgent = "GlobalTransit3D/1.0"
	// DefaultAcceptProtobuf is the default Accept header for GTFS-RT binary protobuf feeds.
	DefaultAcceptProtobuf = "application/x-protobuf, application/octet-stream"
	maxResponseBodyBytes  = 64 << 20 // 64 MiB safety limit
)

var busoneHeaders = map[string]string{
	"X-BusOne-Client": "GlobalTransit3D/1.0",
	"X-BusOne-Use":    "non-commercial",
}

var defaultHTTPClient = &http.Client{
	Transport: &http.Transport{
		MaxIdleConns:        100,
		MaxIdleConnsPerHost: 10,
		IdleConnTimeout:     60 * time.Second,
	},
}

// StopCoord represents a static GTFS stop coordinate for stop-based vehicle resolution.
type StopCoord struct {
	Lat float64
	Lon float64
}

// NormalizedVehicleEntity is the parser-normalized vehicle position prior to classification and store upsert.
type NormalizedVehicleEntity struct {
	RawVehicleID     string
	RawLabel         string
	RawRouteID       string
	Lat              float64
	Lon              float64
	Speed            *float64
	Bearing          *float64
	TripID           string
	DirectionID      *int
	StopID           string
	StopSequence     *int
	CurrentStatus    string
	ResolvedFromStop bool
	NextStopCoord    *StopCoord
}

// FeedParserContext provides lazy static GTFS stop coordinate lookups when a GTFS-RT feed omits GPS coordinates.
type FeedParserContext interface {
	GetFeedStopsMap(ctx context.Context, feedCfg *config.TransitFeedConfig) (map[string]StopCoord, error)
}

// FeedParser fetches and decodes a live transit feed into normalized vehicle entities.
type FeedParser interface {
	ID() string
	FetchAndParse(ctx context.Context, feedCfg *config.TransitFeedConfig, pctx FeedParserContext) ([]NormalizedVehicleEntity, error)
}

// BuildHeadersForURL builds request headers while preventing BusOne proxy headers from leaking to direct endpoints.
func BuildHeadersForURL(targetURL string, configuredHeaders map[string]string, accept string) map[string]string {
	if accept == "" {
		accept = DefaultAcceptProtobuf
	}
	isBusone := strings.Contains(targetURL, "busone.app")
	headers := map[string]string{
		"Accept":     accept,
		"User-Agent": DefaultUserAgent,
	}

	for k, v := range configuredHeaders {
		if !isBusone && strings.HasPrefix(strings.ToLower(k), "x-busone-") {
			continue
		}
		headers[k] = v
	}

	if isBusone {
		for k, v := range busoneHeaders {
			headers[k] = v
		}
	}

	return headers
}

// FetchBufferWithFallback fetches feedCfg.URL and falls back to feedCfg.FallbackURL on error or non-2xx status.
func FetchBufferWithFallback(
	ctx context.Context,
	client *http.Client,
	feedCfg *config.TransitFeedConfig,
	accept string,
	timeout time.Duration,
) ([]byte, string, error) {
	if feedCfg == nil {
		return nil, "", fmt.Errorf("nil feed config")
	}
	if client == nil {
		client = defaultHTTPClient
	}
	if accept == "" {
		accept = DefaultAcceptProtobuf
	}
	if timeout <= 0 {
		timeout = 14 * time.Second
	}

	urls := make([]string, 0, 2)
	if feedCfg.URL != "" {
		urls = append(urls, feedCfg.URL)
	}
	if feedCfg.FallbackURL != "" {
		urls = append(urls, feedCfg.FallbackURL)
	}
	if len(urls) == 0 {
		return nil, "", fmt.Errorf("no URL configured for feed %s", feedCfg.ID)
	}

	var lastErr error
	for _, targetURL := range urls {
		reqCtx, cancel := context.WithTimeout(ctx, timeout)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
		if err != nil {
			cancel()
			lastErr = err
			continue
		}
		for k, v := range BuildHeadersForURL(targetURL, feedCfg.Headers, accept) {
			req.Header.Set(k, v)
		}

		resp, err := client.Do(req)
		if err != nil {
			cancel()
			lastErr = err
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxResponseBodyBytes))
		_ = resp.Body.Close()
		cancel()

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			lastErr = fmt.Errorf("HTTP %d", resp.StatusCode)
			continue
		}
		if readErr != nil {
			lastErr = readErr
			continue
		}
		return body, targetURL, nil
	}

	if lastErr == nil {
		lastErr = fmt.Errorf("fetch failed for %s", feedCfg.ID)
	}
	return nil, "", lastErr
}

// ClassifyEntity classifies a parsed vehicle using feedCfg.Classifier or defaults when absent.
func ClassifyEntity(
	classifier *config.FeedClassifier,
	defaultType models.VehicleType,
	rawRouteID string,
	rawLabel string,
	rawVehicleID string,
	gtfsRouteType *int,
) config.ClassificationResult {
	if classifier != nil {
		return classifier.Classify(rawRouteID, rawLabel, gtfsRouteType)
	}
	if defaultType == "" {
		defaultType = models.VehicleBus
	}
	callsign := rawLabel
	if rawRouteID != "" {
		callsign = "Linea " + rawRouteID
	} else if callsign == "" {
		callsign = rawVehicleID
	}
	return config.ClassificationResult{
		Type:       defaultType,
		CleanRoute: rawRouteID,
		Callsign:   callsign,
	}
}

var (
	defaultGtfsRtParser    = NewGtfsRtParser(nil)
	defaultGttDirectParser = NewGttDirectParser(nil)
)

// GetFeedParser selects the appropriate parser implementation for the configured feed.
func GetFeedParser(feedCfg *config.TransitFeedConfig) FeedParser {
	key := "gtfs-rt"
	if feedCfg != nil {
		if feedCfg.Parser != "" {
			key = feedCfg.Parser
		} else if feedCfg.ProviderType != "" {
			key = feedCfg.ProviderType
		}
	}
	switch key {
	case "gtt-direct":
		return defaultGttDirectParser
	default:
		return defaultGtfsRtParser
	}
}
