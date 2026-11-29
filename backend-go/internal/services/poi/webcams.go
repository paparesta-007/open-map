package poi

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	defaultWindyAPIBase         = "https://api.windy.com/webcams/api/v3/webcams"
	defaultTorinoMeteoWebcamAPI = "https://webcam.torinometeo.org/api/webcams/"
	defaultOpenDataHubWebcamAPI = "https://tourism.opendatahub.com/v1/WebcamInfo?pagenumber=1&pagesize=200&active=true"

	webcamCellCacheTTL     = 5 * time.Minute
	torinoMeteoCacheTTL    = 10 * time.Minute
	openDataHubWebcamTTL   = 60 * time.Minute
	webcamPreviewCacheTTL  = 45 * time.Second
	maxWebcamPreviewCache  = 120
	webcamPreviewMaxBytes  = 10 << 20
)

var youtubeStreamIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{10,}$`)

// BaselineItalyWebcams holds curated public Italian scenic/weather live webcams.
var BaselineItalyWebcams = []models.WebcamRecord{
	// Torino & Area Metropolitana
	{ID: "it:torino-mole", Title: "Torino · Panorama Città & Arco Alpino", City: "Torino", Region: "Piemonte", Country: "IT", Category: "Città / Panorama", Lat: 45.0691, Lon: 7.6932, PreviewURL: "https://images-webcams.windy.com/08/1617476408/current/full/1617476408.jpg", ExternalURL: "https://www.torinometeo.org/webcam/torino-panorama/", Source: "italy-public"},
	{ID: "it:torino-parco-regio", Title: "Torino · Parco Regio", City: "Torino", Region: "Piemonte", Country: "IT", Category: "Città / Panorama", Lat: 45.0836, Lon: 7.6912, PreviewURL: "https://cdn.skylinewebcams.com/live6274.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/parco-regio.html", Source: "italy-public"},
	{ID: "it:torino-moncalieri", Title: "Moncalieri · Vista su Torino Sud", City: "Moncalieri", Region: "Piemonte", Country: "IT", Category: "Città / Meteo", Lat: 45.0008, Lon: 7.6847, PreviewURL: "http://www.nimbus.it/moncalieri/monc_vistamini.jpg", ExternalURL: "https://www.torinometeo.org/webcam-torino/", Source: "italy-public"},
	{ID: "it:torino-castagneto-po", Title: "Castagneto Po · Collina Torinese", City: "Castagneto Po", Region: "Piemonte", Country: "IT", Category: "Collina / Meteo", Lat: 45.1586, Lon: 7.8878, PreviewURL: "http://www.osservatoriometeorologicodicastagnetopo.biz/webcam/current.jpg", ExternalURL: "http://www.osservatoriometeorologicodicastagnetopo.biz/", Source: "italy-public"},
	{ID: "it:torino-giaveno", Title: "Giaveno · Val Sangone", City: "Giaveno", Region: "Piemonte", Country: "IT", Category: "Montagna / Valle", Lat: 45.0419, Lon: 7.3519, PreviewURL: "https://cdn.skylinewebcams.com/live2866.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/giaveno-val-sangone.html", Source: "italy-public"},
	{ID: "it:torino-sestriere", Title: "Sestriere · Vialattea", City: "Sestriere", Region: "Piemonte", Country: "IT", Category: "Montagna / Sci", Lat: 44.9574, Lon: 6.8794, PreviewURL: "https://cdn.skylinewebcams.com/live3622.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/sestriere-seggiovia-cit-roc.html", Source: "italy-public"},
	{ID: "it:torino-bardonecchia", Title: "Bardonecchia · Alpi Cozie", City: "Bardonecchia", Region: "Piemonte", Country: "IT", Category: "Montagna / Sci", Lat: 45.0781, Lon: 6.7019, PreviewURL: "https://cdn.skylinewebcams.com/live3608.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/piemonte/torino/bardonecchia.html", Source: "italy-public"},
	// Altre Città Italiane
	{ID: "it:milano-duomo", Title: "Milano · Piazza del Duomo", City: "Milano", Region: "Lombardia", Country: "IT", Category: "Città / Centro", Lat: 45.4642, Lon: 9.1900, PreviewURL: "https://cdn.skylinewebcams.com/live395.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/duomo-milano.html", Source: "italy-public"},
	{ID: "it:milano-citylife", Title: "Milano · Skyline & CityLife", City: "Milano", Region: "Lombardia", Country: "IT", Category: "Città / Meteo", Lat: 45.4778, Lon: 9.1558, PreviewURL: "https://cdn.skylinewebcams.com/live434.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/skyline-milano-city-life.html", Source: "italy-public"},
	{ID: "it:milano-san-babila", Title: "Milano · Piazza San Babila", City: "Milano", Region: "Lombardia", Country: "IT", Category: "Città / Centro", Lat: 45.4666, Lon: 9.1976, PreviewURL: "https://cdn.skylinewebcams.com/live750.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lombardia/milano/piazza-san-babila.html", Source: "italy-public"},
	{ID: "it:roma-colosseo", Title: "Roma · Colosseo & Fori Imperiali", City: "Roma", Region: "Lazio", Country: "IT", Category: "Città / Monumenti", Lat: 41.8902, Lon: 12.4922, PreviewURL: "https://cdn.skylinewebcams.com/live1151.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/roma-colosseo.html", Source: "italy-public"},
	{ID: "it:roma-trevi", Title: "Roma · Fontana di Trevi", City: "Roma", Region: "Lazio", Country: "IT", Category: "Città / Monumenti", Lat: 41.9009, Lon: 12.4833, PreviewURL: "https://cdn.skylinewebcams.com/live286.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/fontana-di-trevi.html", Source: "italy-public"},
	{ID: "it:roma-venezia", Title: "Roma · Piazza Venezia & Altare della Patria", City: "Roma", Region: "Lazio", Country: "IT", Category: "Traffico / Città", Lat: 41.8959, Lon: 12.4823, PreviewURL: "https://cdn.skylinewebcams.com/live607.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/piazza-venezia.html", Source: "italy-public"},
	{ID: "it:roma-spagna", Title: "Roma · Piazza di Spagna", City: "Roma", Region: "Lazio", Country: "IT", Category: "Città / Centro", Lat: 41.9057, Lon: 12.4823, PreviewURL: "https://cdn.skylinewebcams.com/live205.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/lazio/roma/piazza-di-spagna.html", Source: "italy-public"},
	{ID: "it:venezia-san-marco", Title: "Venezia · Piazza San Marco", City: "Venezia", Region: "Veneto", Country: "IT", Category: "Laguna / Centro", Lat: 45.4342, Lon: 12.3388, PreviewURL: "https://cdn.skylinewebcams.com/live522.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/veneto/venezia/piazza-san-marco.html", Source: "italy-public"},
	{ID: "it:venezia-rialto", Title: "Venezia · Ponte di Rialto & Canal Grande", City: "Venezia", Region: "Veneto", Country: "IT", Category: "Laguna / Canale", Lat: 45.4380, Lon: 12.3359, PreviewURL: "https://cdn.skylinewebcams.com/live416.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/veneto/venezia/rialto-canal-grande.html", Source: "italy-public"},
	{ID: "it:firenze-vecchio", Title: "Firenze · Ponte Vecchio", City: "Firenze", Region: "Toscana", Country: "IT", Category: "Città / Fiume", Lat: 43.7680, Lon: 11.2531, PreviewURL: "https://cdn.skylinewebcams.com/live369.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/toscana/firenze/ponte-vecchio.html", Source: "italy-public"},
	{ID: "it:firenze-duomo", Title: "Firenze · Piazza del Duomo", City: "Firenze", Region: "Toscana", Country: "IT", Category: "Città / Monumenti", Lat: 43.7731, Lon: 11.2560, PreviewURL: "https://cdn.skylinewebcams.com/live990.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/toscana/firenze/piazza-duomo-firenze.html", Source: "italy-public"},
	{ID: "it:genova-vernazzola", Title: "Genova · Vernazzola & Riviera", City: "Genova", Region: "Liguria", Country: "IT", Category: "Mare / Costa", Lat: 44.3894, Lon: 8.9854, PreviewURL: "https://cdn.skylinewebcams.com/live1750.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/liguria/genova/vernazzola.html", Source: "italy-public"},
	{ID: "it:genova-camogli", Title: "Camogli · Golfo Paradiso", City: "Camogli", Region: "Liguria", Country: "IT", Category: "Porto / Mare", Lat: 44.3490, Lon: 9.1544, PreviewURL: "https://cdn.skylinewebcams.com/live520.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/liguria/genova/camogli.html", Source: "italy-public"},
	{ID: "it:napoli-maschio", Title: "Napoli · Maschio Angioino & Golfo", City: "Napoli", Region: "Campania", Country: "IT", Category: "Città / Porto", Lat: 40.8385, Lon: 14.2537, PreviewURL: "https://cdn.skylinewebcams.com/live3716.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/campania/napoli/castel-nuovo-maschio-angioino.html", Source: "italy-public"},
	{ID: "it:napoli-posillipo", Title: "Napoli · Posillipo & Vesuvio", City: "Napoli", Region: "Campania", Country: "IT", Category: "Mare / Panorama", Lat: 40.8124, Lon: 14.2059, PreviewURL: "https://cdn.skylinewebcams.com/live1248.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/campania/napoli/napoli-posillipo.html", Source: "italy-public"},
	{ID: "it:bologna-maggiore", Title: "Bologna · Torri degli Asinelli e Garisenda", City: "Bologna", Region: "Emilia-Romagna", Country: "IT", Category: "Città / Centro", Lat: 44.4942, Lon: 11.3465, PreviewURL: "https://cdn.skylinewebcams.com/live23.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/emilia-romagna/bologna/bologna-torre-degli-asinelli.html", Source: "italy-public"},
	{ID: "it:courmayeur-bianco", Title: "Courmayeur · Val Ferret & Monte Bianco", City: "Courmayeur", Region: "Valle d'Aosta", Country: "IT", Category: "Montagna / Meteo", Lat: 45.7969, Lon: 6.9689, PreviewURL: "https://cdn.skylinewebcams.com/live282.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/valle-daosta/aosta/courmayeur-val-ferret.html", Source: "italy-public"},
	{ID: "it:cervinia", Title: "Breuil-Cervinia · Monte Cervino", City: "Valtournenche", Region: "Valle d'Aosta", Country: "IT", Category: "Montagna / Sci", Lat: 45.9344, Lon: 7.6311, PreviewURL: "https://cdn.skylinewebcams.com/live1181.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/valle-daosta/aosta/breuil-cervinia-valtournenche.html", Source: "italy-public"},
	{ID: "it:palermo-mondello", Title: "Palermo · Spiaggia di Mondello", City: "Palermo", Region: "Sicilia", Country: "IT", Category: "Mare / Spiaggia", Lat: 38.2063, Lon: 13.3249, PreviewURL: "https://cdn.skylinewebcams.com/live571.jpg", ExternalURL: "https://www.skylinewebcams.com/it/webcam/italia/sicilia/palermo/spiaggia-mondello.html", Source: "italy-public"},
}

// WebcamPreview stores a cached webcam image payload and its HTTP Content-Type.
type WebcamPreview struct {
	Data        []byte
	ContentType string
}

type windyWebcamItem struct {
	WebcamID   int `json:"webcamId"`
	Title      string `json:"title"`
	Categories []struct {
		Name string `json:"name"`
	} `json:"categories"`
	Location *struct {
		City        string   `json:"city"`
		Region      string   `json:"region"`
		CountryCode string   `json:"country_code"`
		Latitude    *float64 `json:"latitude"`
		Longitude   *float64 `json:"longitude"`
	} `json:"location"`
	Images *struct {
		Current *struct {
			Preview   string `json:"preview"`
			Icon      string `json:"icon"`
			Thumbnail string `json:"thumbnail"`
		} `json:"current"`
	} `json:"images"`
	Player *struct {
		Live string `json:"live"`
		Day  string `json:"day"`
	} `json:"player"`
	URLs *struct {
		Detail string `json:"detail"`
	} `json:"urls"`
}

// WebcamOption configures a WebcamService instance.
type WebcamOption func(*WebcamService)

// WithWebcamWindyKey sets the optional Windy Webcams API v3 key.
func WithWebcamWindyKey(key string) WebcamOption {
	return func(s *WebcamService) {
		s.windyKey = strings.TrimSpace(key)
	}
}

// WithWebcamHTTPClient sets a custom HTTP client for WebcamService.
func WithWebcamHTTPClient(client *http.Client) WebcamOption {
	return func(s *WebcamService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithWebcamURLs overrides upstream webcam API endpoints (intended for unit tests).
func WithWebcamURLs(torinoMeteoAPI, openDataHubAPI, windyAPIBase string) WebcamOption {
	return func(s *WebcamService) {
		if torinoMeteoAPI != "" {
			s.torinoMeteoAPI = torinoMeteoAPI
		}
		if openDataHubAPI != "" {
			s.openDataHubAPI = openDataHubAPI
		}
		if windyAPIBase != "" {
			s.windyAPIBase = strings.TrimRight(windyAPIBase, "/")
		}
	}
}

// WebcamService combines curated Italian baseline webcams with TorinoMeteo, OpenDataHub, and optional Windy feeds.
type WebcamService struct {
	client         *http.Client
	windyKey       string
	windyAPIBase   string
	torinoMeteoAPI string
	openDataHubAPI string

	mu                   sync.RWMutex
	byID                 map[string]models.WebcamRecord
	torinoMeteoItems     []models.WebcamRecord
	torinoMeteoFetchedAt time.Time
	openDataHubItems     []models.WebcamRecord
	openDataHubFetchedAt time.Time

	tmMu         sync.Mutex
	odhMu        sync.Mutex
	cellCache    *ttlLRUCache[string, []models.WebcamRecord]
	previewCache *ttlLRUCache[string, WebcamPreview]
}

// NewWebcamService creates a WebcamService pre-populated with curated Italian webcams.
func NewWebcamService(opts ...WebcamOption) *WebcamService {
	nowMs := time.Now().UnixMilli()
	byID := make(map[string]models.WebcamRecord, len(BaselineItalyWebcams))
	for _, c := range BaselineItalyWebcams {
		c.UpdatedAt = nowMs
		byID[c.ID] = c
	}

	s := &WebcamService{
		client:         newDefaultHTTPClient(6500 * time.Millisecond),
		windyKey:       strings.TrimSpace(os.Getenv("WINDY_API_KEY")),
		windyAPIBase:   defaultWindyAPIBase,
		torinoMeteoAPI: defaultTorinoMeteoWebcamAPI,
		openDataHubAPI: defaultOpenDataHubWebcamAPI,
		byID:           byID,
		cellCache:      newTTLLRUCache[string, []models.WebcamRecord](200),
		previewCache:   newTTLLRUCache[string, WebcamPreview](maxWebcamPreviewCache),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func (s *WebcamService) mapWindyWebcam(cam windyWebcamItem, nowMs int64) (models.WebcamRecord, bool) {
	if cam.WebcamID == 0 || cam.Location == nil || cam.Location.Latitude == nil || cam.Location.Longitude == nil {
		return models.WebcamRecord{}, false
	}
	title := strings.TrimSpace(cam.Title)
	if title == "" {
		title = fmt.Sprintf("Webcam #%d", cam.WebcamID)
	}
	country := cam.Location.CountryCode
	if country == "" {
		country = "IT"
	}
	category := "Live Cam"
	if len(cam.Categories) > 0 && cam.Categories[0].Name != "" {
		category = cam.Categories[0].Name
	}
	var previewURL, playerURL, externalURL string
	if cam.Images != nil && cam.Images.Current != nil {
		previewURL = firstNonEmpty(cam.Images.Current.Preview, cam.Images.Current.Thumbnail)
	}
	if cam.Player != nil {
		playerURL = firstNonEmpty(cam.Player.Live, cam.Player.Day)
	}
	if cam.URLs != nil {
		externalURL = cam.URLs.Detail
	}

	rec := models.WebcamRecord{
		ID:          fmt.Sprintf("windy:%d", cam.WebcamID),
		Title:       title,
		City:        cam.Location.City,
		Region:      cam.Location.Region,
		Country:     country,
		Category:    category,
		Lat:         *cam.Location.Latitude,
		Lon:         *cam.Location.Longitude,
		PreviewURL:  previewURL,
		PlayerURL:   playerURL,
		ExternalURL: externalURL,
		Source:      "windy",
		UpdatedAt:   nowMs,
	}
	s.mu.Lock()
	s.byID[rec.ID] = rec
	s.mu.Unlock()
	return rec, true
}

func (s *WebcamService) ensureTorinoMeteo(ctx context.Context) {
	s.tmMu.Lock()
	defer s.tmMu.Unlock()

	s.mu.RLock()
	fresh := time.Since(s.torinoMeteoFetchedAt) < torinoMeteoCacheTTL && len(s.torinoMeteoItems) > 0
	s.mu.RUnlock()
	if fresh {
		return
	}

	s.mu.Lock()
	s.torinoMeteoFetchedAt = time.Now()
	s.mu.Unlock()

	var payload struct {
		Items []struct {
			ID           int      `json:"id"`
			PageTitle    string   `json:"page_title"`
			SubDomain    string   `json:"sub_domain"`
			View         string   `json:"view"`
			StreamURL    string   `json:"stream_url"`
			MapCenterLat *float64 `json:"mapcenter_lat"`
			MapCenterLon *float64 `json:"mapcenter_lon"`
			TMSlug       string   `json:"tm_slug"`
		} `json:"items"`
	}
	headers := map[string]string{"User-Agent": "GlobalTransit3D/1.0", "Accept": "application/json"}
	if !fetchJSON(ctx, s.client, s.torinoMeteoAPI, headers, 5*time.Second, &payload) {
		return
	}

	nowMs := time.Now().UnixMilli()
	items := make([]models.WebcamRecord, 0, len(payload.Items))
	for _, cam := range payload.Items {
		if cam.ID == 0 || cam.MapCenterLat == nil || cam.MapCenterLon == nil {
			continue
		}
		city := strings.TrimSpace(cam.PageTitle)
		if city == "" {
			city = fmt.Sprintf("TorinoMeteo #%d", cam.ID)
		}
		viewSuffix := ""
		if v := strings.TrimSpace(cam.View); v != "" {
			viewSuffix = " · " + v
		}
		externalURL := "https://www.torinometeo.org/webcam/"
		if cam.SubDomain != "" {
			externalURL = "https://" + cam.SubDomain + ".cam.torinometeo.org/"
		} else if cam.TMSlug != "" && cam.TMSlug != "NULL" {
			externalURL = "https://www.torinometeo.org/webcam/" + cam.TMSlug + "/"
		}
		var playerURL string
		if sid := strings.TrimSpace(cam.StreamURL); youtubeStreamIDRe.MatchString(sid) {
			playerURL = "https://www.youtube.com/embed/live_stream?channel=" + url.QueryEscape(sid)
		}
		category := "Piemonte / Meteo"
		if strings.Contains(strings.ToLower(city), "torino") {
			category = "Città / Meteo"
		}
		previewBase := strings.TrimRight(s.torinoMeteoAPI, "/")
		items = append(items, models.WebcamRecord{
			ID:          fmt.Sprintf("tm:%d", cam.ID),
			Title:       city + viewSuffix,
			City:        city,
			Region:      "Piemonte",
			Country:     "IT",
			Category:    category,
			Lat:         *cam.MapCenterLat,
			Lon:         *cam.MapCenterLon,
			PreviewURL:  fmt.Sprintf("%s/%d/last/", previewBase, cam.ID),
			PlayerURL:   playerURL,
			ExternalURL: externalURL,
			Source:      "torinometeo",
			UpdatedAt:   nowMs,
		})
	}
	if len(items) > 0 {
		s.mu.Lock()
		s.torinoMeteoItems = items
		for _, rec := range items {
			s.byID[rec.ID] = rec
		}
		s.mu.Unlock()
	}
}

func (s *WebcamService) ensureOpenDataHub(ctx context.Context) {
	s.odhMu.Lock()
	defer s.odhMu.Unlock()

	s.mu.RLock()
	fresh := time.Since(s.openDataHubFetchedAt) < openDataHubWebcamTTL && len(s.openDataHubItems) > 0
	s.mu.RUnlock()
	if fresh {
		return
	}

	s.mu.Lock()
	s.openDataHubFetchedAt = time.Now()
	s.mu.Unlock()

	var payload struct {
		Items []struct {
			ID     string `json:"Id"`
			Active *bool  `json:"Active"`
			Detail *struct {
				IT *struct{ Title string `json:"Title"` } `json:"it"`
				EN *struct{ Title string `json:"Title"` } `json:"en"`
				DE *struct{ Title string `json:"Title"` } `json:"de"`
			} `json:"Detail"`
			GpsInfo []struct {
				Latitude  *float64 `json:"Latitude"`
				Longitude *float64 `json:"Longitude"`
			} `json:"GpsInfo"`
			ImageGallery []struct {
				ImageURL string `json:"ImageUrl"`
			} `json:"ImageGallery"`
			WebCamProperties *struct {
				WebcamURL  string `json:"WebcamUrl"`
				PreviewURL string `json:"PreviewUrl"`
			} `json:"WebCamProperties"`
		} `json:"Items"`
	}
	headers := map[string]string{"User-Agent": "GlobalTransit3D/1.0", "Accept": "application/json"}
	if !fetchJSON(ctx, s.client, s.openDataHubAPI, headers, 6*time.Second, &payload) {
		return
	}

	nowMs := time.Now().UnixMilli()
	items := make([]models.WebcamRecord, 0, len(payload.Items))
	for _, cam := range payload.Items {
		if (cam.Active != nil && !*cam.Active) || cam.ID == "" || len(cam.GpsInfo) == 0 {
			continue
		}
		gps := cam.GpsInfo[0]
		if gps.Latitude == nil || gps.Longitude == nil {
			continue
		}
		var previewURL, externalURL string
		if cam.WebCamProperties != nil {
			previewURL = cam.WebCamProperties.PreviewURL
			externalURL = cam.WebCamProperties.WebcamURL
		}
		if previewURL == "" && len(cam.ImageGallery) > 0 {
			previewURL = cam.ImageGallery[0].ImageURL
		}
		if previewURL == "" {
			continue
		}
		var title string
		if cam.Detail != nil {
			if cam.Detail.IT != nil {
				title = cam.Detail.IT.Title
			}
			if title == "" && cam.Detail.EN != nil {
				title = cam.Detail.EN.Title
			}
			if title == "" && cam.Detail.DE != nil {
				title = cam.Detail.DE.Title
			}
		}
		title = strings.TrimSpace(firstNonEmpty(title, cam.ID))

		items = append(items, models.WebcamRecord{
			ID:          "odh:" + cam.ID,
			Title:       title,
			Region:      "Trentino-Alto Adige",
			Country:     "IT",
			Category:    "Alpi / Meteo",
			Lat:         *gps.Latitude,
			Lon:         *gps.Longitude,
			PreviewURL:  previewURL,
			ExternalURL: externalURL,
			Source:      "opendatahub",
			UpdatedAt:   nowMs,
		})
	}
	if len(items) > 0 {
		s.mu.Lock()
		s.openDataHubItems = items
		for _, rec := range items {
			s.byID[rec.ID] = rec
		}
		s.mu.Unlock()
	}
}

func (s *WebcamService) fetchWindyForBBox(ctx context.Context, bbox models.BoundingBox) []models.WebcamRecord {
	if s.windyKey == "" {
		return nil
	}
	centerLat := (bbox.MinLat + bbox.MaxLat) / 2.0
	centerLon := (bbox.MinLon + bbox.MaxLon) / 2.0
	cellKey := fmt.Sprintf("%.1f,%.1f", centerLat, centerLon)
	now := time.Now()
	if cached, ok := s.cellCache.Get(cellKey, now); ok {
		return cached
	}

	diagKm := geo.HaversineMeters(bbox.MinLat, bbox.MinLon, bbox.MaxLat, bbox.MaxLon) / 2000.0
	radiusKm := int(geo.Clamp(float64(int(diagKm+0.5)), 25, 250))

	targetURL := fmt.Sprintf("%s?include=location,images,player,urls&limit=50&nearby=%.4f,%.4f,%d", s.windyAPIBase, centerLat, centerLon, radiusKm)
	headers := map[string]string{
		"x-windy-api-key": s.windyKey,
		"Accept":          "application/json",
	}
	var payload struct {
		Webcams []windyWebcamItem `json:"webcams"`
	}
	if !fetchJSON(ctx, s.client, targetURL, headers, 5*time.Second, &payload) {
		return nil
	}
	nowMs := now.UnixMilli()
	mapped := make([]models.WebcamRecord, 0, len(payload.Webcams))
	for _, w := range payload.Webcams {
		if rec, ok := s.mapWindyWebcam(w, nowMs); ok {
			mapped = append(mapped, rec)
		}
	}
	s.cellCache.Set(cellKey, mapped, now.Add(webcamCellCacheTTL))
	return mapped
}

// GetWebcamsInBounds returns baseline, TorinoMeteo, OpenDataHub, and optional Windy webcams within bbox.
func (s *WebcamService) GetWebcamsInBounds(
	ctx context.Context,
	bbox models.BoundingBox,
	maxItems int,
) []models.WebcamRecord {
	if ctx == nil {
		ctx = context.Background()
	}
	if maxItems <= 0 {
		maxItems = 180
	}

	var windyItems []models.WebcamRecord
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		s.ensureTorinoMeteo(ctx)
	}()
	go func() {
		defer wg.Done()
		s.ensureOpenDataHub(ctx)
	}()
	go func() {
		defer wg.Done()
		windyItems = s.fetchWindyForBBox(ctx, bbox)
	}()
	wg.Wait()

	nowMs := time.Now().UnixMilli()
	merged := make([]models.WebcamRecord, 0, 32)
	seen := make(map[string]struct{}, 32)
	addIfInside := func(rec models.WebcamRecord) {
		if !geo.BBoxContains(bbox, rec.Lat, rec.Lon) {
			return
		}
		if _, dup := seen[rec.ID]; dup {
			return
		}
		seen[rec.ID] = struct{}{}
		merged = append(merged, rec)
	}

	for _, c := range BaselineItalyWebcams {
		c.UpdatedAt = nowMs
		addIfInside(c)
	}
	s.mu.RLock()
	tmItems := s.torinoMeteoItems
	odhItems := s.openDataHubItems
	s.mu.RUnlock()

	for _, c := range tmItems {
		addIfInside(c)
	}
	for _, c := range odhItems {
		addIfInside(c)
	}
	for _, c := range windyItems {
		addIfInside(c)
	}
	if len(merged) > maxItems {
		merged = merged[:maxItems]
	}
	return merged
}

// SearchWebcams searches baseline and cached webcams by title, city, or region.
func (s *WebcamService) SearchWebcams(query string, limit int) []models.WebcamRecord {
	if limit <= 0 {
		limit = 5
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if len(q) < 2 {
		return []models.WebcamRecord{}
	}
	tokens := strings.Fields(q)
	if len(tokens) == 0 {
		return []models.WebcamRecord{}
	}

	nowMs := time.Now().UnixMilli()
	s.mu.RLock()
	tmItems := s.torinoMeteoItems
	odhItems := s.openDataHubItems
	s.mu.RUnlock()

	results := make([]models.WebcamRecord, 0, limit)
	seen := make(map[string]struct{}, limit)
	checkList := func(list []models.WebcamRecord, refreshTS bool) bool {
		for _, cam := range list {
			if _, dup := seen[cam.ID]; dup {
				continue
			}
			hay := strings.ToLower(cam.Title + " " + cam.City + " " + cam.Region)
			allMatch := true
			for _, t := range tokens {
				if !strings.Contains(hay, t) {
					allMatch = false
					break
				}
			}
			if !allMatch {
				continue
			}
			seen[cam.ID] = struct{}{}
			if refreshTS {
				cam.UpdatedAt = nowMs
			}
			results = append(results, cam)
			if len(results) >= limit {
				return true
			}
		}
		return false
	}

	if checkList(BaselineItalyWebcams, true) {
		return results
	}
	if checkList(tmItems, false) {
		return results
	}
	checkList(odhItems, false)
	return results
}

// GetWebcamByID resolves a single webcam by ID, refreshing Windy/TorinoMeteo/OpenDataHub if needed.
func (s *WebcamService) GetWebcamByID(ctx context.Context, id string) (models.WebcamRecord, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.HasPrefix(id, "windy:") && s.windyKey != "" {
		numID := strings.TrimPrefix(id, "windy:")
		targetURL := fmt.Sprintf("%s/%s?include=location,images,player,urls", s.windyAPIBase, url.PathEscape(numID))
		headers := map[string]string{
			"x-windy-api-key": s.windyKey,
			"Accept":          "application/json",
		}
		var cam windyWebcamItem
		if fetchJSON(ctx, s.client, targetURL, headers, 4500*time.Millisecond, &cam) {
			if refreshed, ok := s.mapWindyWebcam(cam, time.Now().UnixMilli()); ok {
				return refreshed, true
			}
		}
	}
	s.mu.RLock()
	hasTM := len(s.torinoMeteoItems) > 0
	hasODH := len(s.openDataHubItems) > 0
	s.mu.RUnlock()

	if strings.HasPrefix(id, "tm:") && !hasTM {
		s.ensureTorinoMeteo(ctx)
	} else if strings.HasPrefix(id, "odh:") && !hasODH {
		s.ensureOpenDataHub(ctx)
	}

	s.mu.RLock()
	cam, ok := s.byID[id]
	s.mu.RUnlock()
	return cam, ok
}

// FetchWebcamPreview fetches and caches the live image preview bytes for a webcam.
func (s *WebcamService) FetchWebcamPreview(
	ctx context.Context,
	id string,
	bypassCache bool,
) (*WebcamPreview, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	cam, ok := s.GetWebcamByID(ctx, id)
	if !ok || cam.PreviewURL == "" {
		return nil, false
	}

	now := time.Now()
	if !bypassCache {
		if cached, hit := s.previewCache.Get(id, now); hit {
			cp := cached
			return &cp, true
		}
	}

	headers := map[string]string{
		"User-Agent": "Mozilla/5.0 (compatible; GlobalTransit3D/1.0)",
		"Accept":     "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
	}
	status, respHeaders, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, cam.PreviewURL, headers, nil, 6500*time.Millisecond, webcamPreviewMaxBytes)
	if err != nil || status < 200 || status >= 300 || len(raw) == 0 {
		if stale, hasStale := s.previewCache.GetStale(id); hasStale {
			cp := stale
			return &cp, true
		}
		return nil, false
	}

	contentType := "image/jpeg"
	if respHeaders != nil {
		if ct := respHeaders.Get("Content-Type"); ct != "" {
			contentType = ct
		}
	}
	if !strings.HasPrefix(strings.ToLower(contentType), "image/") {
		return nil, false
	}

	preview := WebcamPreview{Data: raw, ContentType: contentType}
	s.previewCache.Set(id, preview, now.Add(webcamPreviewCacheTTL))
	return &preview, true
}
