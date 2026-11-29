package geo

import (
	"math"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"livetracking-backend/internal/models"
)

const (
	earthRadiusM = 6_371_000.0
	degToRad     = math.Pi / 180.0
	radToDeg     = 180.0 / math.Pi
)

func Clamp(value, minVal, maxVal float64) float64 {
	if value < minVal {
		return minVal
	}
	if value > maxVal {
		return maxVal
	}
	return value
}

func IsFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func NormalizeLon(lon float64) float64 {
	if !IsFinite(lon) {
		return 0
	}
	wrapped := math.Mod(math.Mod(lon+180.0, 360.0)+360.0, 360.0) - 180.0
	if wrapped == -180.0 && lon > 0 {
		wrapped = 180.0
	}
	return wrapped
}

func NormalizeHeading(deg float64) float64 {
	if !IsFinite(deg) {
		return 0
	}
	return math.Mod(math.Mod(deg, 360.0)+360.0, 360.0)
}

func IsInLonRange(lon, minLon, maxLon float64) bool {
	if minLon <= maxLon {
		return lon >= minLon && lon <= maxLon
	}
	return lon >= minLon || lon <= maxLon
}

func BBoxContains(b models.BoundingBox, lat, lon float64) bool {
	minLat := math.Min(b.MinLat, b.MaxLat)
	maxLat := math.Max(b.MinLat, b.MaxLat)
	if lat < minLat || lat > maxLat {
		return false
	}
	return IsInLonRange(NormalizeLon(lon), NormalizeLon(b.MinLon), NormalizeLon(b.MaxLon))
}

func BBoxIntersects(a, b models.BoundingBox) bool {
	aMinLat := math.Min(a.MinLat, a.MaxLat)
	aMaxLat := math.Max(a.MinLat, a.MaxLat)
	bMinLat := math.Min(b.MinLat, b.MaxLat)
	bMaxLat := math.Max(b.MinLat, b.MaxLat)
	if aMaxLat < bMinLat || aMinLat > bMaxLat {
		return false
	}
	return a.MaxLon >= b.MinLon && a.MinLon <= b.MaxLon
}

func HaversineMeters(lat1, lon1, lat2, lon2 float64) float64 {
	dLat := (lat2 - lat1) * degToRad
	dLon := (lon2 - lon1) * degToRad
	sinDLat := math.Sin(dLat / 2.0)
	sinDLon := math.Sin(dLon / 2.0)
	a := sinDLat*sinDLat + math.Cos(lat1*degToRad)*math.Cos(lat2*degToRad)*sinDLon*sinDLon
	if a > 1.0 {
		a = 1.0
	}
	return 2.0 * earthRadiusM * math.Asin(math.Sqrt(a))
}

func ComputeBearingDegrees(lat1, lon1, lat2, lon2 float64) float64 {
	phi1 := lat1 * degToRad
	phi2 := lat2 * degToRad
	dLambda := (lon2 - lon1) * degToRad
	y := math.Sin(dLambda) * math.Cos(phi2)
	x := math.Cos(phi1)*math.Sin(phi2) - math.Sin(phi1)*math.Cos(phi2)*math.Cos(dLambda)
	return NormalizeHeading(math.Atan2(y, x) * radToDeg)
}

// NormalizeStopName strips accents/diacritics, lowercases, and normalizes whitespace & punctuation.
func NormalizeStopName(s string) string {
	nfd := norm.NFD.String(strings.ToLower(strings.TrimSpace(s)))
	var b strings.Builder
	b.Grow(len(nfd))
	lastSpace := true
	for _, r := range nfd {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}
