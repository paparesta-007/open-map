package config

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"livetracking-backend/internal/models"
)

type AppConfig struct {
	Port                  int
	CORSOrigin            string
	VehicleTTLMs          int64
	BroadcastIntervalMs   int64
	GTFSCacheDir          string
	GTFSSqliteEnabled     bool
	GTFSPrewarmAll        bool
	ScheduleAllowlist     map[string]struct{}
	EnableScheduleWorker  bool
	LazyFuelService       bool
	WindyAPIKey           string
	FeedsDir              string
}

type ClassificationRuleJSON struct {
	Routes           []string           `json:"routes,omitempty"`
	RoutePrefix      string             `json:"routePrefix,omitempty"`
	RouteRegex       string             `json:"routeRegex,omitempty"`
	GTFSRouteTypes   []int              `json:"gtfsRouteTypes,omitempty"`
	Type             models.VehicleType `json:"type"`
	StripPrefixRegex string             `json:"stripPrefixRegex,omitempty"`
	FixedCleanRoute  string             `json:"fixedCleanRoute,omitempty"`
	CallsignPrefix   string             `json:"callsignPrefix,omitempty"`
}

type FeedClassificationJSON struct {
	StripSuffixRegex      string                   `json:"stripSuffixRegex,omitempty"`
	StripPrefixRegex      string                   `json:"stripPrefixRegex,omitempty"`
	CleanRouteRegex       string                   `json:"cleanRouteRegex,omitempty"`
	CleanRouteReplacement *string                  `json:"cleanRouteReplacement,omitempty"`
	RouteFromLabelRegex   string                   `json:"routeFromLabelRegex,omitempty"`
	FixedCleanRoute       string                   `json:"fixedCleanRoute,omitempty"`
	FixedFallbackRoute    string                   `json:"fixedFallbackRoute,omitempty"`
	DefaultCallsignPrefix string                   `json:"defaultCallsignPrefix,omitempty"`
	UseRawLabelAsCallsign bool                     `json:"useRawLabelAsCallsign,omitempty"`
	FirstTokenAsClean     bool                     `json:"firstTokenAsCleanRoute,omitempty"`
	Rules                 []ClassificationRuleJSON `json:"rules,omitempty"`
}

type FeedScheduleJSON struct {
	Mode               string `json:"mode,omitempty"`
	OverlayFeedID      string `json:"overlayFeedId,omitempty"`
	MaxSurfaceVehicles int    `json:"maxSurfaceVehicles,omitempty"`
	LoadPriority       int    `json:"loadPriority,omitempty"`
}

type FeedDefinitionJSON struct {
	ID             string                  `json:"id"`
	Enabled        *bool                   `json:"enabled,omitempty"`
	Operator       string                  `json:"operator"`
	City           string                  `json:"city"`
	Country        string                  `json:"country,omitempty"`
	ProviderType   string                  `json:"providerType"`
	Parser         string                  `json:"parser,omitempty"`
	URL            string                  `json:"url,omitempty"`
	FallbackURL    string                  `json:"fallbackUrl,omitempty"`
	StaticGTFSURL  string                  `json:"staticGtfsUrl,omitempty"`
	TripUpdatesURL string                  `json:"tripUpdatesUrl,omitempty"`
	HeadersPreset  string                  `json:"headersPreset,omitempty"`
	Headers        map[string]string       `json:"headers,omitempty"`
	DefaultType    models.VehicleType      `json:"defaultType"`
	CoverageBBox   *models.BoundingBox     `json:"coverageBbox,omitempty"`
	Classification *FeedClassificationJSON `json:"classification,omitempty"`
	Schedule       *FeedScheduleJSON       `json:"schedule,omitempty"`
	TfLLines       []string                `json:"tflLines,omitempty"`
}

type ClassificationResult struct {
	Type       models.VehicleType
	CleanRoute string
	Callsign   string
}

