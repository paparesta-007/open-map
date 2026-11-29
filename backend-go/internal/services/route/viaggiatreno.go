package route

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

const (
	defaultViaggiatrenoBaseURL = "http://www.viaggiatreno.it/infomobilitamobile/resteasy/viaggiatreno"
	vtStationCacheTTL          = 24 * time.Hour
	vtBoardCacheTTL            = 30 * time.Second
	vtTimeout                  = 1800 * time.Millisecond
	vtDetailTimeout            = 4000 * time.Millisecond
	vtCooldownDuration         = 45 * time.Second
	vtMaxBodyBytes             = 4 << 20
)

// ViaggiatrenoTrainHint represents live departure/arrival board metadata for an Italian rail train.
type ViaggiatrenoTrainHint struct {
	TrainNumber         string `json:"trainNumber"`
	Category            string `json:"category,omitempty"`
	Platform            string `json:"platform,omitempty"`
	ScheduledPlatform   string `json:"scheduledPlatform,omitempty"`
	ConfirmedPlatform   string `json:"confirmedPlatform,omitempty"`
	IsPlatformConfirmed bool   `json:"isPlatformConfirmed,omitempty"`
	AtPlatform          bool   `json:"atPlatform,omitempty"`
	DelayMin            *int   `json:"delayMin,omitempty"`
	DelaySec            *int   `json:"delaySec,omitempty"`
	ScheduledTimeMs     *int64 `json:"scheduledTimeMs,omitempty"`
	RealTimeMs          *int64 `json:"realTimeMs,omitempty"`
	Cancelled           bool   `json:"cancelled,omitempty"`
	Arrived             bool   `json:"arrived,omitempty"`
	Origin              string `json:"origin,omitempty"`
	Destination         string `json:"destination,omitempty"`
	Board               string `json:"board,omitempty"` // "departure", "arrival", "through"
}

// ViaggiatrenoStopStatus holds live timing and platform metadata for a single stop along a train's run.
type ViaggiatrenoStopStatus struct {
	Name                string `json:"name"`
	ScheduledTimeMs     *int64 `json:"scheduledTimeMs,omitempty"`
	RealTimeMs          *int64 `json:"realTimeMs,omitempty"`
	DelaySec            *int   `json:"delaySec,omitempty"`
	Platform            string `json:"platform,omitempty"`
	ScheduledPlatform   string `json:"scheduledPlatform,omitempty"`
	ConfirmedPlatform   string `json:"confirmedPlatform,omitempty"`
	IsPlatformConfirmed bool   `json:"isPlatformConfirmed,omitempty"`
}

// ViaggiatrenoDetailedStatus holds full live journey status from Viaggiatreno `andamentoTreno`.
type ViaggiatrenoDetailedStatus struct {
	TrainNumber          string                   `json:"trainNumber"`
	Category             string                   `json:"category,omitempty"`
	Origin               string                   `json:"origin,omitempty"`
	Destination          string                   `json:"destination,omitempty"`
	DelaySec             *int                     `json:"delaySec,omitempty"`
	Cancelled            bool                     `json:"cancelled,omitempty"`
	Arrived              bool                     `json:"arrived,omitempty"`
	LastDetectedStopName string                   `json:"lastDetectedStopName,omitempty"`
	LastDetectedTimeMs   *int64                   `json:"lastDetectedTimeMs,omitempty"`
	OfficialNotice       string                   `json:"officialNotice,omitempty"`
	AnomalyType          string                   `json:"anomalyType,omitempty"`
	Stops                []ViaggiatrenoStopStatus `json:"stops"`
}

type cachedVTStation struct {
	id        string
	expiresAt time.Time
}

type cachedVTBoard struct {
	byTrainNum map[string]ViaggiatrenoTrainHint
	expiresAt  time.Time
}

type cachedVTTrainStatus struct {
	status    *ViaggiatrenoDetailedStatus
	expiresAt time.Time
}

