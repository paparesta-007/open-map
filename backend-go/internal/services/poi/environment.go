package poi

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	defaultSensorCommunityURL   = "https://data.sensor.community/airrohr/v1/filter/country=IT"
	defaultArpaTorinoSmogURL    = "https://www.arpa.piemonte.it/rischi_naturali/widget/qaria/001272/index.json"
	defaultOpenMeteoForecastURL = "https://api.open-meteo.com/v1/forecast"
	defaultOpenMeteoAirQualURL  = "https://air-quality-api.open-meteo.com/v1/air-quality"

	sensorCacheTTL   = 10 * time.Minute
	weatherGridTTL   = 15 * time.Minute
	pointEnvCacheTTL = 15 * time.Minute
	arpaSmogCacheTTL = 30 * time.Minute
)

// ItalianWeatherCity defines a fixed anchor city for Italian weather & AQI pins.
type ItalianWeatherCity struct {
	ID   string
	Name string
	Lat  float64
	Lon  float64
}

// ItalianWeatherCities lists the 16 regional anchor cities polled from Open-Meteo.
var ItalianWeatherCities = []ItalianWeatherCity{
	{ID: "torino", Name: "Torino", Lat: 45.0703, Lon: 7.6869},
	{ID: "milano", Name: "Milano", Lat: 45.4642, Lon: 9.19},
	{ID: "genova", Name: "Genova", Lat: 44.4056, Lon: 8.9463},
	{ID: "verona", Name: "Verona", Lat: 45.4384, Lon: 10.9916},
	{ID: "venezia", Name: "Venezia", Lat: 45.4408, Lon: 12.3155},
	{ID: "trento", Name: "Trento", Lat: 46.0748, Lon: 11.1217},
	{ID: "bologna", Name: "Bologna", Lat: 44.4949, Lon: 11.3426},
	{ID: "firenze", Name: "Firenze", Lat: 43.7696, Lon: 11.2558},
	{ID: "perugia", Name: "Perugia", Lat: 43.1107, Lon: 12.3908},
	{ID: "roma", Name: "Roma", Lat: 41.9028, Lon: 12.4964},
	{ID: "napoli", Name: "Napoli", Lat: 40.8518, Lon: 14.2681},
	{ID: "bari", Name: "Bari", Lat: 41.1171, Lon: 16.8719},
	{ID: "reggio", Name: "Reggio Calabria", Lat: 38.1113, Lon: 15.6473},
	{ID: "palermo", Name: "Palermo", Lat: 38.1157, Lon: 13.3615},
	{ID: "catania", Name: "Catania", Lat: 37.5079, Lon: 15.083},
	{ID: "cagliari", Name: "Cagliari", Lat: 39.2238, Lon: 9.1217},
}

// SensorCommunityLocation represents the sensor location block in Sensor.Community JSON.
type SensorCommunityLocation struct {
	ID        int    `json:"id"`
	Latitude  any    `json:"latitude"`
	Longitude any    `json:"longitude"`
	Indoor    int    `json:"indoor"`
	Country   string `json:"country"`
}

// SensorCommunityValue represents a single sensor metric value in Sensor.Community JSON.
type SensorCommunityValue struct {
	Value     any    `json:"value"`
	ValueType string `json:"value_type"`
}

// SensorCommunityMeasurement represents one measurement frame from Sensor.Community.
type SensorCommunityMeasurement struct {
	Location         *SensorCommunityLocation `json:"location"`
	SensorDataValues []SensorCommunityValue   `json:"sensordatavalues"`
	Timestamp        string                   `json:"timestamp"`
}

func describeWmoWeatherCode(code *int) string {
	if code == nil {
		return "Meteo"
	}
	c := *code
	switch {
	case c == 0:
		return "Sereno"
	case c == 1 || c == 2:
		return "Poco nuvoloso"
	case c == 3:
		return "Nuvoloso"
	case c == 45 || c == 48:
		return "Nebbia"
	case c >= 51 && c <= 57:
		return "Pioviggine"
	case c >= 61 && c <= 67:
		return "Pioggia"
	case c >= 71 && c <= 77:
		return "Neve"
	case c >= 80 && c <= 82:
		return "Rovesci"
	case c >= 95:
		return "Temporale"
	default:
		return "Variabile"
	}
}