type compiledRule struct {
	raw            ClassificationRuleJSON
	routesUpper    map[string]struct{}
	routeRegexObj  *regexp.Regexp
	stripPrefixObj *regexp.Regexp
	gtfsTypes      map[int]struct{}
}

type FeedClassifier struct {
	def               FeedDefinitionJSON
	stripSuffixRe     *regexp.Regexp
	stripPrefixRe     *regexp.Regexp
	cleanRouteRe      *regexp.Regexp
	routeFromLabelRe  *regexp.Regexp
	compiledRules     []compiledRule
}

type TransitFeedConfig struct {
	ID             string
	Operator       string
	City           string
	Country        string
	ProviderType   string
	Parser         string
	URL            string
	FallbackURL    string
	StaticGTFSURL  string
	TripUpdatesURL string
	Headers        map[string]string
	DefaultType    models.VehicleType
	CoverageBBox   *models.BoundingBox
	Schedule       *FeedScheduleJSON
	TfLLines       []string
	Classification *FeedClassificationJSON
	Classifier     *FeedClassifier
}

type FeedRegistry struct {
	AllDefinitions  []FeedDefinitionJSON
	AllByID         map[string]*TransitFeedConfig
	RealtimeFeeds   []*TransitFeedConfig
	ScheduleFeeds   []*TransitFeedConfig
	TfLFeeds        []*TransitFeedConfig
	CoverageBoxes   []CoverageBoxEntry
}

type CoverageBoxEntry struct {
	FeedID string
	BBox   models.BoundingBox
}

var digits4PlusRe = regexp.MustCompile(`^\d{4,}$`)

func compileCaseInsensitiveRegex(pattern string) (*regexp.Regexp, error) {
	if strings.TrimSpace(pattern) == "" {
		return nil, nil
	}
	// Translate JS positive lookahead (?=-) in e.g. "^([A-Z]\d+[a-z]?)(?=-)" to RE2-compatible match
	fixed := strings.ReplaceAll(pattern, `(?=-)`, `-`)
	return regexp.Compile(`(?i)` + fixed)
}

func BuildFeedClassifier(def FeedDefinitionJSON) *FeedClassifier {
	fc := &FeedClassifier{def: def}
	if def.Classification == nil {
		return fc
	}
	cfg := def.Classification
	fc.stripSuffixRe, _ = compileCaseInsensitiveRegex(cfg.StripSuffixRegex)
	fc.stripPrefixRe, _ = compileCaseInsensitiveRegex(cfg.StripPrefixRegex)
	fc.cleanRouteRe, _ = compileCaseInsensitiveRegex(cfg.CleanRouteRegex)
	fc.routeFromLabelRe, _ = compileCaseInsensitiveRegex(cfg.RouteFromLabelRegex)

	for _, r := range cfg.Rules {
		cr := compiledRule{raw: r}
		if len(r.Routes) > 0 {
			cr.routesUpper = make(map[string]struct{}, len(r.Routes))
			for _, route := range r.Routes {
				cr.routesUpper[strings.ToUpper(strings.TrimSpace(route))] = struct{}{}
			}
		}
		if len(r.GTFSRouteTypes) > 0 {
			cr.gtfsTypes = make(map[int]struct{}, len(r.GTFSRouteTypes))
			for _, t := range r.GTFSRouteTypes {
				cr.gtfsTypes[t] = struct{}{}
			}
		}
		cr.routeRegexObj, _ = compileCaseInsensitiveRegex(r.RouteRegex)
		cr.stripPrefixObj, _ = compileCaseInsensitiveRegex(r.StripPrefixRegex)
		fc.compiledRules = append(fc.compiledRules, cr)
	}
	return fc
}

func MapGTFSRouteType(gtfsRouteType *int) (models.VehicleType, bool) {
	if gtfsRouteType == nil {
		return "", false
	}
	t := *gtfsRouteType
	switch {
	case t == 1 || (t >= 400 && t < 500):
		return models.VehicleMetro, true
	case t == 0 || (t >= 900 && t < 1000):
		return models.VehicleTram, true
	case t == 2 || (t >= 100 && t < 200):
		return models.VehicleTrain, true
	case t == 4 || (t >= 1000 && t < 1300):
		return models.VehicleShip, true
	case t == 3 || (t >= 700 && t < 800):
		return models.VehicleBus, true
	default:
		return "", false
	}
}