var (
	vtStationPrefixRe = regexp.MustCompile(`(?i)^(stazione(\s+di)?|gare(\s+de)?|bhf|fs)\s+`)
	vtNonAlnumRe      = regexp.MustCompile(`[^a-z0-9]+`)
	vtNonDigitsRe     = regexp.MustCompile(`\D+`)
	vtPlatformPreRe   = regexp.MustCompile(`(?i)^bin`)
	vtHTMLTagsRe      = regexp.MustCompile(`<[^>]*>`)
)

var exonymToItalian = map[string]string{
	"turin":    "torino",
	"milan":    "milano",
	"mailand":  "milano",
	"rome":     "roma",
	"rom":      "roma",
	"venice":   "venezia",
	"venise":   "venezia",
	"venedig":  "venezia",
	"florence": "firenze",
	"florenz":  "firenze",
	"naples":   "napoli",
	"neapel":   "napoli",
	"genoa":    "genova",
	"genes":    "genova",
	"genua":    "genova",
	"padua":    "padova",
	"padoue":   "padova",
	"mantua":   "mantova",
	"syracuse": "siracusa",
	"bologne":  "bologna",
	"verone":   "verona",
	"modene":   "modena",
	"parme":    "parma",
	"pise":     "pisa",
	"trente":   "trento",
	"bozen":    "bolzano",
}

// NormalizeStationKey normalizes station names by stripping accents, prefixes, punctuation, and mapping foreign exonyms.
func NormalizeStationKey(name string) string {
	nfd := norm.NFD.String(name)
	var b strings.Builder
	b.Grow(len(nfd))
	for _, r := range nfd {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	cleaned := vtStationPrefixRe.ReplaceAllString(b.String(), "")
	cleaned = strings.TrimSpace(vtNonAlnumRe.ReplaceAllString(cleaned, " "))
	if cleaned == "" {
		return ""
	}
	parts := strings.Fields(cleaned)
	for i, tok := range parts {
		if mapped, ok := exonymToItalian[tok]; ok {
			parts[i] = mapped
		}
	}
	return strings.Join(parts, " ")
}

func formatViaggiatrenoPlatform(val string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return ""
	}
	if vtPlatformPreRe.MatchString(trimmed) {
		return trimmed
	}
	return "Bin. " + trimmed
}

// ViaggiatrenoOption configures a ViaggiatrenoService instance.
type ViaggiatrenoOption func(*ViaggiatrenoService)

