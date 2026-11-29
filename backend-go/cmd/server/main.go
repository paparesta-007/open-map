package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"

	"livetracking-backend/internal/config"
	gtfspkg "livetracking-backend/internal/gtfs"
	"livetracking-backend/internal/httpapi"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/planner"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/services/route"
	"livetracking-backend/internal/store"
	"livetracking-backend/internal/workers"
	"livetracking-backend/internal/ws"
)

func focusPointsToHubs(points []ws.FocusPoint) []workers.HubPoint {
	hubs := make([]workers.HubPoint, len(points))
	for i, p := range points {
		hubs[i] = workers.HubPoint{
			Lat:      p.Lat,
			Lon:      p.Lon,
			RadiusNm: p.RadiusNm,
		}
	}
	return hubs
}

type httpRouteAdapter struct {
	svc *route.Service
}

func (a httpRouteAdapter) GetVehicleRoute(ctx context.Context, vehicleID string) (*models.VehicleRouteDetails, error) {
	return a.svc.GetVehicleRoute(ctx, vehicleID)
}

func (a httpRouteAdapter) GetTripStatus(ctx context.Context, feedID, tripID string, opts httpapi.TripStatusOptions) (*httpapi.TripStatusResult, error) {
	res, err := a.svc.GetTripStatus(ctx, feedID, tripID, route.TripStatusOptions{
		StopID:          opts.StopID,
		Line:            opts.Line,
		Destination:     opts.Destination,
		ScheduledTimeMs: opts.ScheduledTimeMs,
		RealTimeMs:      opts.RealTimeMs,
		DelaySec:        opts.DelaySec,
		IsCancelled:     opts.IsCancelled,
		IsPassed:        opts.IsPassed,
		PlatformLabel:   opts.PlatformLabel,
	})
	if err != nil || res == nil {
		return nil, err
	}
	return &httpapi.TripStatusResult{
		Vehicle: res.Vehicle,
		Route:   res.Route,
	}, nil
}

func (a httpRouteAdapter) GetStopsInBoundsDetailed(ctx context.Context, bbox models.BoundingBox, maxStops int, onlyTrainStations bool) (httpapi.StopsBoundsResult, error) {
	res, err := a.svc.GetStopsInBoundsDetailed(ctx, bbox, maxStops, onlyTrainStations)
	if err != nil {
		return httpapi.StopsBoundsResult{}, err
	}
	return httpapi.StopsBoundsResult{
		Stops:     res.Stops,
		Partial:   res.Partial,
		Truncated: res.Truncated,
	}, nil
}

func (a httpRouteAdapter) PrewarmViewport(lat, lon float64) {
	a.svc.PrewarmViewport(lat, lon)
}

func (a httpRouteAdapter) FindNearbyStop(ctx context.Context, lat, lon, radiusMeters float64, nameHint string, preferType string) (*models.MapStopPin, error) {
	return a.svc.FindNearbyStop(ctx, lat, lon, radiusMeters, nameHint, preferType)
}

func (a httpRouteAdapter) SearchStops(ctx context.Context, query string, refLat, refLon *float64, limit int) ([]models.MapStopPin, error) {
	return a.svc.SearchStops(ctx, query, refLat, refLon, limit)
}

func (a httpRouteAdapter) SearchRoutes(ctx context.Context, query string, refLat, refLon *float64, limit int) ([]models.LineSearchResult, error) {
	return a.svc.SearchRoutes(ctx, query, refLat, refLon, limit)
}

func (a httpRouteAdapter) GetLineShape(ctx context.Context, feedID, line string) ([]models.CoordPair, error) {
	return a.svc.GetLineShape(ctx, feedID, line)
}

func (a httpRouteAdapter) GetLinesInBounds(ctx context.Context, bbox models.BoundingBox, limit int) ([]models.LineAreaEntry, error) {
	return a.svc.GetLinesInBounds(ctx, bbox, limit)
}