func (fc *FeedClassifier) Classify(rawRouteID, rawLabel string, gtfsRouteType *int) ClassificationResult {
	clean := strings.TrimSpace(rawRouteID)
	labelTrimmed := strings.TrimSpace(rawLabel)
	cfg := fc.def.Classification

	if clean == "" && fc.routeFromLabelRe != nil && labelTrimmed != "" {
		if m := fc.routeFromLabelRe.FindStringSubmatch(labelTrimmed); len(m) > 1 {
			clean = strings.TrimSpace(m[1])
		}
	}
	if clean != "" && fc.cleanRouteRe != nil && cfg != nil && cfg.CleanRouteReplacement != nil {
		if fc.cleanRouteRe.MatchString(clean) {
			clean = strings.TrimSpace(fc.cleanRouteRe.ReplaceAllString(clean, *cfg.CleanRouteReplacement))
		}
	}
	if fc.stripSuffixRe != nil {
		clean = strings.TrimSpace(fc.stripSuffixRe.ReplaceAllString(clean, ""))
	}
	if fc.stripPrefixRe != nil {
		clean = strings.TrimSpace(fc.stripPrefixRe.ReplaceAllString(clean, ""))
	}

	upper := strings.ToUpper(clean)

	if cfg != nil && cfg.UseRawLabelAsCallsign {
		var cleanRoute string
		switch {
		case cfg.FixedCleanRoute != "":
			cleanRoute = cfg.FixedCleanRoute
		case clean != "" && len(clean) <= 6 && !digits4PlusRe.MatchString(clean):
			cleanRoute = clean
		case cfg.FirstTokenAsClean:
			parts := strings.Fields(labelTrimmed)
			if len(parts) > 0 {
				cleanRoute = parts[0]
			} else {
				cleanRoute = clean
			}
		default:
			cleanRoute = clean
		}
		cs := labelTrimmed
		if cs == "" {
			cs = fc.def.Operator
		}
		return ClassificationResult{
			Type:       fc.def.DefaultType,
			CleanRoute: cleanRoute,
			Callsign:   cs,
		}
	}

	for _, cr := range fc.compiledRules {
		matched := false
		if cr.routesUpper != nil {
			_, matched = cr.routesUpper[upper]
		}
		if !matched && cr.raw.RoutePrefix != "" && strings.HasPrefix(upper, strings.ToUpper(cr.raw.RoutePrefix)) {
			matched = true
		}
		if !matched && cr.routeRegexObj != nil && cr.routeRegexObj.MatchString(clean) {
			matched = true
		}
		if !matched && cr.gtfsTypes != nil && gtfsRouteType != nil {
			_, matched = cr.gtfsTypes[*gtfsRouteType]
		}
		if !matched {
			continue
		}

		ruleClean := clean
		if cr.stripPrefixObj != nil {
			ruleClean = strings.TrimSpace(cr.stripPrefixObj.ReplaceAllString(ruleClean, ""))
		}
		lineOut := cr.raw.FixedCleanRoute
		if lineOut == "" {
			lineOut = ruleClean
		}
		if lineOut == "" {
			lineOut = clean
		}
		prefix := ""
		if cr.raw.CallsignPrefix != "" {
			prefix = cr.raw.CallsignPrefix + " "
		}
		basePart := lineOut
		if basePart == "" {
			basePart = labelTrimmed
		}
		if basePart == "" {
			basePart = fc.def.Operator
		}
		baseTitle := strings.TrimSpace(prefix + basePart)
		needsLabelSuffix := ""
		if (cr.raw.Type == models.VehicleMetro || cr.raw.Type == models.VehicleTram) && labelTrimmed != "" && labelTrimmed != lineOut {
			needsLabelSuffix = " · " + labelTrimmed
		}
		return ClassificationResult{
			Type:       cr.raw.Type,
			CleanRoute: lineOut,
			Callsign:   baseTitle + needsLabelSuffix,
		}
	}

	resolvedType := fc.def.DefaultType
	if mapped, ok := MapGTFSRouteType(gtfsRouteType); ok {
		resolvedType = mapped
	}
	outClean := clean
	if outClean == "" && cfg != nil {
		outClean = cfg.FixedFallbackRoute
	}

	var prefix string
	switch resolvedType {
	case models.VehicleMetro:
		prefix = "Metro"
	case models.VehicleTram:
		prefix = "Tram"
	default:
		if cfg != nil && cfg.DefaultCallsignPrefix != "" {
			prefix = cfg.DefaultCallsignPrefix
		} else {
			prefix = fc.def.Operator
		}
	}

	callsign := labelTrimmed
	if outClean != "" {
		callsign = strings.TrimSpace(prefix + " " + outClean)
	} else if callsign == "" {
		callsign = fc.def.Operator
	}
	return ClassificationResult{
		Type:       resolvedType,
		CleanRoute: outClean,
		Callsign:   callsign,
	}
}