// WithViaggiatrenoHTTPClient overrides the HTTP client used for Viaggiatreno requests.
func WithViaggiatrenoHTTPClient(client *http.Client) ViaggiatrenoOption {
	return func(s *ViaggiatrenoService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithViaggiatrenoBaseURL overrides the Viaggiatreno REST API base URL (intended for tests).
func WithViaggiatrenoBaseURL(baseURL string) ViaggiatrenoOption {
	return func(s *ViaggiatrenoService) {
		if strings.TrimSpace(baseURL) != "" {
			s.baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
		}
	}
}

// WithViaggiatrenoEnabled toggles outbound Viaggiatreno HTTP lookups.
func WithViaggiatrenoEnabled(enabled bool) ViaggiatrenoOption {
	return func(s *ViaggiatrenoService) {
		s.enabled = enabled
	}
}

// ViaggiatrenoService queries Italian RFI/Trenitalia Viaggiatreno live station boards and train running status.
type ViaggiatrenoService struct {
	baseURL string
	client  *http.Client
	enabled bool

	mu               sync.RWMutex
	stationIDCache   map[string]cachedVTStation
	boardCache       map[string]cachedVTBoard
	trainStatusCache map[string]cachedVTTrainStatus
	cooldownUntil    time.Time
}

// NewViaggiatrenoService constructs a ViaggiatrenoService with safe HTTP timeouts and bounded TTL caches.
func NewViaggiatrenoService(opts ...ViaggiatrenoOption) *ViaggiatrenoService {
	s := &ViaggiatrenoService{
		baseURL: defaultViaggiatrenoBaseURL,
		client: &http.Client{
			Transport: &http.Transport{
				MaxIdleConns:        32,
				MaxIdleConnsPerHost: 8,
				IdleConnTimeout:     60 * time.Second,
			},
		},
		enabled:          true,
		stationIDCache:   make(map[string]cachedVTStation, 128),
		boardCache:       make(map[string]cachedVTBoard, 64),
		trainStatusCache: make(map[string]cachedVTTrainStatus, 128),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func (s *ViaggiatrenoService) inCooldown(now time.Time) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return !s.cooldownUntil.IsZero() && now.Before(s.cooldownUntil)
}

func (s *ViaggiatrenoService) tripCooldown() {
	s.mu.Lock()
	s.cooldownUntil = time.Now().Add(vtCooldownDuration)
	s.mu.Unlock()
}

func (s *ViaggiatrenoService) doGet(ctx context.Context, rawURL, accept string, timeout time.Duration) ([]byte, int, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", "Mozilla/5.0")

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, vtMaxBodyBytes))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return body, resp.StatusCode, nil
}

type vtStationCandidate struct {
	ID         string `json:"id"`
	NomeLungo  string `json:"nomeLungo"`
	NomeBreve  string `json:"nomeBreve"`
}

// ResolveStationID resolves an Italian railway station name to its Viaggiatreno RFI station ID (e.g. "S00219").
func (s *ViaggiatrenoService) ResolveStationID(ctx context.Context, stationName string) (string, bool) {
	if !s.enabled {
		return "", false
	}
	now := time.Now()
	if s.inCooldown(now) {
		return "", false
	}
	normTarget := NormalizeStationKey(stationName)
	if len(normTarget) < 2 {
		return "", false
	}

	s.mu.RLock()
	cached, ok := s.stationIDCache[normTarget]
	s.mu.RUnlock()
	if ok && cached.expiresAt.After(now) {
		return cached.id, cached.id != ""
	}

	queryURL := fmt.Sprintf("%s/cercaStazione/%s", s.baseURL, url.PathEscape(normTarget))
	body, status, err := s.doGet(ctx, queryURL, "application/json", vtTimeout)
	if err != nil {
		s.tripCooldown()
		return "", false
	}

	var list []vtStationCandidate
	if status >= 200 && status < 300 {
		_ = json.Unmarshal(body, &list)
	}

	if len(list) == 0 && strings.Contains(normTarget, " ") {
		tokens := strings.Fields(normTarget)
		var rest []string
		if len(tokens) > 1 {
			rest = append(rest, tokens[1:]...)
			sort.SliceStable(rest, func(i, j int) bool {
				return len(rest[i]) > len(rest[j])
			})
		}
		allProbes := append([]string{tokens[0]}, rest...)
		seenProbe := make(map[string]struct{}, len(allProbes))
		for _, probe := range allProbes {
			if len(probe) < 3 {
				continue
			}
			if _, dup := seenProbe[probe]; dup {
				continue
			}
			seenProbe[probe] = struct{}{}
			probeURL := fmt.Sprintf("%s/cercaStazione/%s", s.baseURL, url.PathEscape(probe))
			pBody, pStatus, pErr := s.doGet(ctx, probeURL, "application/json", vtTimeout)
			if pErr != nil {
				s.tripCooldown()
				return "", false
			}
			if pStatus >= 200 && pStatus < 300 {
				var cand []vtStationCandidate
				if json.Unmarshal(pBody, &cand) == nil && len(cand) > 0 {
					list = cand
					break
				}
			}
		}
	}

	if len(list) == 0 {
		s.mu.Lock()
		s.stationIDCache[normTarget] = cachedVTStation{id: "", expiresAt: time.Now().Add(vtStationCacheTTL)}
		s.mu.Unlock()
		return "", false
	}

	rawTokens := strings.Fields(normTarget)
	targetTokens := make([]string, 0, len(rawTokens))
	for _, t := range rawTokens {
		if len(t) >= 2 {
			targetTokens = append(targetTokens, t)
		}
	}

	bestID := ""
	bestScore := -1
	for _, item := range list {
		if item.ID == "" {
			continue
		}
		nLong := NormalizeStationKey(item.NomeLungo)
		nShort := NormalizeStationKey(item.NomeBreve)
		lenDiff := len(nLong) - len(normTarget)
		if lenDiff < 0 {
			lenDiff = -lenDiff
		}
		score := 0
		switch {
		case nLong == normTarget || nShort == normTarget:
			score = 1000
		case strings.HasPrefix(nLong, normTarget+" ") || strings.HasPrefix(nShort, normTarget+" "):
			penalty := lenDiff
			if penalty > 200 {
				penalty = 200
			}
			score = 600 - penalty
		case strings.HasPrefix(nLong, normTarget) || strings.HasPrefix(nShort, normTarget):
			penalty := lenDiff
			if penalty > 200 {
				penalty = 200
			}
			score = 450 - penalty
		case strings.Contains(nLong, normTarget):
			penalty := lenDiff
			if penalty > 150 {
				penalty = 150
			}
			score = 300 - penalty
		case len(targetTokens) >= 2:
			longSet := make(map[string]struct{})
			for _, wt := range strings.Fields(nLong) {
				longSet[wt] = struct{}{}
			}
			matched := 0
			for _, t := range targetTokens {
				if _, has := longSet[t]; has {
					matched++
				}
			}
			if matched > 0 {
				penalty := lenDiff
				if penalty > 50 {
					penalty = 50
				}
				score = matched*100 - penalty
			}
		case len(list) == 1:
			score = 50
		}
		if score > bestScore {
			bestScore = score
			bestID = item.ID
		}
	}
	if bestScore < 50 {
		bestID = ""
	}

	s.mu.Lock()
	s.stationIDCache[normTarget] = cachedVTStation{id: bestID, expiresAt: time.Now().Add(vtStationCacheTTL)}
	s.mu.Unlock()
	return bestID, bestID != ""
}

// GetStationTrainHints fetches combined live departures and arrivals hints for a station, keyed by train number.
func (s *ViaggiatrenoService) GetStationTrainHints(ctx context.Context, stationName string) map[string]ViaggiatrenoTrainHint {
	if !s.enabled {
		return map[string]ViaggiatrenoTrainHint{}
	}
	now := time.Now()
	if s.inCooldown(now) {
		return map[string]ViaggiatrenoTrainHint{}
	}
	normTarget := NormalizeStationKey(stationName)
	if normTarget == "" {
		return map[string]ViaggiatrenoTrainHint{}
	}

	s.mu.RLock()
	cached, ok := s.boardCache[normTarget]
	s.mu.RUnlock()
	if ok && cached.expiresAt.After(now) {
		return cached.byTrainNum
	}

	rfiID, found := s.ResolveStationID(ctx, stationName)
	if !found || rfiID == "" {
		return map[string]ViaggiatrenoTrainHint{}
	}

	dateStr := time.Now().UTC().Format(http.TimeFormat)
	encodedDate := url.PathEscape(dateStr)
	encodedID := url.PathEscape(rfiID)

	var depRows, arrRows []map[string]any
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		u := fmt.Sprintf("%s/partenze/%s/%s", s.baseURL, encodedID, encodedDate)
		if body, status, err := s.doGet(ctx, u, "application/json", vtTimeout); err == nil && status >= 200 && status < 300 {
			_ = json.Unmarshal(body, &depRows)
		}
	}()
	go func() {
		defer wg.Done()
		u := fmt.Sprintf("%s/arrivi/%s/%s", s.baseURL, encodedID, encodedDate)
		if body, status, err := s.doGet(ctx, u, "application/json", vtTimeout); err == nil && status >= 200 && status < 300 {
			_ = json.Unmarshal(body, &arrRows)
		}
	}()
	wg.Wait()

	byTrainNum := make(map[string]ViaggiatrenoTrainHint, len(depRows)+len(arrRows))
	ingestList := func(rows []map[string]any, isArrival bool) {
		for _, row := range rows {
			trainNumber := strings.TrimSpace(vtAnyToString(row["numeroTreno"]))
			if trainNumber == "" {
				continue
			}

			category := strings.ToUpper(strings.TrimSpace(vtAnyToString(row["categoria"])))
			if category == "" {
				if comp := strings.TrimSpace(vtAnyToString(row["compNumeroTreno"])); comp != "" {
					fields := strings.Fields(comp)
					if len(fields) > 0 {
						category = strings.ToUpper(fields[0])
					}
				}
			}

			confirmedRaw, scheduledRaw := extractVTPlatforms(row, isArrival)
			confirmed := formatViaggiatrenoPlatform(confirmedRaw)
			scheduled := formatViaggiatrenoPlatform(scheduledRaw)
			platform := firstNonEmptyStr(confirmed, scheduled)
			isPlatConfirmed := confirmed != ""
			atPlatform := vtAnyToBool(row["inStazione"])

			var delayMinPtr, delaySecPtr *int
			if delayMinVal, okDelay := vtAnyToRoundedInt(row["ritardo"]); okDelay {
				delayMinPtr = &delayMinVal
				dSec := delayMinVal * 60
				delaySecPtr = &dSec
			}

			var rawSched float64
			var okSched bool
			if isArrival {
				if v, ok := vtAnyToFloat(row["orarioArrivo"]); ok {
					rawSched, okSched = v, true
				} else if v, ok := vtAnyToFloat(row["orarioPartenza"]); ok {
					rawSched, okSched = v, true
				}
			} else {
				if v, ok := vtAnyToFloat(row["orarioPartenza"]); ok {
					rawSched, okSched = v, true
				} else if v, ok := vtAnyToFloat(row["orarioArrivo"]); ok {
					rawSched, okSched = v, true
				}
			}

			var scheduledTimeMsPtr, realTimeMsPtr *int64
			if okSched && rawSched > 1_000_000_000_000 {
				ms := int64(rawSched)
				scheduledTimeMsPtr = &ms
				if delaySecPtr != nil {
					rt := ms + int64(*delaySecPtr)*1000
					realTimeMsPtr = &rt
				} else {
					rt := ms
					realTimeMsPtr = &rt
				}
			}

			provStr := strings.TrimSpace(vtAnyToString(row["provvedimento"]))
			cancelled := provStr == "1"
			arrived := vtAnyToBool(row["arrivato"])
			destination := strings.TrimSpace(vtAnyToString(row["destinazione"]))
			origin := strings.TrimSpace(vtAnyToString(row["origine"]))

			prev, hadPrev := byTrainNum[trainNumber]
			nextBoard := "departure"
			if isArrival {
				if hadPrev && (prev.Board == "departure" || prev.Board == "through") {
					nextBoard = "through"
				} else {
					nextBoard = "arrival"
				}
			} else if hadPrev && (prev.Board == "arrival" || prev.Board == "through") {
				nextBoard = "through"
			}

			merged := ViaggiatrenoTrainHint{
				TrainNumber:         trainNumber,
				Category:            firstNonEmptyStr(category, prev.Category),
				Platform:            firstNonEmptyStr(platform, prev.Platform),
				ScheduledPlatform:   firstNonEmptyStr(scheduled, prev.ScheduledPlatform),
				ConfirmedPlatform:   firstNonEmptyStr(confirmed, prev.ConfirmedPlatform),
				IsPlatformConfirmed: isPlatConfirmed || prev.IsPlatformConfirmed,
				AtPlatform:          atPlatform || prev.AtPlatform,
				DelayMin:            firstNonNilInt(delayMinPtr, prev.DelayMin),
				DelaySec:            firstNonNilInt(delaySecPtr, prev.DelaySec),
				ScheduledTimeMs:     firstNonNilInt64(scheduledTimeMsPtr, prev.ScheduledTimeMs),
				RealTimeMs:          firstNonNilInt64(realTimeMsPtr, prev.RealTimeMs),
				Cancelled:           cancelled || prev.Cancelled,
				Arrived:             arrived || prev.Arrived,
				Origin:              firstNonEmptyStr(origin, prev.Origin),
				Destination:         firstNonEmptyStr(destination, prev.Destination),
				Board:               nextBoard,
			}
			byTrainNum[trainNumber] = merged
		}
	}

	ingestList(depRows, false)
	ingestList(arrRows, true)

	s.mu.Lock()
	s.boardCache[normTarget] = cachedVTBoard{
		byTrainNum: byTrainNum,
		expiresAt:  time.Now().Add(vtBoardCacheTTL),
	}
	s.mu.Unlock()
	return byTrainNum
}

