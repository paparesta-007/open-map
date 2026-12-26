import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { MoviaLanding } from './components/landing/MoviaLanding';
import { StationMonitorPage } from './components/station/StationMonitorPage';
import MapApp from './MapApp';
import { resolveRouteView } from './utils/urlRouting';

const ItineraryPage = lazy(() => import('./components/itinerary/ItineraryPage'));
const SchedulesPage = lazy(() => import('./components/schedules/SchedulesPage'));

export type { TripSelectionFallback } from './MapApp';

export default function App() {
  const [loc, setLoc] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  const resolved = resolveRouteView(loc.pathname, loc.search);

  useEffect(() => {
    if (resolved.shouldCanonicalizeToMap) {
      const target = `/map${loc.search}`;
      window.history.replaceState({}, '', target);
      setLoc({ pathname: '/map', search: loc.search });
    }
  }, [resolved.shouldCanonicalizeToMap, loc.search]);

  useEffect(() => {
    const onPopState = () => {
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (resolved.view === 'landing') {
      document.title = 'LiveTracking · Trasporti in tempo reale';
    } else if (resolved.view === 'itinerary') {
      document.title = 'Itinerario · Movia';
    } else if (resolved.view === 'schedules') {
      document.title = 'Orari & Fermate · Movia';
    } else if (resolved.view === 'station') {
      document.title = 'Tabellone Stazioni RFI · Movia';
    } else if (!window.location.search.includes('inizio=') && !window.location.search.includes('fromLat=')) {
      document.title = 'Mappa Live · LiveTracking';
    }
  }, [resolved.view]);

  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    const url = new URL(to, window.location.origin);
    const next = `${url.pathname}${url.search}`;
    if (opts?.replace) {
      window.history.replaceState({}, '', next);
    } else {
      window.history.pushState({}, '', next);
    }
    setLoc({ pathname: url.pathname, search: url.search });
  }, []);

  if (resolved.view === 'landing') {
    return <MoviaLanding onNavigate={(to) => navigate(to)} />;
  }

  if (resolved.view === 'itinerary') {
    return (
      <Suspense fallback={<div className="min-h-dvh w-full bg-white" />}>
        <ItineraryPage onNavigate={(to, opts) => navigate(to, opts)} />
      </Suspense>
    );
  }

  if (resolved.view === 'schedules') {
    return (
      <Suspense fallback={<div className="min-h-dvh w-full bg-white" />}>
        <SchedulesPage onNavigate={(to, opts) => navigate(to, opts)} />
      </Suspense>
    );
  }

  if (resolved.view === 'station' || resolved.view === 'station-v2') {
    return <StationMonitorPage onNavigate={(to, opts) => navigate(to, opts)} />;
  }

  return <MapApp onNavigateHome={() => navigate('/')} />;
}