func describeEuropeanAqi(aqi *float64) string {
	if aqi == nil {
		return "N/D"
	}
	v := *aqi
	switch {
	case v <= 20:
		return "Ottima"
	case v <= 40:
		return "Buona"
	case v <= 60:
		return "Discreta"
	case v <= 80:
		return "Scarsa"
	case v <= 100:
		return "Scadente"
	default:
		return "Pessima"
	}
}

// AggregateSensorCommunityReadings groups outdoor Sensor.Community measurements by location.id.
func AggregateSensorCommunityReadings(raw []SensorCommunityMeasurement) []models.EverydayPoiRecord {
	type locAgg struct {
		id        int
		lat       float64
		lon       float64
		pm25      *float64
		pm10      *float64
		temp      *float64
		humidity  *float64
		timestamp string
	}

	order := make([]int, 0, len(raw)/2)
	byLoc := make(map[int]*locAgg, len(raw)/2)

	for _, row := range raw {
		if row.Location == nil || row.Location.Indoor == 1 || row.Location.ID == 0 {
			continue
		}
		lat, okLat := toFloat64(row.Location.Latitude)
		lon, okLon := toFloat64(row.Location.Longitude)
		if !okLat || !okLon {
			continue
		}
		id := row.Location.ID
		entry, ok := byLoc[id]
		if !ok {
			entry = &locAgg{
				id:        id,
				lat:       lat,
				lon:       lon,
				timestamp: row.Timestamp,
			}
			byLoc[id] = entry
			order = append(order, id)
		}

		for _, sv := range row.SensorDataValues {
			val, okVal := toFloat64(sv.Value)
			if !okVal {
				continue
			}
			switch sv.ValueType {
			case "P2":
				if val >= 0 && val < 900 {
					v := val
					entry.pm25 = &v
				}
			case "P1":
				if val >= 0 && val < 900 {
					v := val
					entry.pm10 = &v
				}
			case "temperature":
				if val > -40 && val < 65 {
					v := val
					entry.temp = &v
				}
			case "humidity":
				if val >= 0 && val <= 100 {
					v := val
					entry.humidity = &v
				}
			}
		}
	}

	out := make([]models.EverydayPoiRecord, 0, len(order))
	for _, id := range order {
		st := byLoc[id]
		if st.pm25 == nil && st.pm10 == nil && st.temp == nil {
			continue
		}
		status := "neutral"
		if st.pm25 != nil || st.pm10 != nil {
			if (st.pm25 != nil && *st.pm25 > 35) || (st.pm10 != nil && *st.pm10 > 50) {
				status = "critical"
			} else if (st.pm25 != nil && *st.pm25 > 15) || (st.pm10 != nil && *st.pm10 > 25) {
				status = "warn"
			} else {
				status = "ok"
			}
		}

		var badge string
		switch {
		case st.pm25 != nil:
			badge = fmt.Sprintf("PM2.5 %.0f", math.Round(*st.pm25))
		case st.pm10 != nil:
			badge = fmt.Sprintf("PM10 %.0f", math.Round(*st.pm10))
		default:
			badge = fmt.Sprintf("%.0f°", math.Round(*st.temp))
		}

		parts := make([]string, 0, 3)
		if st.pm25 != nil {
			parts = append(parts, fmt.Sprintf("PM2.5 %.1f µg/m³", *st.pm25))
		}
		if st.pm10 != nil {
			parts = append(parts, fmt.Sprintf("PM10 %.1f µg/m³", *st.pm10))
		}
		if st.temp != nil {
			parts = append(parts, fmt.Sprintf("%.1f°C", *st.temp))
		}

		out = append(out, models.EverydayPoiRecord{
			ID:        fmt.Sprintf("air:sc:%d", id),
			Layer:     string(models.LayerAir),
			Category:  "air",
			Title:     fmt.Sprintf("Sensore Aria #%d", id),
			Subtitle:  strings.Join(parts, " · "),
			Lat:       st.lat,
			Lon:       st.lon,
			Source:    "Sensor.Community (ODbL)",
			Status:    status,
			Badge:     badge,
			UpdatedAt: st.timestamp,
			Metrics: map[string]any{
				"pm25":         float64PtrOrNil(st.pm25),
				"pm10":         float64PtrOrNil(st.pm10),
				"temperatureC": float64PtrOrNil(st.temp),
				"humidityPct":  float64PtrOrNil(st.humidity),
			},
		})
	}
	return out
}