func LoadDotEnvIfPresent(paths ...string) {
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			eq := strings.IndexByte(line, '=')
			if eq <= 0 {
				continue
			}
			k := strings.TrimSpace(line[:eq])
			v := strings.TrimSpace(line[eq+1:])
			v = strings.Trim(v, `"'`)
			if _, exists := os.LookupEnv(k); !exists {
				_ = os.Setenv(k, v)
			}
		}
		_ = f.Close()
	}
}

func envInt(name string, def int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return def
	}
	if n, err := strconv.Atoi(raw); err == nil {
		return n
	}
	return def
}

func LoadAppConfig() AppConfig {
	LoadDotEnvIfPresent(".env", "../backend/.env", "backend/.env")

	cacheDir := strings.TrimSpace(os.Getenv("GTFS_CACHE_DIR"))
	if cacheDir == "" {
		cacheDir = filepath.Join(".", ".cache", "gtfs")
		if _, err := os.Stat(filepath.Join("..", "backend", ".cache", "gtfs")); err == nil {
			cacheDir = filepath.Join("..", "backend", ".cache", "gtfs")
		} else if _, err := os.Stat(filepath.Join("backend", ".cache", "gtfs")); err == nil {
			cacheDir = filepath.Join("backend", ".cache", "gtfs")
		}
	}

	corsOrigin := strings.TrimSpace(os.Getenv("CORS_ORIGIN"))
	if corsOrigin == "" {
		corsOrigin = "http://localhost:5173"
	}

	allowlist := make(map[string]struct{})
	if raw := strings.TrimSpace(os.Getenv("SCHEDULE_FEEDS_ALLOWLIST")); raw != "" {
		for _, tok := range strings.Split(raw, ",") {
			if id := strings.TrimSpace(tok); id != "" {
				allowlist[id] = struct{}{}
			}
		}
	}

	return AppConfig{
		Port:                 envInt("PORT", 4000),
		CORSOrigin:           corsOrigin,
		VehicleTTLMs:         int64(envInt("VEHICLE_TTL_MS", 120_000)),
		BroadcastIntervalMs:  int64(envInt("BROADCAST_INTERVAL_MS", 2_000)),
		GTFSCacheDir:         cacheDir,
		GTFSSqliteEnabled:    os.Getenv("GTFS_SQLITE_ENABLED") != "false" && os.Getenv("GTFS_DISK_CACHE") != "false",
		GTFSPrewarmAll:       os.Getenv("GTFS_PREWARM_ALL") == "true",
		ScheduleAllowlist:    allowlist,
		EnableScheduleWorker: os.Getenv("ENABLE_SCHEDULE_WORKER") != "false",
		LazyFuelService:      os.Getenv("LAZY_FUEL_SERVICE") == "true",
		WindyAPIKey:          strings.TrimSpace(os.Getenv("WINDY_API_KEY")),
		FeedsDir:             ResolveFeedsDirectory(),
	}
}