func (a httpRouteAdapter) GetLineTimetable(ctx context.Context, feedID, line string, opts httpapi.LineTimetableOptions) (*models.LineTimetableResponse, error) {
	return a.svc.GetLineTimetable(ctx, feedID, line, route.LineTimetableOptions{
		StopID:   opts.StopID,
		StopName: opts.StopName,
		Lat:      opts.Lat,
		Lon:      opts.Lon,
	})
}

func (a httpRouteAdapter) GetStopArrivals(ctx context.Context, stopID string, opts httpapi.StopArrivalsOptions) (*models.StopArrivalsResponse, error) {
	return a.svc.GetStopArrivals(ctx, stopID, route.StopArrivalsOptions{
		FeedID:          opts.FeedID,
		Lat:             opts.Lat,
		Lon:             opts.Lon,
		Name:            opts.Name,
		IncludeSiblings: opts.IncludeSiblings,
	})
}

func (a httpRouteAdapter) GetCacheSizes() map[string]int {
	return a.svc.GetCacheSizes()
}

type plannerRouteAdapter struct {
	svc *route.Service
}

func (a plannerRouteAdapter) QueryTransitItineraries(ctx context.Context, from, to models.TripPlannerPoint, departureMs int64, opts planner.TransitQueryOptions) ([]models.TripOption, error) {
	return a.svc.QueryTransitItineraries(ctx, from, to, departureMs, route.TransitQueryOptions{
		RailOnly:   opts.RailOnly,
		MaxOptions: opts.MaxOptions,
		ArriveByMs: opts.ArriveByMs,
	})
}

func (a plannerRouteAdapter) FindStopsNear(ctx context.Context, lat, lon, maxRadiusMeters float64, limit int, includeNationalRail bool) ([]models.NearbyStopPin, error) {
	return a.svc.FindStopsNear(ctx, lat, lon, maxRadiusMeters, limit, includeNationalRail)
}

func (a plannerRouteAdapter) GetStopArrivals(ctx context.Context, stopID string, opts planner.StopArrivalsOptions) (*models.StopArrivalsResponse, error) {
	return a.svc.GetStopArrivals(ctx, stopID, route.StopArrivalsOptions{
		FeedID:          opts.FeedID,
		Lat:             opts.Lat,
		Lon:             opts.Lon,
		Name:            opts.Name,
		IncludeSiblings: opts.IncludeSiblings,
	})
}