func float64PtrOrNil(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}

// EnvironmentOption configures an AirQualityWeatherService instance.
type EnvironmentOption func(*AirQualityWeatherService)

// WithEnvironmentHTTPClient sets a custom HTTP client for AirQualityWeatherService.
func WithEnvironmentHTTPClient(client *http.Client) EnvironmentOption {
	return func(s *AirQualityWeatherService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithEnvironmentURLs overrides upstream air quality, weather, and ARPA Piemonte URLs (intended for tests).
func WithEnvironmentURLs(sensorCommunityURL, arpaTorinoURL, forecastBaseURL, aqBaseURL string) EnvironmentOption {
	return func(s *AirQualityWeatherService) {
		if sensorCommunityURL != "" {
			s.sensorCommunityURL = sensorCommunityURL
		}
		if arpaTorinoURL != "" {
			s.arpaTorinoURL = arpaTorinoURL
		}
		if forecastBaseURL != "" {
			s.forecastBaseURL = strings.TrimRight(forecastBaseURL, "/")
		}
		if aqBaseURL != "" {
			s.aqBaseURL = strings.TrimRight(aqBaseURL, "/")
		}
	}
}

// AirQualityWeatherService provides Sensor.Community pins, Open-Meteo city pins, and point environment summaries.
type AirQualityWeatherService struct {
	client             *http.Client
	sensorCommunityURL string
	arpaTorinoURL      string
	forecastBaseURL    string
	aqBaseURL          string

	sensorMu        sync.RWMutex
	sensorCache     []models.EverydayPoiRecord
	sensorFetchedAt time.Time
	sensorInFlight  chan struct{}
	sensorFlightMu  sync.Mutex

	weatherMu        sync.RWMutex
	weatherCache     []models.EverydayPoiRecord
	weatherFetchedAt time.Time
	weatherInFlight  chan struct{}
	weatherFlightMu  sync.Mutex

	pointCache *ttlLRUCache[string, models.EnvironmentPointSummary]

	arpaMu        sync.Mutex
	arpaExpiresAt time.Time
	arpaData      *models.AntiSmogSummary
}

// NewAirQualityWeatherService creates an AirQualityWeatherService with bounded TTL caches.
func NewAirQualityWeatherService(opts ...EnvironmentOption) *AirQualityWeatherService {
	s := &AirQualityWeatherService{
		client:             newDefaultHTTPClient(6 * time.Second),
		sensorCommunityURL: defaultSensorCommunityURL,
		arpaTorinoURL:      defaultArpaTorinoSmogURL,
		forecastBaseURL:    defaultOpenMeteoForecastURL,
		aqBaseURL:          defaultOpenMeteoAirQualURL,
		sensorCache:        []models.EverydayPoiRecord{},
		weatherCache:       []models.EverydayPoiRecord{},
		pointCache:         newTTLLRUCache[string, models.EnvironmentPointSummary](160),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func (s *AirQualityWeatherService) ensureSensorsLoaded(ctx context.Context) []models.EverydayPoiRecord {
	s.sensorMu.RLock()
	if time.Since(s.sensorFetchedAt) < sensorCacheTTL && len(s.sensorCache) > 0 {
		out := make([]models.EverydayPoiRecord, len(s.sensorCache))
		copy(out, s.sensorCache)
		s.sensorMu.RUnlock()
		return out
	}
	s.sensorMu.RUnlock()

	s.sensorFlightMu.Lock()
	if s.sensorInFlight != nil {
		waitCh := s.sensorInFlight
		s.sensorFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.sensorMu.RLock()
		out := make([]models.EverydayPoiRecord, len(s.sensorCache))
		copy(out, s.sensorCache)
		s.sensorMu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.sensorInFlight = ch
	s.sensorFlightMu.Unlock()

	defer func() {
		s.sensorFlightMu.Lock()
		s.sensorInFlight = nil
		s.sensorFlightMu.Unlock()
		close(ch)
	}()

	var raw []SensorCommunityMeasurement
	if fetchJSON(ctx, s.client, s.sensorCommunityURL, nil, 6*time.Second, &raw) {
		agg := AggregateSensorCommunityReadings(raw)
		s.sensorMu.Lock()
		s.sensorCache = agg
		s.sensorFetchedAt = time.Now()
		s.sensorMu.Unlock()
		return agg
	}

	s.sensorMu.RLock()
	out := make([]models.EverydayPoiRecord, len(s.sensorCache))
	copy(out, s.sensorCache)
	s.sensorMu.RUnlock()
	return out
}

func (s *AirQualityWeatherService) ensureWeatherCitiesLoaded(ctx context.Context) []models.EverydayPoiRecord {
	s.weatherMu.RLock()
	if time.Since(s.weatherFetchedAt) < weatherGridTTL && len(s.weatherCache) > 0 {
		out := make([]models.EverydayPoiRecord, len(s.weatherCache))
		copy(out, s.weatherCache)
		s.weatherMu.RUnlock()
		return out
	}
	s.weatherMu.RUnlock()

	s.weatherFlightMu.Lock()
	if s.weatherInFlight != nil {
		waitCh := s.weatherInFlight
		s.weatherFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.weatherMu.RLock()
		out := make([]models.EverydayPoiRecord, len(s.weatherCache))
		copy(out, s.weatherCache)
		s.weatherMu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.weatherInFlight = ch
	s.weatherFlightMu.Unlock()

	defer func() {
		s.weatherFlightMu.Lock()
		s.weatherInFlight = nil
		s.weatherFlightMu.Unlock()
		close(ch)
	}()

	lats := make([]string, len(ItalianWeatherCities))
	lons := make([]string, len(ItalianWeatherCities))
	for i, c := range ItalianWeatherCities {
		lats[i] = fmt.Sprintf("%.4f", c.Lat)
		lons[i] = fmt.Sprintf("%.4f", c.Lon)
	}
	wURL := fmt.Sprintf("%s?latitude=%s&longitude=%s&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto",
		s.forecastBaseURL, strings.Join(lats, ","), strings.Join(lons, ","))
	aURL := fmt.Sprintf("%s?latitude=%s&longitude=%s&current=european_aqi,pm2_5,pm10&timezone=auto",
		s.aqBaseURL, strings.Join(lats, ","), strings.Join(lons, ","))

	type meteoCurrentResp struct {
		Current map[string]any `json:"current"`
	}
	var wArr, aArr []meteoCurrentResp
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_ = fetchJSON(ctx, s.client, wURL, nil, 4*time.Second, &wArr)
	}()
	go func() {
		defer wg.Done()
		_ = fetchJSON(ctx, s.client, aURL, nil, 4*time.Second, &aArr)
	}()
	wg.Wait()

	nowISO := time.Now().UTC().Format(time.RFC3339)
	pins := make([]models.EverydayPoiRecord, 0, len(ItalianWeatherCities))
	for i, city := range ItalianWeatherCities {
		var wc, ac map[string]any
		if i < len(wArr) {
			wc = wArr[i].Current
		}
		if i < len(aArr) {
			ac = aArr[i].Current
		}
		temp := toFloatPtr(wc["temperature_2m"])
		wind := toFloatPtr(wc["wind_speed_10m"])
		hum := toFloatPtr(wc["relative_humidity_2m"])
		wCode := toIntPtr(wc["weather_code"])
		wLabel := describeWmoWeatherCode(wCode)
		aqi := toFloatPtr(ac["european_aqi"])
		pm25 := toFloatPtr(ac["pm2_5"])
		pm10 := toFloatPtr(ac["pm10"])
		if temp == nil && aqi == nil {
			continue
		}

		status := "ok"
		if aqi != nil && *aqi > 80 {
			status = "critical"
		} else if aqi != nil && *aqi > 40 {
			status = "warn"
		}
		badgeParts := make([]string, 0, 2)
		if temp != nil {
			badgeParts = append(badgeParts, fmt.Sprintf("%.0f°", math.Round(*temp)))
		}
		if aqi != nil {
			badgeParts = append(badgeParts, fmt.Sprintf("AQI %.0f", math.Round(*aqi)))
		}
		badge := strings.Join(badgeParts, " · ")
		if badge == "" {
			badge = wLabel
		}
		subtitle := wLabel
		if aqi != nil {
			subtitle += " · Aria " + describeEuropeanAqi(aqi)
		}

		pins = append(pins, models.EverydayPoiRecord{
			ID:        "air:meteo:" + city.ID,
			Layer:     string(models.LayerAir),
			Category:  "air",
			Title:     "Meteo & Aria · " + city.Name,
			Subtitle:  subtitle,
			Lat:       city.Lat,
			Lon:       city.Lon,
			Source:    "Open-Meteo Weather & CAMS",
			Status:    status,
			Badge:     badge,
			UpdatedAt: nowISO,
			Metrics: map[string]any{
				"temperatureC": float64PtrOrNil(temp),
				"humidityPct":  float64PtrOrNil(hum),
				"windKmh":      float64PtrOrNil(wind),
				"europeanAqi":  float64PtrOrNil(aqi),
				"pm25":         float64PtrOrNil(pm25),
				"pm10":         float64PtrOrNil(pm10),
			},
		})
	}
	if len(pins) > 0 {
		s.weatherMu.Lock()
		s.weatherCache = pins
		s.weatherFetchedAt = time.Now()
		s.weatherMu.Unlock()
		return pins
	}

	s.weatherMu.RLock()
	out := make([]models.EverydayPoiRecord, len(s.weatherCache))
	copy(out, s.weatherCache)
	s.weatherMu.RUnlock()
	return out
}

// GetInBounds returns air quality sensor pins and city/zone weather pins within bounds.
func (s *AirQualityWeatherService) GetInBounds(
	ctx context.Context,
	bounds models.BoundingBox,
	limit int,
) []models.EverydayPoiRecord {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 140
	}

	var weatherPins, sensorPins []models.EverydayPoiRecord
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		weatherPins = s.ensureWeatherCitiesLoaded(ctx)
	}()
	go func() {
		defer wg.Done()
		sensorPins = s.ensureSensorsLoaded(ctx)
	}()
	wg.Wait()

	wCap := limit
	if wCap > 30 {
		wCap = 30
	}
	inWeather := FilterPOIsInBounds(weatherPins, bounds, wCap)
	inSensors := FilterPOIsInBounds(sensorPins, bounds, limit)

	if len(inWeather) == 0 {
		cLat := (bounds.MinLat + bounds.MaxLat) / 2.0
		cLon := (bounds.MinLon + bounds.MaxLon) / 2.0
		point := s.GetPointSummary(ctx, cLat, cLon)
		if point.Weather != nil || point.AirQuality != nil {
			var temp, aqi, hum, wind, pm25, pm10 *float64
			wLabel := "Meteo"
			if point.Weather != nil {
				temp = point.Weather.TempC
				hum = point.Weather.HumidityPct
				wind = point.Weather.WindKmh
				if point.Weather.Label != "" {
					wLabel = point.Weather.Label
				}
			}
			subtitle := wLabel
			if point.AirQuality != nil {
				aqi = point.AirQuality.EuropeanAqi
				pm25 = point.AirQuality.PM25
				pm10 = point.AirQuality.PM10
				subtitle += " · Aria " + point.AirQuality.AqiLabel
			}
			badgeParts := make([]string, 0, 2)
			if temp != nil {
				badgeParts = append(badgeParts, fmt.Sprintf("%.0f°", math.Round(*temp)))
			}
			if aqi != nil {
				badgeParts = append(badgeParts, fmt.Sprintf("AQI %.0f", math.Round(*aqi)))
			}
			badge := strings.Join(badgeParts, " · ")
			if badge == "" {
				badge = "Meteo"
			}
			status := "ok"
			if aqi != nil && *aqi > 80 {
				status = "critical"
			} else if aqi != nil && *aqi > 40 {
				status = "warn"
			}
			inWeather = []models.EverydayPoiRecord{
				{
					ID:        fmt.Sprintf("air:center:%.2f:%.2f", cLat, cLon),
					Layer:     string(models.LayerAir),
					Category:  "air",
					Title:     "Meteo & Aria zona",
					Subtitle:  subtitle,
					Lat:       cLat,
					Lon:       cLon,
					Source:    "Open-Meteo Weather & CAMS",
					Status:    status,
					Badge:     badge,
					UpdatedAt: point.UpdatedAt,
					Metrics: map[string]any{
						"temperatureC": float64PtrOrNil(temp),
						"humidityPct":  float64PtrOrNil(hum),
						"windKmh":      float64PtrOrNil(wind),
						"europeanAqi":  float64PtrOrNil(aqi),
						"pm25":         float64PtrOrNil(pm25),
						"pm10":         float64PtrOrNil(pm10),
					},
				},
			}
		}
	}

	combined := make([]models.EverydayPoiRecord, 0, len(inWeather)+len(inSensors))
	combined = append(combined, inWeather...)
	combined = append(combined, inSensors...)
	deduped := DedupePOIs(combined)
	if len(deduped) > limit {
		deduped = deduped[:limit]
	}
	return deduped
}

func (s *AirQualityWeatherService) getArpaTorinoAntiSmog(ctx context.Context, lat, lon float64) *models.AntiSmogSummary {
	if lat < 44.85 || lat > 45.28 || lon < 7.4 || lon > 7.95 {
		return nil
	}
	s.arpaMu.Lock()
	if s.arpaData != nil && time.Now().Before(s.arpaExpiresAt) {
		cp := *s.arpaData
		s.arpaMu.Unlock()
		return &cp
	}
	s.arpaMu.Unlock()

	var payload struct {
		NomeComune         string `json:"nome_comune"`
		LivelloDay0        string `json:"livello_day_0"`
		ColoreLivelloDay0  string `json:"colore_livello_day_0"`
		DataDay0           string `json:"data_day_0"`
		Messaggio          string `json:"messaggio"`
	}
	if !fetchJSON(ctx, s.client, s.arpaTorinoURL, nil, 4500*time.Millisecond, &payload) {
		s.arpaMu.Lock()
		defer s.arpaMu.Unlock()
		if s.arpaData != nil {
			cp := *s.arpaData
			return &cp
		}
		return nil
	}

	rawColor := strings.ToLower(strings.TrimSpace(payload.ColoreLivelloDay0))
	color := "unknown"
	switch rawColor {
	case "verde", "giallo", "arancio", "rosso":
		color = rawColor
	}
	level := payload.LivelloDay0
	if level == "" {
		level = "0"
	}
	city := payload.NomeComune
	if city == "" {
		city = "Torino"
	}
	parsed := &models.AntiSmogSummary{
		Level:    level,
		Color:    color,
		Validity: payload.DataDay0,
		City:     city,
		Note:     payload.Messaggio,
		Source:   "ARPA Piemonte",
	}
	s.arpaMu.Lock()
	s.arpaData = parsed
	s.arpaExpiresAt = time.Now().Add(arpaSmogCacheTTL)
	s.arpaMu.Unlock()
	return parsed
}

// GetPointSummary fetches point weather, air quality, pollen, Torino anti-smog, and nearest air sensor.
func (s *AirQualityWeatherService) GetPointSummary(ctx context.Context, lat, lon float64) models.EnvironmentPointSummary {
	if ctx == nil {
		ctx = context.Background()
	}
	gridLat := math.Round(lat*20.0) / 20.0
	gridLon := math.Round(lon*20.0) / 20.0
	if gridLat == 0 {
		gridLat = 0
	}
	if gridLon == 0 {
		gridLon = 0
	}
	key := fmt.Sprintf("%.2f:%.2f", gridLat, gridLon)
	now := time.Now()
	if cached, ok := s.pointCache.Get(key, now); ok {
		return cached
	}

	forecastURL := fmt.Sprintf(
		"%s?latitude=%.4f&longitude=%.4f&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max&timezone=auto&forecast_days=1",
		s.forecastBaseURL, lat, lon,
	)
	aqURL := fmt.Sprintf(
		"%s?latitude=%.4f&longitude=%.4f&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone,alder_pollen,birch_pollen,grass_pollen,olive_pollen,ragweed_pollen&timezone=auto",
		s.aqBaseURL, lat, lon,
	)

	var wResp struct {
		Current map[string]any   `json:"current"`
		Daily   map[string][]any `json:"daily"`
	}
	var aqResp struct {
		Current map[string]any `json:"current"`
	}
	var wOK, aqOK bool
	var antiSmog *models.AntiSmogSummary
	var sensors []models.EverydayPoiRecord

	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		wOK = fetchJSON(ctx, s.client, forecastURL, nil, 4500*time.Millisecond, &wResp)
	}()
	go func() {
		defer wg.Done()
		aqOK = fetchJSON(ctx, s.client, aqURL, nil, 4500*time.Millisecond, &aqResp)
	}()
	go func() {
		defer wg.Done()
		antiSmog = s.getArpaTorinoAntiSmog(ctx, lat, lon)
	}()
	go func() {
		defer wg.Done()
		sensors = s.ensureSensorsLoaded(ctx)
	}()
	wg.Wait()

	summary := models.EnvironmentPointSummary{
		Lat:       lat,
		Lon:       lon,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		AntiSmog:  antiSmog,
	}

	if wOK {
		c := wResp.Current
		d := wResp.Daily
		wCode := toIntPtr(c["weather_code"])
		summary.Weather = &models.WeatherSummary{
			TempC:            toFloatPtr(c["temperature_2m"]),
			ApparentTempC:    toFloatPtr(c["apparent_temperature"]),
			HumidityPct:      toFloatPtr(c["relative_humidity_2m"]),
			WindKmh:          toFloatPtr(c["wind_speed_10m"]),
			PrecipMm:         toFloatPtr(c["precipitation"]),
			WeatherCode:      wCode,
			Label:            describeWmoWeatherCode(wCode),
			ForecastMaxC:     firstFloatSliceElem(d["temperature_2m_max"]),
			ForecastMinC:     firstFloatSliceElem(d["temperature_2m_min"]),
			PrecipProbMaxPct: firstFloatSliceElem(d["precipitation_probability_max"]),
			UvIndexMax:       firstFloatSliceElem(d["uv_index_max"]),
			Source:           "Open-Meteo (CC BY 4.0)",
		}
	}

	if aqOK {
		c := aqResp.Current
		eAqi := toFloatPtr(c["european_aqi"])
		summary.AirQuality = &models.AirQualitySummary{
			EuropeanAqi: eAqi,
			AqiLabel:    describeEuropeanAqi(eAqi),
			PM25:        toFloatPtr(c["pm2_5"]),
			PM10:        toFloatPtr(c["pm10"]),
			NO2:         toFloatPtr(c["nitrogen_dioxide"]),
			O3:          toFloatPtr(c["ozone"]),
			Source:      "Open-Meteo CAMS (CC BY 4.0)",
		}

		grass := toFloatPtr(c["grass_pollen"])
		birch := toFloatPtr(c["birch_pollen"])
		olive := toFloatPtr(c["olive_pollen"])
		ragweed := toFloatPtr(c["ragweed_pollen"])
		alder := toFloatPtr(c["alder_pollen"])

		maxPollen := 0.0
		for _, p := range []*float64{grass, birch, olive, ragweed, alder} {
			if p != nil && *p > maxPollen {
				maxPollen = *p
			}
		}
		summaryLabel := "Assente"
		switch {
		case maxPollen >= 50:
			summaryLabel = "Alto"
		case maxPollen >= 15:
			summaryLabel = "Moderato"
		case maxPollen > 0:
			summaryLabel = "Basso"
		}
		summary.Pollen = &models.PollenSummary{
			Grass:        grass,
			Birch:        birch,
			Olive:        olive,
			Ragweed:      ragweed,
			Alder:        alder,
			SummaryLabel: summaryLabel,
			Source:       "Open-Meteo Pollen",
		}
	}

	var nearest *models.EverydayPoiRecord
	bestDist := 15_000.0
	for i := range sensors {
		dist := geo.HaversineMeters(lat, lon, sensors[i].Lat, sensors[i].Lon)
		if dist < bestDist {
			bestDist = dist
			cp := sensors[i]
			nearest = &cp
		}
	}
	if nearest != nil {
		summary.NearestAirSensor = nearest
	}

	if summary.Weather != nil || summary.AirQuality != nil {
		s.pointCache.Set(key, summary, time.Now().Add(pointEnvCacheTTL))
	}
	return summary
}

func toFloatPtr(v any) *float64 {
	f, ok := toFloat64(v)
	if !ok {
		return nil
	}
	return &f
}

func toIntPtr(v any) *int {
	f, ok := toFloat64(v)
	if !ok {
		return nil
	}
	n := int(math.Round(f))
	return &n
}

func firstFloatSliceElem(arr []any) *float64 {
	if len(arr) == 0 {
		return nil
	}
	return toFloatPtr(arr[0])
}

var _ = json.Unmarshal