func ResolveFeedsDirectory() string {
	if envDir := strings.TrimSpace(os.Getenv("FEEDS_DIR")); envDir != "" {
		if st, err := os.Stat(envDir); err == nil && st.IsDir() {
			return envDir
		}
	}
	candidates := []string{
		filepath.Join("src", "config", "feeds"),
		filepath.Join("backend", "src", "config", "feeds"),
		filepath.Join("..", "backend", "src", "config", "feeds"),
		filepath.Join("..", "..", "backend", "src", "config", "feeds"),
		filepath.Join("..", "..", "..", "backend", "src", "config", "feeds"),
		filepath.Join("configs", "feeds"),
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && st.IsDir() {
			return c
		}
	}
	return ""
}

func LoadFeedRegistry(dir string) (*FeedRegistry, error) {
	if dir == "" {
		dir = ResolveFeedsDirectory()
	}
	reg := &FeedRegistry{
		AllByID: make(map[string]*TransitFeedConfig, 64),
	}
	if dir == "" {
		return reg, fmt.Errorf("feeds directory not found")
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return reg, err
	}

	var files []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
			files = append(files, e.Name())
		}
	}
	sort.Strings(files)

	busoneHeaders := map[string]string{
		"X-BusOne-Client": "GlobalTransit3D/1.0",
		"X-BusOne-Use":    "non-commercial",
	}

	for _, f := range files {
		raw, readErr := os.ReadFile(filepath.Join(dir, f))
		if readErr != nil {
			continue
		}
		var def FeedDefinitionJSON
		if jsonErr := json.Unmarshal(raw, &def); jsonErr != nil || def.ID == "" {
			continue
		}
		if def.Enabled != nil && !*def.Enabled {
			continue
		}
		reg.AllDefinitions = append(reg.AllDefinitions, def)

		var headers map[string]string
		if def.HeadersPreset == "busone" || len(def.Headers) > 0 {
			headers = make(map[string]string, len(def.Headers)+2)
			if def.HeadersPreset == "busone" {
				for k, v := range busoneHeaders {
					headers[k] = v
				}
			}
			for k, v := range def.Headers {
				headers[k] = v
			}
		}

		url := def.URL
		if url == "" {
			url = def.StaticGTFSURL
		}

		cfg := &TransitFeedConfig{
			ID:             def.ID,
			Operator:       def.Operator,
			City:           def.City,
			Country:        def.Country,
			ProviderType:   def.ProviderType,
			Parser:         def.Parser,
			URL:            url,
			FallbackURL:    def.FallbackURL,
			StaticGTFSURL:  def.StaticGTFSURL,
			TripUpdatesURL: def.TripUpdatesURL,
			Headers:        headers,
			DefaultType:    def.DefaultType,
			CoverageBBox:   def.CoverageBBox,
			Schedule:       def.Schedule,
			TfLLines:       def.TfLLines,
			Classification: def.Classification,
			Classifier:     BuildFeedClassifier(def),
		}
		reg.AllByID[cfg.ID] = cfg

		switch cfg.ProviderType {
		case "gtfs-rt":
			if cfg.URL != "" {
				reg.RealtimeFeeds = append(reg.RealtimeFeeds, cfg)
			}
		case "gtfs-schedule":
			if cfg.StaticGTFSURL != "" {
				reg.ScheduleFeeds = append(reg.ScheduleFeeds, cfg)
			}
		case "tfl-tube":
			reg.TfLFeeds = append(reg.TfLFeeds, cfg)
		}

		if cfg.CoverageBBox != nil {
			reg.CoverageBoxes = append(reg.CoverageBoxes, CoverageBoxEntry{
				FeedID: cfg.ID,
				BBox:   *cfg.CoverageBBox,
			})
		}
	}
	return reg, nil
}
