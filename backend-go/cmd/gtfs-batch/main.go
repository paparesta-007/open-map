package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"time"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/gtfs"
)

func main() {
	startedAt := time.Now()

	var (
		feedsFlag    string
		allFlag      bool
		cacheDirFlag string
		feedsDirFlag string
	)
	flag.StringVar(&feedsFlag, "feeds", "", "Comma-separated feed IDs to refresh")
	flag.BoolVar(&allFlag, "all", false, "Refresh all static GTFS feeds instead of only priority + IT")
	flag.StringVar(&cacheDirFlag, "cache-dir", "", "Override GTFS SQLite/ZIP cache directory")
	flag.StringVar(&feedsDirFlag, "feeds-dir", "", "Override feeds JSON directory")
	flag.Parse()

	if feedsFlag == "" && flag.NArg() > 0 {
		feedsFlag = flag.Arg(0)
	}

	appCfg := config.LoadAppConfig()
	if cacheDirFlag != "" {
		appCfg.GTFSCacheDir = cacheDirFlag
	}
	if feedsDirFlag != "" {
		appCfg.FeedsDir = feedsDirFlag
	}
	if !appCfg.GTFSSqliteEnabled {
		log.Println("[NightlyGtfsBatch] GTFS SQLite cache is disabled; nothing to do.")
		return
	}

	reg, err := config.LoadFeedRegistry(appCfg.FeedsDir)
	if err != nil {
		log.Fatalf("[NightlyGtfsBatch] Failed to load feed registry from %q: %v", appCfg.FeedsDir, err)
	}

	explicitIDs := splitFeedIDs(feedsFlag)
	refreshAll := allFlag || os.Getenv("GTFS_NIGHTLY_ALL") == "true"
	targets := selectBatchTargets(reg, explicitIDs, refreshAll)

	scopeLabel := "IT + priority"
	if len(explicitIDs) > 0 {
		scopeLabel = strings.Join(explicitIDs, ",")
	} else if refreshAll {
		scopeLabel = "all"
	}
	log.Printf("[NightlyGtfsBatch] Avvio CLI isolato (feeds: %s, targets: %d, cacheDir: %s)", scopeLabel, len(targets), appCfg.GTFSCacheDir)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	loader := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{
		CacheDir: appCfg.GTFSCacheDir,
	})
	enabled := true
	store := gtfs.NewSQLiteStore(gtfs.SQLiteStoreOptions{
		CacheDir:  appCfg.GTFSCacheDir,
		Enabled:   &enabled,
		ZipLoader: loader,
	})
	defer store.CloseAll()

	refreshed := 0
	failed := 0

	for idx, cfg := range targets {
		if ctx.Err() != nil {
			log.Printf("[NightlyGtfsBatch] Interrotto dopo %d/%d feed", idx, len(targets))
			break
		}

		if err := refreshFeed(ctx, loader, store, cfg); err != nil {
			failed++
			log.Printf("[NightlyGtfsBatch] Feed %s fallito: %v", cfg.ID, err)
		} else {
			refreshed++
			log.Printf("[NightlyGtfsBatch] Feed %s aggiornato (%d/%d)", cfg.ID, idx+1, len(targets))
		}

		// Yield briefly between feeds to keep memory and CPU bounded on small VMs.
		select {
		case <-ctx.Done():
		case <-time.After(250 * time.Millisecond):
		}
	}

	cleaned := store.CleanupObsoleteFiles()
	store.CloseAll()

	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	heapMB := mem.HeapAlloc / 1_048_576
	sysMB := mem.Sys / 1_048_576
	elapsedSec := time.Since(startedAt).Seconds()

	fmt.Printf(
		"[NightlyGtfsBatch] Completato in %.1fs — refreshed=%d, failed=%d, cleaned=%d, heap=%dMB, sys=%dMB\n",
		elapsedSec, refreshed, failed, cleaned, heapMB, sysMB,
	)
}

func refreshFeed(ctx context.Context, loader *gtfs.ZipLoader, store *gtfs.SQLiteStore, cfg *config.TransitFeedConfig) error {
	loader.Invalidate(cfg.StaticGTFSURL)

	files, err := loader.FetchSelectiveZipEntriesFresh(ctx, cfg.StaticGTFSURL, gtfs.StaticGTFSFiles, cfg.Headers, 35*time.Second)
	if err != nil {
		return fmt.Errorf("fetch selective entries: %w", err)
	}
	if len(files) == 0 {
		return fmt.Errorf("no static GTFS entries extracted")
	}

	built := gtfs.BuildCompactGtfsIndex(files)
	if len(built.Stops) == 0 || len(built.Trips) == 0 {
		return fmt.Errorf("incomplete GTFS index (stops=%d, trips=%d)", len(built.Stops), len(built.Trips))
	}

	if err := store.SaveCompactIndex(ctx, cfg.ID, cfg.StaticGTFSURL, built, true); err != nil {
		return fmt.Errorf("save sqlite index: %w", err)
	}

	ok, err := store.EnsureStopTimesIndexed(ctx, cfg.ID, cfg.StaticGTFSURL, cfg.Headers, true)
	if err != nil {
		return fmt.Errorf("index stop_times: %w", err)
	}
	if !ok {
		log.Printf("[NightlyGtfsBatch] Warning: stop_times non indicizzato per %s", cfg.ID)
	}
	return nil
}

func splitFeedIDs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func selectBatchTargets(reg *config.FeedRegistry, explicitIDs []string, refreshAll bool) []*config.TransitFeedConfig {
	prioritySet := make(map[string]struct{}, len(gtfs.PriorityPrewarmFeedIDs))
	for _, id := range gtfs.PriorityPrewarmFeedIDs {
		prioritySet[id] = struct{}{}
	}

	var candidates []*config.TransitFeedConfig
	if len(explicitIDs) > 0 {
		for _, id := range explicitIDs {
			if cfg, ok := reg.AllByID[id]; ok {
				candidates = append(candidates, cfg)
			}
		}
	} else {
		for _, cfg := range reg.AllByID {
			_, isPrio := prioritySet[cfg.ID]
			if refreshAll || isPrio || strings.EqualFold(cfg.Country, "IT") {
				candidates = append(candidates, cfg)
			}
		}
		sort.Slice(candidates, func(i, j int) bool {
			rank := func(c *config.TransitFeedConfig) int {
				if _, isPrio := prioritySet[c.ID]; isPrio {
					return 0
				}
				if strings.EqualFold(c.Country, "IT") {
					return 1
				}
				return 2
			}
			ri, rj := rank(candidates[i]), rank(candidates[j])
			if ri != rj {
				return ri < rj
			}
			return candidates[i].ID < candidates[j].ID
		})
	}

	seenURLs := make(map[string]struct{}, len(candidates))
	targets := make([]*config.TransitFeedConfig, 0, len(candidates))
	for _, cfg := range candidates {
		if cfg.StaticGTFSURL == "" || strings.HasPrefix(cfg.StaticGTFSURL, "http://localhost") {
			continue
		}
		if _, seen := seenURLs[cfg.StaticGTFSURL]; seen {
			continue
		}
		seenURLs[cfg.StaticGTFSURL] = struct{}{}
		targets = append(targets, cfg)
	}
	return targets
}
