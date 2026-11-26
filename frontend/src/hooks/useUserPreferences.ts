import { useCallback, useEffect, useState } from 'react';
import type {
  DepartureReminder,
  FavoriteItem,
  RecentTripRecord,
  TripPlannerPoint,
  VehicleTrackingMode,
} from '../types';

const KEYS = {
  favorites: 'lt_favorites_v1',
  home: 'lt_home_v1',
  work: 'lt_work_v1',
  recentSearches: 'lt_recent_searches_v1',
  recentTrips: 'lt_recent_trips_v1',
  reminders: 'lt_reminders_v1',
  liveSim: 'lt_livesim_v2',
  trackingMode: 'lt_tracking_mode_v1',
} as const;

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function useUserPreferences(options?: {
  onReminderTriggered?: (reminder: DepartureReminder) => void;
}) {
  const [favorites, setFavorites] = useState<FavoriteItem[]>(() =>
    readJson<FavoriteItem[]>(KEYS.favorites, []),
  );
  const [homePlace, setHomePlaceState] = useState<TripPlannerPoint | null>(() =>
    readJson<TripPlannerPoint | null>(KEYS.home, null),
  );
  const [workPlace, setWorkPlaceState] = useState<TripPlannerPoint | null>(() =>
    readJson<TripPlannerPoint | null>(KEYS.work, null),
  );
  const [recentSearches, setRecentSearches] = useState<FavoriteItem[]>(() =>
    readJson<FavoriteItem[]>(KEYS.recentSearches, []),
  );
  const [recentTrips, setRecentTrips] = useState<RecentTripRecord[]>(() =>
    readJson<RecentTripRecord[]>(KEYS.recentTrips, []),
  );
  const [reminders, setReminders] = useState<DepartureReminder[]>(() =>
    readJson<DepartureReminder[]>(KEYS.reminders, []),
  );
  const [trackingMode, setTrackingModeState] = useState<VehicleTrackingMode>(() => {
    const saved = readJson<VehicleTrackingMode | null>(KEYS.trackingMode, null);
    if (saved === 'fast' || saved === 'normal' || saved === 'livesim') return saved;
    return readJson<boolean>(KEYS.liveSim, false) ? 'livesim' : 'normal';
  });

  const setTrackingMode = useCallback((mode: VehicleTrackingMode) => {
    setTrackingModeState(mode);
    writeJson(KEYS.trackingMode, mode);
    writeJson(KEYS.liveSim, mode === 'livesim');
  }, []);

  const liveSimEnabled = trackingMode === 'livesim';
  const toggleLiveSim = useCallback(() => {
    setTrackingMode(trackingMode === 'livesim' ? 'normal' : 'livesim');
  }, [trackingMode, setTrackingMode]);

  const toggleFavorite = useCallback((item: Omit<FavoriteItem, 'savedAt'>) => {
    setFavorites((prev) => {
      const exists = prev.some((f) => f.id === item.id);
      const next = exists
        ? prev.filter((f) => f.id !== item.id)
        : [{ ...item, savedAt: Date.now() }, ...prev].slice(0, 30);
      writeJson(KEYS.favorites, next);
      return next;
    });
  }, []);

  const isFavorite = useCallback(
    (id: string) => favorites.some((f) => f.id === id),
    [favorites],
  );

  const setHomePlace = useCallback((pt: TripPlannerPoint | null) => {
    setHomePlaceState(pt);
    writeJson(KEYS.home, pt);
  }, []);

  const setWorkPlace = useCallback((pt: TripPlannerPoint | null) => {
    setWorkPlaceState(pt);
    writeJson(KEYS.work, pt);
  }, []);

  const pushRecentSearch = useCallback((item: Omit<FavoriteItem, 'savedAt'>) => {
    setRecentSearches((prev) => {
      const next = [
        { ...item, savedAt: Date.now() },
        ...prev.filter((r) => r.id !== item.id),
      ].slice(0, 8);
      writeJson(KEYS.recentSearches, next);
      return next;
    });
  }, []);

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    writeJson(KEYS.recentSearches, []);
  }, []);

  const pushRecentTrip = useCallback((from: TripPlannerPoint, to: TripPlannerPoint) => {
    setRecentTrips((prev) => {
      const filtered = prev.filter(
        (t) =>
          !(
            Math.abs(t.from.lat - from.lat) < 0.0005 &&
            Math.abs(t.from.lon - from.lon) < 0.0005 &&
            Math.abs(t.to.lat - to.lat) < 0.0005 &&
            Math.abs(t.to.lon - to.lon) < 0.0005
          ),
      );
      const next = [{ from, to, savedAt: Date.now() }, ...filtered].slice(0, 6);
      writeJson(KEYS.recentTrips, next);
      return next;
    });
  }, []);

  const addReminder = useCallback((rem: DepartureReminder) => {
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      window.Notification.permission === 'default'
    ) {
      void window.Notification.requestPermission().catch(() => {});
    }
    setReminders((prev) => {
      const next = [rem, ...prev.filter((r) => r.id !== rem.id)].slice(0, 12);
      writeJson(KEYS.reminders, next);
      return next;
    });
  }, []);

  const removeReminder = useCallback((id: string) => {
    setReminders((prev) => {
      const next = prev.filter((r) => r.id !== id);
      writeJson(KEYS.reminders, next);
      return next;
    });
  }, []);

  // Poll departure reminders every 15 seconds and clean expired ones
  useEffect(() => {
    if (reminders.length === 0) return;
    const checkReminders = () => {
      const now = Date.now();
      let changed = false;
      const updated: DepartureReminder[] = [];
      for (const r of reminders) {
        if (r.targetMs < now - 10 * 60_000) {
          changed = true;
          continue;
        }
        const fireAt = r.targetMs - r.notifyBeforeMin * 60_000;
        if (!r.fired && now >= fireAt && now <= r.targetMs + 60_000) {
          changed = true;
          updated.push({ ...r, fired: true });
          options?.onReminderTriggered?.(r);
          if (
            typeof window !== 'undefined' &&
            'Notification' in window &&
            window.Notification.permission === 'granted'
          ) {
            try {
              new window.Notification(`In arrivo: ${r.line} → ${r.destination}`, {
                body: `Fermata ${r.stopName} · Tra circa ${Math.max(0, Math.round((r.targetMs - now) / 60_000))} min`,
              });
            } catch {
              // ignore browser notification block
            }
          }
        } else {
          updated.push(r);
        }
      }
      if (changed) {
        setReminders(updated);
        writeJson(KEYS.reminders, updated);
      }
    };

    checkReminders();
    const id = window.setInterval(checkReminders, 15_000);
    return () => window.clearInterval(id);
  }, [reminders, options]);

  const resetAllPreferences = useCallback(() => {
    setFavorites([]);
    setHomePlaceState(null);
    setWorkPlaceState(null);
    setRecentSearches([]);
    setRecentTrips([]);
    setReminders([]);
    for (const k of Object.values(KEYS)) {
      if (typeof window !== 'undefined') window.localStorage.removeItem(k);
    }
  }, []);

  return {
    favorites,
    toggleFavorite,
    isFavorite,
    homePlace,
    setHomePlace,
    workPlace,
    setWorkPlace,
    recentSearches,
    pushRecentSearch,
    clearRecentSearches,
    recentTrips,
    pushRecentTrip,
    reminders,
    addReminder,
    removeReminder,
    trackingMode,
    setTrackingMode,
    liveSimEnabled,
    toggleLiveSim,
    resetAllPreferences,
  };
}