// GetTrainStatusByNumber queries full live stop-by-stop status for a train number via autocomplete + andamentoTreno.
func (s *ViaggiatrenoService) GetTrainStatusByNumber(ctx context.Context, trainNumber, originHint string) *ViaggiatrenoDetailedStatus {
	if !s.enabled {
		return nil
	}
	if s.inCooldown(time.Now()) {
		return nil
	}
	cleanNum := strings.TrimSpace(vtNonDigitsRe.ReplaceAllString(trainNumber, ""))
	if cleanNum == "" {
		return nil
	}

	normOrigin := ""
	if strings.TrimSpace(originHint) != "" {
		normOrigin = NormalizeStationKey(originHint)
	}
	cacheKey := cleanNum
	if normOrigin != "" {
		cacheKey = cleanNum + "|" + normOrigin
	}

	now := time.Now()
	s.mu.RLock()
	cached, ok := s.trainStatusCache[cacheKey]
	s.mu.RUnlock()
	if ok && cached.expiresAt.After(now) {
		return cached.status
	}

	autoURL := fmt.Sprintf("%s/cercaNumeroTrenoTrenoAutocomplete/%s", s.baseURL, url.PathEscape(cleanNum))
	autoBody, autoStatus, err := s.doGet(ctx, autoURL, "*/*", vtDetailTimeout)
	if err != nil || autoStatus < 200 || autoStatus >= 300 {
		return nil
	}

	rawLines := strings.Split(string(autoBody), "\n")
	lines := make([]string, 0, len(rawLines))
	for _, rawLine := range rawLines {
		trimmed := strings.TrimSpace(rawLine)
		if strings.Contains(trimmed, "|") {
			lines = append(lines, trimmed)
		}
	}
	if len(lines) == 0 {
		s.mu.Lock()
		s.trainStatusCache[cacheKey] = cachedVTTrainStatus{status: nil, expiresAt: time.Now().Add(vtBoardCacheTTL)}
		s.mu.Unlock()
		return nil
	}

	chosenLine := lines[0]
	if normOrigin != "" && len(lines) > 1 {
		for _, l := range lines {
			lhs := NormalizeStationKey(strings.SplitN(l, "|", 2)[0])
			if strings.Contains(lhs, normOrigin) {
				chosenLine = l
				break
			}
		}
	}

	lineParts := strings.SplitN(chosenLine, "|", 2)
	rhs := ""
	if len(lineParts) > 1 {
		rhs = strings.TrimSpace(lineParts[1])
	}
	rhsParts := strings.Split(rhs, "-")
	if len(rhsParts) < 2 || rhsParts[1] == "" {
		return nil
	}
	originCode := rhsParts[1]
	depEpoch := ""
	if len(rhsParts) > 2 {
		depEpoch = rhsParts[2]
	}

	pathSuffix := fmt.Sprintf("%s/%s", url.PathEscape(originCode), url.PathEscape(cleanNum))
	if depEpoch != "" {
		pathSuffix += "/" + url.PathEscape(depEpoch)
	}
	detailURL := fmt.Sprintf("%s/andamentoTreno/%s", s.baseURL, pathSuffix)
	detailBody, detailStatus, err := s.doGet(ctx, detailURL, "application/json", vtDetailTimeout)
	if err != nil || detailStatus < 200 || detailStatus >= 300 {
		return nil
	}

	var data map[string]any
	if err := json.Unmarshal(detailBody, &data); err != nil || data == nil {
		return nil
	}

	var delaySecPtr *int
	if dMin, okDelay := vtAnyToRoundedInt(data["ritardo"]); okDelay {
		dSec := dMin * 60
		delaySecPtr = &dSec
	}
	cancelled := strings.TrimSpace(vtAnyToString(data["provvedimento"])) == "1"
	arrived := vtAnyToBool(data["arrivato"])

	lastDetectedStopName := strings.TrimSpace(vtAnyToString(data["stazioneUltimoRilevamento"]))
	if strings.Contains(lastDetectedStopName, "--") {
		lastDetectedStopName = ""
	}
	var lastDetectedTimeMs *int64
	if v, ok := vtAnyToFloat(data["oraUltimoRilevamento"]); ok && v > 1_000_000_000_000 {
		ms := int64(v)
		lastDetectedTimeMs = &ms
	}

	subTitle := strings.TrimSpace(vtAnyToString(data["subTitle"]))
	compRitardoFirst := ""
	if crArr, ok := data["compRitardo"].([]any); ok && len(crArr) > 0 {
		if s0, okStr := crArr[0].(string); okStr {
			compRitardoFirst = strings.TrimSpace(vtHTMLTagsRe.ReplaceAllString(s0, ""))
		}
	}
	officialNotice := subTitle
	if officialNotice == "" && compRitardoFirst != "" && compRitardoFirst != "in orario" {
		officialNotice = compRitardoFirst
	}

	rawTipo := strings.ToUpper(strings.TrimSpace(vtAnyToString(data["tipoTreno"])))
	var anomalyType string
	if rawTipo != "" && rawTipo != "PG" {
		switch rawTipo {
		case "ST":
			anomalyType = "Soppressione totale"
		case "SI", "SF":
			anomalyType = "Soppressione parziale"
		case "DV":
			anomalyType = "Deviazione percorso"
		default:
			anomalyType = rawTipo
		}
	}

	var stops []ViaggiatrenoStopStatus
	if rawFermate, ok := data["fermate"].([]any); ok {
		stops = make([]ViaggiatrenoStopStatus, 0, len(rawFermate))
		for _, item := range rawFermate {
			f, okMap := item.(map[string]any)
			if !okMap {
				continue
			}
			sName := strings.TrimSpace(vtAnyToString(f["stazione"]))
			if sName == "" {
				continue
			}
			var schedMsPtr, realMsPtr *int64
			if v, ok := firstFiniteFloat(f["partenza_teorica"], f["arrivo_teorica"], f["programmata"]); ok && v > 1_000_000_000_000 {
				ms := int64(v)
				schedMsPtr = &ms
			}
			if v, ok := firstFiniteFloat(f["partenzaReale"], f["arrivoReale"], f["effettiva"]); ok && v > 1_000_000_000_000 {
				ms := int64(v)
				realMsPtr = &ms
			}
			var fDelayPtr *int
			if dMin, okD := vtAnyToRoundedInt(f["ritardo"]); okD {
				dSec := dMin * 60
				fDelayPtr = &dSec
			}
			effPlat, progPlat := extractVTPlatforms(f, false)
			confirmed := formatViaggiatrenoPlatform(effPlat)
			scheduled := formatViaggiatrenoPlatform(progPlat)
			stops = append(stops, ViaggiatrenoStopStatus{
				Name:                sName,
				ScheduledTimeMs:     schedMsPtr,
				RealTimeMs:          realMsPtr,
				DelaySec:            fDelayPtr,
				Platform:            firstNonEmptyStr(confirmed, scheduled),
				ScheduledPlatform:   scheduled,
				ConfirmedPlatform:   confirmed,
				IsPlatformConfirmed: confirmed != "",
			})
		}
	}

	status := &ViaggiatrenoDetailedStatus{
		TrainNumber:          cleanNum,
		Category:             strings.ToUpper(strings.TrimSpace(vtAnyToString(data["categoria"]))),
		Origin:               strings.TrimSpace(vtAnyToString(data["origine"])),
		Destination:          strings.TrimSpace(vtAnyToString(data["destinazione"])),
		DelaySec:             delaySecPtr,
		Cancelled:            cancelled,
		Arrived:              arrived,
		LastDetectedStopName: lastDetectedStopName,
		LastDetectedTimeMs:   lastDetectedTimeMs,
		OfficialNotice:       officialNotice,
		AnomalyType:          anomalyType,
		Stops:                stops,
	}

	s.mu.Lock()
	s.trainStatusCache[cacheKey] = cachedVTTrainStatus{
		status:    status,
		expiresAt: time.Now().Add(vtBoardCacheTTL),
	}
	s.mu.Unlock()
	return status
}

