import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import type {
  DepartureReminder,
  FavoriteItem,
  PlaceSearchResult,
  RecentTripRecord,
  TripPlannerPoint,
  VehicleTrackingMode,
} from '@livetracking/shared';

const KEYS = {
  favorites: 'lt_favorites_v1',
  home: 'lt_home_v1',
  work: 'lt_work_v1',
  recents: 'lt_recent_searches_v1',
  recentTrips: 'lt_recent_trips_v1',
  reminders: 'lt_reminders_v1',
  trackingMode: 'lt_tracking_mode_v1',
} as const;

async function loadJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function saveJson<T>(key: string, value: T): Promise<void> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore AsyncStorage write failures
  }
}

export function useUserPreferences() {
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [homePlace, setHomePlaceState] = useState<PlaceSearchResult | null>(null);
  const [workPlace, setWorkPlaceState] = useState<PlaceSearchResult | null>(null);
  const [recentSearches, setRecentSearches] = useState<PlaceSearchResult[]>([]);
  const [recentTrips, setRecentTrips] = useState<RecentTripRecord[]>([]);
  const [reminders, setReminders] = useState<DepartureReminder[]>([]);
  const [trackingMode, setTrackingModeState] = useState<VehicleTrackingMode>('normal');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [favs, home, work, rec, trips, rem, mode] = await Promise.all([
        loadJson<FavoriteItem[]>(KEYS.favorites, []),
        loadJson<PlaceSearchResult | null>(KEYS.home, null),
        loadJson<PlaceSearchResult | null>(KEYS.work, null),
        loadJson<PlaceSearchResult[]>(KEYS.recents, []),
        loadJson<RecentTripRecord[]>(KEYS.recentTrips, []),
        loadJson<DepartureReminder[]>(KEYS.reminders, []),
        loadJson<VehicleTrackingMode>(KEYS.trackingMode, 'normal'),
      ]);
      if (cancelled) return;
      setFavorites(favs);
      setHomePlaceState(home);
      setWorkPlaceState(work);
      setRecentSearches(rec);
      setRecentTrips(trips);
      setReminders(rem);
      setTrackingModeState(mode === 'fast' || mode === 'livesim' ? mode : 'normal');
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleFavorite = useCallback((item: Omit<FavoriteItem, 'savedAt'>) => {
    setFavorites((prev) => {
      const exists = prev.some((f) => f.id === item.id);
      const next = exists
        ? prev.filter((f) => f.id !== item.id)
        : [{ ...item, savedAt: Date.now() }, ...prev].slice(0, 40);
      void saveJson(KEYS.favorites, next);
      return next;
    });
  }, []);

  const isFavorite = useCallback(
    (id: string) => favorites.some((f) => f.id === id),
    [favorites],
  );

  const setHomePlace = useCallback((place: PlaceSearchResult | null) => {
    setHomePlaceState(place);
    void (place
      ? saveJson(KEYS.home, place)
      : AsyncStorage.removeItem(KEYS.home).catch(() => {}));
  }, []);

  const setWorkPlace = useCallback((place: PlaceSearchResult | null) => {
    setWorkPlaceState(place);
    void (place
      ? saveJson(KEYS.work, place)
      : AsyncStorage.removeItem(KEYS.work).catch(() => {}));
  }, []);

  const pushRecentSearch = useCallback((place: PlaceSearchResult) => {
    setRecentSearches((prev) => {
      const filtered = prev.filter((p) => p.name !== place.name);
      const next = [place, ...filtered].slice(0, 12);
      void saveJson(KEYS.recents, next);
      return next;
    });
  }, []);

  const pushRecentTrip = useCallback((from: TripPlannerPoint, to: TripPlannerPoint) => {
    setRecentTrips((prev) => {
      const next = [
        { from, to, savedAt: Date.now() },
        ...prev.filter(
          (t) => `${t.from.name || ''}__${t.to.name || ''}` !== `${from.name || ''}__${to.name || ''}`,
        ),
      ].slice(0, 10);
      void saveJson(KEYS.recentTrips, next);
      return next;
    });
  }, []);

  const toggleReminder = useCallback(
    (rem: Omit<DepartureReminder, 'fired'>) => {
      setReminders((prev) => {
        const exists = prev.some((r) => r.id === rem.id);
        const next = exists
          ? prev.filter((r) => r.id !== rem.id)
          : [{ ...rem, fired: false }, ...prev].slice(0, 20);
        void saveJson(KEYS.reminders, next);
        return next;
      });
    },
    [],
  );

  const setTrackingMode = useCallback((mode: VehicleTrackingMode) => {
    setTrackingModeState(mode);
    void saveJson(KEYS.trackingMode, mode);
  }, []);

  return {
    favorites,
    homePlace,
    workPlace,
    recentSearches,
    recentTrips,
    reminders,
    trackingMode,
    toggleFavorite,
    isFavorite,
    setHomePlace,
    setWorkPlace,
    pushRecentSearch,
    pushRecentTrip,
    toggleReminder,
    setTrackingMode,
  };
}
