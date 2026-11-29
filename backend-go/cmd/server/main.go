package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/httpapi"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/planner"
	"livetracking-backend/internal/services/poi"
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

func main() {
	appCfg := config.LoadAppConfig()

	st := store.NewSpatialStore(appCfg.VehicleTTLMs)
	st.StartCleanup(20 * time.Second)

	gw := ws.NewGateway(st, appCfg.BroadcastIntervalMs)

	flightEnrich := poi.NewFlightEnrichmentService()
	airports := poi.NewAirportService(flightEnrich, st)
	fuel := poi.NewFuelPriceService()
	gbfs := poi.NewGbfsService()
	parkings := poi.NewParkingService()
	webcams := poi.NewWebcamService(poi.WithWebcamWindyKey(appCfg.WindyAPIKey))
	everyday := poi.NewEverydayService()

	// Gate 2 route.Service wiring point: pass routeSvc to geocoding, tripPlanner,
	// httpapi.ServerConfig.Route, scheduleWorker, and gateway.SetViewportBBoxListener.
	var routeAPI httpapi.RouteAPI
	var transitProvider planner.TransitDataProvider
	var scheduleSynth workers.ScheduleSynthesizer
	var transitSearcher poi.OptionalTransitSearcher

	geocoding := poi.NewGeocodingService(
		poi.WithGeocodingTransitSearcher(transitSearcher),
	)

	tripPlanner := planner.NewTripPlannerService(planner.Dependencies{
		Store:         st,
		Transit:       transitProvider,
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

	transitWorker := workers.NewTransitWorker(st, nil)
	transitWorker.SetActiveViewportsProvider(gw.GetActiveViewports)
	scheduleWorker := workers.NewScheduleWorker(st, scheduleSynth, nil)

	apiServer := httpapi.NewServer(httpapi.ServerConfig{
		CORSOrigin: appCfg.CORSOrigin,
		Store:      st,
		Gateway:    gw,
		Route:      routeAPI,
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
		log.Printf("[Server] Backend LiveTracking in ascolto su http://localhost:%d (WS: /ws)", appCfg.Port)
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
	gw.Stop()
	st.StopCleanup()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		log.Printf("[Server] Shutdown HTTP: %v", err)
	}
}