func vtAnyToString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return ""
		}
		if x == math.Trunc(x) {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case bool:
		return strconv.FormatBool(x)
	default:
		return fmt.Sprint(x)
	}
}

func vtAnyToBool(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case string:
		return strings.EqualFold(strings.TrimSpace(x), "true") || strings.TrimSpace(x) == "1"
	case float64:
		return x != 0
	case int:
		return x != 0
	default:
		return false
	}
}

func vtAnyToFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return 0, false
		}
		return x, true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case string:
		trimmed := strings.TrimSpace(x)
		if trimmed == "" {
			return 0, false
		}
		parsed, err := strconv.ParseFloat(trimmed, 64)
		if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
			return 0, false
		}
		return parsed, true
	default:
		return 0, false
	}
}

func vtAnyToRoundedInt(v any) (int, bool) {
	f, ok := vtAnyToFloat(v)
	if !ok {
		return 0, false
	}
	return int(math.Round(f)), true
}

func firstFiniteFloat(vals ...any) (float64, bool) {
	for _, v := range vals {
		if f, ok := vtAnyToFloat(v); ok {
			return f, true
		}
	}
	return 0, false
}

func extractVTPlatforms(row map[string]any, preferArrival bool) (effective, scheduled string) {
	effDep := strings.TrimSpace(vtAnyToString(row["binarioEffettivoPartenzaDescrizione"]))
	effArr := strings.TrimSpace(vtAnyToString(row["binarioEffettivoArrivoDescrizione"]))
	effAny := strings.TrimSpace(vtAnyToString(row["binarioEffettivo"]))
	progDep := strings.TrimSpace(vtAnyToString(row["binarioProgrammatoPartenzaDescrizione"]))
	progArr := strings.TrimSpace(vtAnyToString(row["binarioProgrammatoArrivoDescrizione"]))
	progAny := strings.TrimSpace(vtAnyToString(row["binarioProgrammato"]))
	if preferArrival {
		return firstNonEmptyStr(effArr, effDep, effAny), firstNonEmptyStr(progArr, progDep, progAny)
	}
	return firstNonEmptyStr(effDep, effArr, effAny), firstNonEmptyStr(progDep, progArr, progAny)
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}

func firstNonNilInt(a, b *int) *int {
	if a != nil {
		return a
	}
	return b
}

func firstNonNilInt64(vals ...*int64) *int64 {
	for _, v := range vals {
		if v != nil {
			return v
		}
	}
	return nil
}