func main() {
	// 1 GiB VM safety: soft memory limit makes the Go GC reclaim aggressively near the cap
	// (override with GOMEMLIMIT, e.g. GOMEMLIMIT=2GiB on larger machines).
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(350 << 20)
	}
	if os.Getenv("GOGC") == "" {
		debug.SetGCPercent(50)
	}

	appCfg := config.LoadAppConfig()
	feedReg, err := config.LoadFeedRegistry(appCfg.FeedsDir)
	if err != nil {
		log.Printf("[Server] Avviso caricamento feeds registry: %v", err)
	}

	st := store.NewSpatialStore(appCfg.VehicleTTLMs)
	st.StartCleanup(20 * time.Second)

	gw := ws.NewGateway(st, appCfg.BroadcastIntervalMs)

	sqliteStore := gtfspkg.NewSQLiteStore(gtfspkg.SQLiteStoreOptions{
		CacheDir:   appCfg.GTFSCacheDir,
		Enabled:    &appCfg.GTFSSqliteEnabled,
		MaxOpenDBs: 8,
	})

	flightEnrich := poi.NewFlightEnrichmentService()
	airports := poi.NewAirportService(flightEnrich, st)
	fuel := poi.NewFuelPriceService()
	gbfs := poi.NewGbfsService()
	parkings := poi.NewParkingService()
	webcams := poi.NewWebcamService(poi.WithWebcamWindyKey(appCfg.WindyAPIKey))
	everyday := poi.NewEverydayService()

	routeSvc := route.NewService(st, feedReg.RealtimeFeeds, route.ServiceOptions{
		SQLiteStore:      sqliteStore,
		FlightEnrichment: flightEnrich,
		CacheDir:         appCfg.GTFSCacheDir,
		CoverageBoxes:    feedReg.CoverageBoxes,
	})
	routeSvc.RegisterFeeds(feedReg.ScheduleFeeds)
	routeSvc.RegisterFeeds(feedReg.TfLFeeds)

	geocoding := poi.NewGeocodingService(
		poi.WithGeocodingTransitSearcher(routeSvc),
	)

	tripPlanner := planner.NewTripPlannerService(planner.Dependencies{
		Store:         st,
		Transit:       plannerRouteAdapter{svc: routeSvc},
		Airports:      airports,
		Fuel:          fuel,
		Micromobility: gbfs,
		Parkings:      parkings,
	})

	flightWorker := workers.NewFlightWorker(st, &workers.FlightOptions{
		GetFocusPoints: func() []workers.HubPoint {
			return focusPointsToHubs(gw.GetActiveFocusPoints(models.VehicleAircraft))
		},
		ShouldPoll: func() bool {
			return gw.HasActiveSubscribersFor(models.VehicleAircraft)
		},
	})
	shipWorker := workers.NewShipWorker(st, &workers.ShipOptions{
		GetFocusPoints: func() []workers.HubPoint {
			return focusPointsToHubs(gw.GetActiveFocusPoints(models.VehicleShip))
		},
		ShouldPoll: func() bool {
			return gw.HasActiveSubscribersFor(models.VehicleShip)
		},
	})

	gw.SetViewportFocusListener(func(lat, lon float64, activeTypes ws.ViewportFocusTypes) {
		if activeTypes.Aircraft {
			flightWorker.TriggerViewportFetch(lat, lon)
		}
		if activeTypes.Ship {
			shipWorker.TriggerViewportFetch(lat, lon)
		}
	})
	gw.SetViewportBBoxListener(func(bbox models.BoundingBox, _ float64) {
		routeSvc.WarmFeedsForBBox(bbox)
	})

	transitWorker := workers.NewTransitWorker(st, nil)
	transitWorker.SetActiveViewportsProvider(gw.GetActiveViewports)
	routeSvc.RegisterFeeds(transitWorker.GetFeeds())
	scheduleWorker := workers.NewScheduleWorker(st, routeSvc, nil)

	apiServer := httpapi.NewServer(httpapi.ServerConfig{
		CORSOrigin: appCfg.CORSOrigin,
		Store:      st,
		Gateway:    gw,
		Route:      httpRouteAdapter{svc: routeSvc},
		Airports:   airports,
		Fuel:       fuel,
		Webcams:    webcams,
		Parkings:   parkings,
		GBFS:       gbfs,
		Geocoding:  geocoding,
		Planner:    tripPlanner,
		Everyday:   everyday,
	})

	httpServer := &http.Server{
		Addr:              fmt.Sprintf(":%d", appCfg.Port),
		Handler:           apiServer.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("[Server] Backend LiveTracking Go in ascolto su http://localhost:%d (WS: /ws)", appCfg.Port)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	gw.Start()
	flightWorker.Start()
	shipWorker.Start()
	transitWorker.Start()
	if appCfg.EnableScheduleWorker {
		scheduleWorker.Start()
	}
	if !appCfg.LazyFuelService {
		fuel.Start()
	}
	parkings.Start()
	routeSvc.StartBackgroundCacheRefresh()
	go routeSvc.PrewarmFeeds(context.Background(), nil, 1)

	sigCtx, stopSig := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSig()

	select {
	case <-sigCtx.Done():
	case err := <-errCh:
		if err != nil {
			log.Printf("[Server] Errore fatale HTTP server: %v", err)
		}
	}

	flightWorker.Stop()
	shipWorker.Stop()
	transitWorker.Stop()
	scheduleWorker.Stop()
	fuel.Stop()
	parkings.Stop()
	routeSvc.StopBackgroundCacheRefresh()
	gw.Stop()
	st.StopCleanup()
	sqliteStore.CloseAll()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		log.Printf("[Server] Shutdown HTTP: %v", err)
	}
}
