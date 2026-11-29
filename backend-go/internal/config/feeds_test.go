package config

import (
	"testing"

	"livetracking-backend/internal/models"
)

func TestLoadFeedRegistryAndClassifier(t *testing.T) {
	reg, err := LoadFeedRegistry("")
	if err != nil {
		t.Fatalf("expected feed registry to load cleanly, got error: %v", err)
	}
	if len(reg.AllDefinitions) < 30 {
		t.Fatalf("expected >= 30 feed definitions, got %d", len(reg.AllDefinitions))
	}

	gtt := reg.AllByID["torino-gtt"]
	if gtt == nil {
		t.Fatalf("expected torino-gtt in registry")
	}
	tramRes := gtt.Classifier.Classify("4U", "", nil)
	if tramRes.Type != models.VehicleTram || tramRes.CleanRoute != "4" || tramRes.Callsign != "Tram 4" {
		t.Fatalf("unexpected torino-gtt classification for 4U: %+v", tramRes)
	}
	tramLabeled := gtt.Classifier.Classify("4U", "2852", nil)
	if tramLabeled.Callsign != "Tram 4 · 2852" {
		t.Fatalf("unexpected torino-gtt labeled callsign: %+v", tramLabeled)
	}

	renfe := reg.AllByID["es-renfe"]
	if renfe != nil {
		rRes := renfe.Classifier.Classify("", "C1a-1234", nil)
		if rRes.CleanRoute == "" {
			t.Fatalf("expected es-renfe routeFromLabelRegex to match cleanly, got %+v", rRes)
		}
	}
}
