import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowRight,
  Bell,
  Bus,
  CalendarClock,
  Clock,
  Compass,
  LocateFixed,
  MapPin,
  Navigation,
  Share2,
  Ship,
  TrainFront,
  TramFront,
} from 'lucide-react';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { RecentTripRecord, TripPlannerPoint, UnifiedSearchResponse } from '../types';
import {
  buildMapUrl,
  isValidLocalDateString,
  isValidLocalTimeString,
  parseCoordPair,
  toLocalDateInputValue,
  toLocalTimeInputValue,
  type TimingMode,
} from '../utils/urlRouting';

interface LandingPageProps {
  onNavigate: (to: string) => void;
}

interface QuickCandidate {
  id: string;
  label: string;
  sub: string;
  badge: string;
  kind: 'station' | 'metro' | 'tram' | 'bus' | 'ship' | 'place';
  point: TripPlannerPoint;
}

interface CityShowcase {
  name: string;
  modes: string;
  lat: number;
  lon: number;
  zoom: number;
  lineDots: string[];
}

const CITY_PRESETS: CityShowcase[] = [
  {
    name: 'Torino',
    modes: 'Metro M1, Tram, Bus',
    lat: 45.0703,
    lon: 7.6869,
    zoom: 13,
    lineDots: ['#0066B3', '#16A34A', '#F59E0B'],
  },
  {
    name: 'Milano',
    modes: 'Metro M1–M5, Tram, Bus',
    lat: 45.4642,
    lon: 9.19,
    zoom: 13,
    lineDots: ['#E11D48', '#15803D', '#EAB308', '#0284C7', '#7C3AED'],
  },
  {
    name: 'Roma',
    modes: 'Metro A/B/C, Tram, Bus',
    lat: 41.9028,
    lon: 12.4964,
    zoom: 13,
    lineDots: ['#EA580C', '#0284C7', '#15803D'],
  },
  {
    name: 'Napoli',
    modes: 'Metro, Funicolari, Bus',
    lat: 40.8518,
    lon: 14.2681,
    zoom: 13,
    lineDots: ['#0284C7', '#15803D', '#EA580C'],
  },
  {
    name: 'Bologna',
    modes: 'Bus, SFM, Treni',
    lat: 44.4949,
    lon: 11.3426,
    zoom: 13,
    lineDots: ['#DC2626', '#0066B3'],
  },
  {
    name: 'Firenze',
    modes: 'Tramvia, Bus, Treni',
    lat: 43.7696,
    lon: 11.2558,
    zoom: 13,
    lineDots: ['#1D4ED8', '#DC2626'],
  },
  {
    name: 'Venezia',
    modes: 'Vaporetti, Bus, Treni',
    lat: 45.4408,
    lon: 12.3155,
    zoom: 13,
    lineDots: ['#0284C7', '#0D9488'],
  },
  {
    name: 'Genova',
    modes: 'Metro, Bus, Treni',
    lat: 44.4056,
    lon: 8.9463,
    zoom: 13,
    lineDots: ['#DC2626', '#15803D'],
  },
];

const FEATURED_LIVE_ROUTES: Array<{
  badge: string;
  badgeBg: string;
  badgeFg?: string;
  title: string;
  subtitle: string;
  duration: string;
  status: string;
  from: TripPlannerPoint;
  to: TripPlannerPoint;
}> = [
  {
    badge: 'M1',
    badgeBg: '#E11D48',
    title: 'Porta Nuova → Lingotto',
    subtitle: 'Torino · Diretto ogni 4 min',
    duration: '19 min',
    status: 'Live',
    from: { lat: 45.0622, lon: 7.678, name: 'Porta Nuova' },
    to: { lat: 45.032, lon: 7.663, name: 'Lingotto' },
  },
  {
    badge: 'FR',
    badgeBg: '#C8102E',
    title: 'Torino → Milano Centrale',
    subtitle: 'Alta velocità · Diretto',
    duration: '58 min',
    status: 'In orario',
    from: { lat: 45.0622, lon: 7.678, name: 'Torino Porta Nuova' },
    to: { lat: 45.4859, lon: 9.2043, name: 'Milano Centrale' },
  },
  {
    badge: 'MB',
    badgeBg: '#0066B3',
    title: 'Termini → Colosseo',
    subtitle: 'Roma · 2 fermate',
    duration: '9 min',
    status: 'Live',
    from: { lat: 41.9009, lon: 12.502, name: 'Roma Termini' },
    to: { lat: 41.8902, lon: 12.4922, name: 'Colosseo' },
  },
];

function readRecentTrips(): RecentTripRecord[] {
  try {
    const raw = window.localStorage.getItem('gt3d:recent-trips:v1');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r) =>
          r?.from &&
          r?.to &&
          Number.isFinite(r.from.lat) &&
          Number.isFinite(r.from.lon) &&
          Number.isFinite(r.to.lat) &&
          Number.isFinite(r.to.lon),
      )
      .slice(0, 2);
  } catch {
    return [];
  }
}

function CandidateIcon({ kind }: { kind: QuickCandidate['kind'] }) {
  const cls = 'h-3.5 w-3.5 shrink-0 text-[#5C6573]';
  switch (kind) {
    case 'station':
    case 'metro':
      return <TrainFront className={cls} />;
    case 'tram':
      return <TramFront className={cls} />;
    case 'bus':
      return <Bus className={cls} />;
    case 'ship':
      return <Ship className={cls} />;
    default:
      return <MapPin className={cls} />;
  }
}

export function LandingPage({ onNavigate }: LandingPageProps) {
  const [fromPoint, setFromPoint] = useState<TripPlannerPoint | null>(null);
  const [toPoint, setToPoint] = useState<TripPlannerPoint | null>(null);
  const [fromQuery, setFromQuery] = useState('');
  const [toQuery, setToQuery] = useState('');
  const [activeField, setActiveField] = useState<'from' | 'to' | null>(null);
  const [suggestions, setSuggestions] = useState<QuickCandidate[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [timingMode, setTimingMode] = useState<TimingMode>('now');
  const [targetDate, setTargetDate] = useState(() => toLocalDateInputValue(new Date()));
  const [targetTime, setTargetTime] = useState(() => toLocalTimeInputValue(new Date()));
  const [locating, setLocating] = useState<'none' | 'hero' | 'from'>('none');
  const [geoError, setGeoError] = useState<string | null>(null);
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [apiOnline, setApiOnline] = useState<boolean>(false);
  const [recentTrips, setRecentTrips] = useState<RecentTripRecord[]>([]);
  const formRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRecentTrips(readRecentTrips());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2_500);
    fetch(`${API_HTTP_BASE}/health`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { status?: string; stats?: { total?: number }; totalVehicles?: number } | null) => {
        if (!data) return;
        setApiOnline(true);
        const total = data.stats?.total ?? data.totalVehicles;
        if (typeof total === 'number' && total > 0) {
          setLiveCount(total);
        }
      })
      .catch(() => {
        // Silent fallback if health endpoint is temporarily unreachable
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (formRef.current && !formRef.current.contains(e.target as Node)) {
        setActiveField(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (!activeField) {
      setSuggestions([]);
      return;
    }
    const raw = (activeField === 'from' ? fromQuery : toQuery).trim();
    if (raw.length < 2 || parseCoordPair(raw)) {
      setSuggestions([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `${API_HTTP_BASE}/api/search?${new URLSearchParams({ q: raw, limit: '6' }).toString()}`,
          { signal: controller.signal },
        );
        if (!res.ok || controller.signal.aborted) return;
        const json = (await res.json()) as UnifiedSearchResponse;
        const items: QuickCandidate[] = [];

        for (const s of (json.stops ?? []).filter((x) => x.vehicleType === 'train').slice(0, 3)) {
          items.push({
            id: `st-${s.feedId}-${s.stopId}`,
            label: s.stopName,
            sub: s.feedId,
            badge: 'Treno',
            kind: 'station',
            point: { lat: s.lat, lon: s.lon, name: s.stopName, stopId: s.stopId, feedId: s.feedId },
          });
        }
        for (const p of (json.places ?? []).slice(0, 4)) {
          if (items.some((it) => it.label.toLowerCase() === p.name.toLowerCase())) continue;
          items.push({
            id: `pl-${p.id}`,
            label: p.name,
            sub: p.subtitle || (p.kind === 'station' ? 'Stazione' : 'Luogo'),
            badge: p.kind === 'station' ? 'Stazione' : p.kind === 'city' ? 'Città' : 'Luogo',
            kind: p.kind === 'station' ? 'station' : 'place',
            point: { lat: p.lat, lon: p.lon, name: p.name },
          });
        }
        for (const s of (json.stops ?? []).filter((x) => x.vehicleType !== 'train').slice(0, 3)) {
          items.push({
            id: `st-${s.feedId}-${s.stopId}`,
            label: s.stopName,
            sub: s.stopCode ? `${s.feedId} · #${s.stopCode}` : s.feedId,
            badge:
              s.vehicleType === 'metro'
                ? 'Metro'
                : s.vehicleType === 'tram'
                  ? 'Tram'
                  : s.vehicleType === 'ship'
                    ? 'Traghetto'
                    : 'Fermata',
            kind:
              s.vehicleType === 'metro'
                ? 'metro'
                : s.vehicleType === 'tram'
                  ? 'tram'
                  : s.vehicleType === 'ship'
                    ? 'ship'
                    : 'bus',
            point: { lat: s.lat, lon: s.lon, name: s.stopName, stopId: s.stopId, feedId: s.feedId },
          });
        }

        if (!controller.signal.aborted) {
          setSuggestions(items.slice(0, 7));
          setActiveIdx(0);
        }
      } catch {
        // ignore aborts
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeField, fromQuery, toQuery]);

  const applyCandidate = (field: 'from' | 'to', cand: QuickCandidate) => {
    if (field === 'from') {
      setFromPoint(cand.point);
      setFromQuery(cand.point.name || cand.label);
    } else {
      setToPoint(cand.point);
      setToQuery(cand.point.name || cand.label);
    }
    setActiveField(null);
    setSuggestions([]);
  };

  const tryCommitCoords = (field: 'from' | 'to'): TripPlannerPoint | null => {
    const raw = (field === 'from' ? fromQuery : toQuery).trim();
    const coord = parseCoordPair(raw);
    if (!coord) return null;
    const pt: TripPlannerPoint = {
      lat: coord.lat,
      lon: coord.lon,
      name: `${coord.lat.toFixed(4)}, ${coord.lon.toFixed(4)}`,
    };
    if (field === 'from') setFromPoint(pt);
    else setToPoint(pt);
    return pt;
  };

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(href);
  };

  const handleLocateHero = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoError('Geolocalizzazione non disponibile sul browser.');
      return;
    }
    setGeoError(null);
    setLocating('hero');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating('none');
        onNavigate(
          buildMapUrl({
            center: { lat: pos.coords.latitude, lon: pos.coords.longitude, zoom: 14 },
          }),
        );
      },
      () => {
        setLocating('none');
        setGeoError('Attiva la posizione nel browser per centrare la mappa vicino a te.');
      },
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 60_000 },
    );
  };

  const handleLocateFrom = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setLocating('from');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating('none');
        setFromPoint({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          name: 'La mia posizione',
        });
        setFromQuery('La mia posizione');
      },
      () => setLocating('none'),
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 60_000 },
    );
  };

  const handleSwap = () => {
    setFromPoint(toPoint);
    setToPoint(fromPoint);
    setFromQuery(toQuery);
    setToQuery(fromQuery);
  };

  const canSubmit = Boolean(
    (fromPoint || parseCoordPair(fromQuery)) &&
      (toPoint || parseCoordPair(toQuery)) &&
      (timingMode === 'now' ||
        (isValidLocalDateString(targetDate) && isValidLocalTimeString(targetTime))),
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedFrom = fromPoint ?? tryCommitCoords('from');
    const resolvedTo = toPoint ?? tryCommitCoords('to');
    if (!resolvedFrom || !resolvedTo) return;
    onNavigate(
      buildMapUrl({
        from: resolvedFrom,
        to: resolvedTo,
        timingMode,
        targetDate: timingMode !== 'now' ? targetDate : undefined,
        targetTime: timingMode !== 'now' ? targetTime : undefined,
      }),
    );
  };

  const handleKeyDown = (field: 'from' | 'to', e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Escape') {
      setActiveField(null);
    } else if (e.key === 'Enter') {
      if (activeField === field && suggestions[activeIdx]) {
        e.preventDefault();
        applyCandidate(field, suggestions[activeIdx]);
      } else if (parseCoordPair(field === 'from' ? fromQuery : toQuery)) {
        e.preventDefault();
        tryCommitCoords(field);
        setActiveField(null);
      }
    }
  };

  const todayStr = toLocalDateInputValue(new Date());
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrowStr = toLocalDateInputValue(tomorrowDate);

  return (
    <div className="h-full w-full overflow-y-auto overflow-x-hidden bg-[#F4F6FA] text-[#0C1220]">
      {/* Dark Atmospheric Midnight Rail Hero */}
      <div className="relative overflow-hidden bg-[#0C1220] text-white">
        {/* Ambient Lighting Layers */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-32 -right-24 h-[460px] w-[460px] rounded-full opacity-60 blur-[90px]"
          style={{ background: 'radial-gradient(circle, rgba(0,102,255,0.42) 0%, rgba(0,102,255,0) 72%)' }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-36 -left-24 h-[420px] w-[420px] rounded-full opacity-55 blur-[95px]"
          style={{ background: 'radial-gradient(circle, rgba(16,185,129,0.28) 0%, rgba(16,185,129,0) 72%)' }}
        />

        {/* Animated Stylized Transit Corridor Map */}
        <svg
          aria-hidden="true"
          viewBox="0 0 1440 720"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.26]"
        >
          <defs>
            <linearGradient id="rail-cobalt" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#0066FF" stopOpacity="0.1" />
              <stop offset="50%" stopColor="#3B82F6" stopOpacity="0.9" />
              <stop offset="100%" stopColor="#0066FF" stopOpacity="0.1" />
            </linearGradient>
            <linearGradient id="rail-crimson" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="#E11D48" stopOpacity="0.1" />
              <stop offset="55%" stopColor="#F43F5E" stopOpacity="0.8" />
              <stop offset="100%" stopColor="#E11D48" stopOpacity="0.1" />
            </linearGradient>
            <linearGradient id="rail-emerald" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.08" />
              <stop offset="50%" stopColor="#34D399" stopOpacity="0.7" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.08" />
            </linearGradient>
          </defs>

          {/* Subtle Cartographic Grid */}
          <g stroke="rgba(255,255,255,0.06)" strokeWidth="1">
            <path d="M0 180H1440M0 360H1440M0 540H1440" />
            <path d="M240 0V720M560 0V720M880 0V720M1200 0V720" />
          </g>

          {/* Base Corridor Curves */}
          <path d="M-80 540 C 260 440, 420 260, 790 250 S 1180 140, 1520 90" fill="none" stroke="url(#rail-cobalt)" strokeWidth="2.5" />
          <path d="M-60 220 C 300 320, 560 470, 920 420 S 1220 290, 1500 340" fill="none" stroke="url(#rail-crimson)" strokeWidth="2" />
          <path d="M120 760 C 360 560, 620 410, 880 280 S 1160 100, 1340 -40" fill="none" stroke="url(#rail-emerald)" strokeWidth="2" />

          {/* Flowing Animated Pulses */}
          <path
            d="M-80 540 C 260 440, 420 260, 790 250 S 1180 140, 1520 90"
            fill="none"
            stroke="#93C5FD"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray="10 54"
            className="transit-flow-line"
          />
          <path
            d="M-60 220 C 300 320, 560 470, 920 420 S 1220 290, 1500 340"
            fill="none"
            stroke="#FDA4AF"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="8 56"
            className="transit-flow-line-slow"
          />

          {/* Glowing Transit Nodes */}
          <g fill="#FFFFFF">
            <circle cx="790" cy="250" r="4.5" opacity="0.85" />
            <circle cx="920" cy="420" r="4" opacity="0.7" />
            <circle cx="1140" cy="186" r="4.5" opacity="0.8" />
            <circle cx="545" cy="368" r="3.5" opacity="0.65" />
          </g>
        </svg>

        {/* Floating Liquid Glass Nav Pill */}
        <header className="relative z-30 px-4 pt-3 sm:px-6 sm:pt-4">
          <div className="liquid-glass-dark mx-auto flex h-13 max-w-[1080px] items-center justify-between rounded-full px-3 sm:px-4">
            <a
              href="/"
              onClick={(e) => handleLinkClick(e, '/')}
              className="inline-flex items-center gap-2.5 pl-1 text-[15px] font-bold tracking-[-0.02em] text-white"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#0066FF] shadow-[0_0_16px_rgba(0,102,255,0.55)]">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 12L13 4" stroke="white" strokeWidth="2" strokeLinecap="round" />
                  <circle cx="3" cy="12" r="2.2" fill="#0C1220" stroke="white" strokeWidth="1.7" />
                  <circle cx="13" cy="4" r="2.2" fill="#FFFFFF" />
                </svg>
              </span>
              <span>LiveTracking</span>
            </a>

            <nav className="hidden items-center gap-6 text-[13.5px] font-medium text-[#CBD5E1] md:flex">
              <a href="#citta" className="transition hover:text-white">
                Città
              </a>
              <a href="#funzioni" className="transition hover:text-white">
                Come funziona
              </a>
            </nav>

            <div className="flex items-center gap-2.5">
              {apiOnline && (
                <span className="hidden items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[12px] font-medium text-[#D1FAE5] tnum sm:inline-flex">
                  <span className="relative flex h-2 w-2">
                    <span className="beacon-ring absolute inline-flex h-full w-full rounded-full bg-[#34D399]" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-[#10B981]" />
                  </span>
                  {liveCount ? `${liveCount.toLocaleString('it-IT')} live` : 'Live'}
                </span>
              )}
              <a
                href="/map"
                onClick={(e) => handleLinkClick(e, '/map')}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-semibold text-[#0C1220] shadow-sm transition hover:bg-[#E8EEF8]"
              >
                <span>Apri mappa</span>
              </a>
            </div>
          </div>
        </header>

        {/* Main Hero Content */}
        <section className="relative z-20 mx-auto max-w-[1080px] px-4 pt-9 pb-14 sm:px-6 sm:pt-12 sm:pb-16 lg:pt-14 lg:pb-20">
          <div className="grid items-center gap-9 lg:grid-cols-[1.08fr_0.92fr] lg:gap-12">
            {/* Left Column: Headline + Instant Route Composer */}
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[12.5px] font-medium text-[#E2E8F0] backdrop-blur-md">
                <span className="relative flex h-2 w-2">
                  <span className="beacon-ring absolute inline-flex h-full w-full rounded-full bg-[#34D399]" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#10B981]" />
                </span>
                <span className="tnum">
                  {liveCount
                    ? `In diretta in tutta Italia · ${liveCount.toLocaleString('it-IT')} mezzi`
                    : 'In diretta in tutta Italia'}
                </span>
              </div>

              <h1 className="mt-4 max-w-[14ch] text-[36px] font-extrabold leading-[1.05] tracking-[-0.035em] text-white sm:text-[48px] lg:text-[54px]">
                Ogni treno, metro e bus. In diretta.
              </h1>
              <p className="mt-3.5 max-w-[44ch] text-[15.5px] leading-[1.6] text-[#B8C2D4] sm:text-[16.5px]">
                Guarda dov&apos;è il tuo mezzo adesso, controlla ritardi e binari e trova il
                percorso più veloce porta a porta.
              </p>

              {/* Floating Route Composer Card */}
              <div
                ref={formRef}
                className="mt-6 rounded-[24px] border border-white/70 bg-white/95 p-3.5 text-[#0C1220] shadow-[0_24px_60px_rgba(0,0,0,0.36)] backdrop-blur-xl sm:p-4"
              >
                <form onSubmit={handleSubmit} className="space-y-2.5">
                  <div className="relative flex items-center gap-2">
                    <div className="flex-1 overflow-hidden rounded-[18px] border border-black/[0.08] bg-[#F6F8FB] divide-y divide-black/[0.06] transition focus-within:border-[#0066FF] focus-within:bg-white">
                      {/* Origin */}
                      <div className="flex items-center">
                        <span
                          className="ml-3.5 h-2.5 w-2.5 shrink-0 rounded-full border-2 border-[#0E9F6E] bg-white"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={fromQuery}
                          onFocus={() => setActiveField('from')}
                          onChange={(e) => {
                            setFromQuery(e.target.value);
                            setFromPoint(null);
                            setActiveField('from');
                          }}
                          onBlur={() => tryCommitCoords('from')}
                          onKeyDown={(e) => handleKeyDown('from', e)}
                          placeholder="Da dove parti?"
                          aria-label="Partenza"
                          className="w-full bg-transparent px-3 py-3 text-[15px] font-medium text-[#0C1220] placeholder-[#7B8494] outline-none sm:py-2.5 sm:text-[14.5px]"
                        />
                        <button
                          type="button"
                          onClick={handleLocateFrom}
                          title="Usa la mia posizione"
                          aria-label="Usa la mia posizione come partenza"
                          className={`mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#5C6573] transition hover:bg-black/[0.06] hover:text-[#0C1220] cursor-pointer ${
                            locating === 'from' ? 'text-[#0066FF] animate-pulse' : ''
                          }`}
                        >
                          <LocateFixed className="h-4 w-4" />
                        </button>
                      </div>

                      {/* Destination */}
                      <div className="flex items-center">
                        <span
                          className="ml-3.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#E11D48]"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={toQuery}
                          onFocus={() => setActiveField('to')}
                          onChange={(e) => {
                            setToQuery(e.target.value);
                            setToPoint(null);
                            setActiveField('to');
                          }}
                          onBlur={() => tryCommitCoords('to')}
                          onKeyDown={(e) => handleKeyDown('to', e)}
                          placeholder="Dove vuoi andare?"
                          aria-label="Destinazione"
                          className="w-full bg-transparent px-3 py-3 text-[15px] font-medium text-[#0C1220] placeholder-[#7B8494] outline-none sm:py-2.5 sm:text-[14.5px]"
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleSwap}
                      aria-label="Inverti partenza e destinazione"
                      title="Inverti"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-black/[0.08] bg-[#F6F8FB] text-[#475569] transition hover:bg-white hover:text-[#0C1220] active:scale-95 cursor-pointer"
                    >
                      <ArrowDownUp className="h-4 w-4" />
                    </button>

                    {/* Autocomplete */}
                    {activeField && suggestions.length > 0 && (
                      <div
                        role="listbox"
                        className="absolute left-0 right-0 top-full z-40 mt-2 max-h-60 overflow-y-auto rounded-2xl border border-black/[0.08] bg-white shadow-[0_18px_40px_rgba(12,18,32,0.18)] divide-y divide-black/[0.05]"
                      >
                        {suggestions.map((item, idx) => (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={idx === activeIdx}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              applyCandidate(activeField, item);
                            }}
                            className={`flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left transition cursor-pointer ${
                              idx === activeIdx ? 'bg-[#F1F5F9]' : 'hover:bg-[#F8FAFC]'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <CandidateIcon kind={item.kind} />
                              <div className="min-w-0">
                                <div className="truncate text-[13.5px] font-semibold text-[#0C1220]">
                                  {item.label}
                                </div>
                                <div className="truncate text-[12px] text-[#64748B]">{item.sub}</div>
                              </div>
                            </div>
                            <span className="shrink-0 rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-medium text-[#475569]">
                              {item.badge}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Single-Row Timing Strip */}
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                    <div className="inline-flex shrink-0 rounded-full bg-black/[0.05] p-0.5 text-[12px]">
                      {(
                        [
                          ['now', 'Parti ora'],
                          ['depart_at', 'Parti alle'],
                          ['arrive_by', 'Arriva entro'],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => {
                            if (id !== 'now' && timingMode === 'now') {
                              const now = new Date();
                              setTargetDate(toLocalDateInputValue(now));
                              setTargetTime(toLocalTimeInputValue(now));
                            }
                            setTimingMode(id);
                          }}
                          className={`whitespace-nowrap rounded-full px-3 py-1.5 font-semibold transition cursor-pointer ${
                            timingMode === id
                              ? 'bg-white text-[#0C1220] shadow-xs'
                              : 'text-[#5C6573] hover:text-[#0C1220]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {timingMode !== 'now' && (
                      <>
                        <button
                          type="button"
                          onClick={() => setTargetDate(todayStr)}
                          className={`shrink-0 rounded-full px-2.5 py-1.5 text-[12px] font-semibold transition cursor-pointer ${
                            targetDate === todayStr
                              ? 'bg-[#0C1220] text-white'
                              : 'bg-black/[0.05] text-[#475569] hover:text-[#0C1220]'
                          }`}
                        >
                          Oggi
                        </button>
                        <button
                          type="button"
                          onClick={() => setTargetDate(tomorrowStr)}
                          className={`shrink-0 rounded-full px-2.5 py-1.5 text-[12px] font-semibold transition cursor-pointer ${
                            targetDate === tomorrowStr
                              ? 'bg-[#0C1220] text-white'
                              : 'bg-black/[0.05] text-[#475569] hover:text-[#0C1220]'
                          }`}
                        >
                          Domani
                        </button>
                      </>
                    )}
                  </div>

                  {timingMode !== 'now' && (
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        value={targetDate}
                        onChange={(e) => {
                          if (e.target.value) setTargetDate(e.target.value);
                        }}
                        aria-label="Data"
                        className="tnum flex-1 rounded-full border border-black/[0.08] bg-[#F6F8FB] px-3 py-2 text-[13px] font-medium text-[#0C1220] outline-none focus:border-[#0066FF] focus:bg-white"
                      />
                      <input
                        type="time"
                        value={targetTime}
                        onChange={(e) => setTargetTime(e.target.value)}
                        aria-label="Ora"
                        className="tnum w-28 rounded-full border border-black/[0.08] bg-[#F6F8FB] px-3 py-2 text-[13px] font-medium text-[#0C1220] outline-none focus:border-[#0066FF] focus:bg-white"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={!canSubmit}
                    className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0066FF] px-5 text-[15px] font-semibold text-white shadow-[0_8px_22px_rgba(0,102,255,0.34)] transition hover:bg-[#0052CC] active:scale-[0.99] disabled:bg-[#DCE3EE] disabled:text-[#556275] disabled:shadow-none disabled:cursor-not-allowed cursor-pointer"
                  >
                    <span>Trova percorso</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </form>

                {recentTrips.length > 0 && (
                  <div className="mt-3 flex items-center gap-2 overflow-x-auto no-scrollbar border-t border-black/[0.06] pt-2.5">
                    <Clock className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
                    {recentTrips.map((rt, idx) => {
                      const href = buildMapUrl({ from: rt.from, to: rt.to });
                      return (
                        <a
                          key={`${rt.savedAt}-${idx}`}
                          href={href}
                          onClick={(e) => handleLinkClick(e, href)}
                          className="shrink-0 rounded-full bg-black/[0.045] px-2.5 py-1 text-[12px] font-medium text-[#334155] transition hover:bg-black/[0.08]"
                        >
                          {rt.from.name || 'Partenza'} → {rt.to.name || 'Arrivo'}
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Secondary Quick Actions below Route Composer */}
              <div className="mt-4 flex flex-wrap items-center gap-3 text-[13.5px] font-medium">
                <a
                  href="/map"
                  onClick={(e) => handleLinkClick(e, '/map')}
                  className="inline-flex items-center gap-1.5 text-white underline-offset-4 transition hover:underline"
                >
                  <Compass className="h-4 w-4 text-[#60A5FA]" />
                  <span>Esplora la mappa live</span>
                </a>
                <button
                  type="button"
                  onClick={handleLocateHero}
                  disabled={locating === 'hero'}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5 text-[#E2E8F0] backdrop-blur-md transition hover:bg-white/15 hover:text-white disabled:opacity-60 cursor-pointer"
                >
                  <LocateFixed className="h-3.5 w-3.5 text-[#34D399]" />
                  <span>{locating === 'hero' ? 'Ricerca…' : 'Intorno a me'}</span>
                </button>
              </div>
              {geoError && (
                <p className="mt-2.5 text-[12.5px] text-[#FCA5A5]" role="alert">
                  {geoError}
                </p>
              )}
            </div>

            {/* Right Column: Interactive Floating Transit Preview Stack */}
            <div className="liquid-glass-dark relative rounded-[28px] p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 pb-3.5">
                <span className="text-[13px] font-semibold text-white">Partenze e tratte in diretta</span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/15 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#6EE7B7]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                  Live
                </span>
              </div>

              <div className="space-y-2.5">
                {FEATURED_LIVE_ROUTES.map((item) => {
                  const href = buildMapUrl({ from: item.from, to: item.to });
                  return (
                    <a
                      key={item.title}
                      href={href}
                      onClick={(e) => handleLinkClick(e, href)}
                      className="group flex items-center justify-between gap-3 rounded-2xl border border-white/12 bg-white/[0.08] p-3.5 transition hover:border-white/25 hover:bg-white/[0.14]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[13px] font-extrabold shadow-sm"
                          style={{ backgroundColor: item.badgeBg, color: item.badgeFg ?? '#FFFFFF' }}
                        >
                          {item.badge}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold text-white">
                            {item.title}
                          </div>
                          <div className="mt-0.5 truncate text-[12px] text-[#B8C2D4]">
                            {item.subtitle}
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0 text-right tnum">
                        <div className="text-[14.5px] font-bold text-white">{item.duration}</div>
                        <div className="text-[11px] font-medium text-[#6EE7B7]">{item.status}</div>
                      </div>
                    </a>
                  );
                })}
              </div>

              {/* Stylized Floating Glass Preview Bar */}
              <div className="mt-4 flex items-center justify-between gap-2 rounded-full border border-white/18 bg-white/10 px-3 py-2 backdrop-blur-md">
                <div className="flex items-center gap-2 text-[12px] font-medium text-[#E2E8F0]">
                  <Navigation className="h-3.5 w-3.5 text-[#60A5FA]" />
                  <span>Tocca una tratta per aprirla sulla mappa</span>
                </div>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-white/70" />
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Interactive City Explorer */}
      <section id="citta" className="mx-auto max-w-[1080px] px-4 py-12 sm:px-6 sm:py-16">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[26px] font-bold tracking-[-0.03em] text-[#0C1220] sm:text-[32px]">
              Scegli la tua città
            </h2>
            <p className="mt-1.5 text-[15px] text-[#5C6573]">
              Apri la mappa già centrata su metro, tram, bus e stazioni locali.
            </p>
          </div>
          <a
            href="/map"
            onClick={(e) => handleLinkClick(e, '/map')}
            className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#0066FF] hover:underline"
          >
            <span>Vedi tutta Italia</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </a>
        </div>

        <div className="mt-6 flex gap-3 overflow-x-auto snap-x no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
          {CITY_PRESETS.map((city) => {
            const href = buildMapUrl({
              center: { lat: city.lat, lon: city.lon, zoom: city.zoom },
            });
            return (
              <a
                key={city.name}
                href={href}
                onClick={(e) => handleLinkClick(e, href)}
                className="group min-w-[205px] snap-start rounded-[22px] border border-black/[0.06] bg-white p-4 shadow-[0_2px_10px_rgba(12,18,32,0.04)] transition hover:-translate-y-0.5 hover:border-[#0066FF]/35 hover:shadow-[0_10px_28px_rgba(12,18,32,0.08)] sm:min-w-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {city.lineDots.map((hex, i) => (
                      <span
                        key={`${city.name}-${i}`}
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: hex }}
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                  <ArrowRight className="h-4 w-4 text-[#94A3B8] transition group-hover:translate-x-0.5 group-hover:text-[#0066FF]" />
                </div>
                <div className="mt-4 text-[17px] font-bold tracking-[-0.02em] text-[#0C1220]">
                  {city.name}
                </div>
                <div className="mt-0.5 text-[13px] text-[#5C6573]">{city.modes}</div>
              </a>
            );
          })}
        </div>
      </section>

      {/* Consumer Feature Bento */}
      <section id="funzioni" className="mx-auto max-w-[1080px] px-4 pb-14 sm:px-6 sm:pb-20">
        <div className="grid gap-4 md:grid-cols-3">
          {/* Wide Card 1: Multimodal Comparison */}
          <div className="rounded-[26px] border border-black/[0.06] bg-white p-6 shadow-[0_2px_10px_rgba(12,18,32,0.04)] md:col-span-2">
            <h3 className="text-[20px] font-bold tracking-[-0.025em] text-[#0C1220]">
              Un solo percorso, tutti i modi
            </h3>
            <p className="mt-1.5 max-w-[52ch] text-[14.5px] leading-[1.55] text-[#5C6573]">
              Confronta in un colpo d&apos;occhio mezzi pubblici, treni, auto, bici e percorsi a
              piedi con orario di arrivo e coincidenze.
            </p>
            <div className="mt-5 grid gap-2.5 sm:grid-cols-3">
              {[
                { label: 'Metro M1', time: '19 min', note: 'Consigliato', tone: 'bg-[#0066FF]/10 text-[#0052CC]' },
                { label: 'Bicicletta', time: '19 min', note: 'Zero emissioni', tone: 'bg-[#0E9F6E]/10 text-[#047857]' },
                { label: 'Auto', time: '11 min', note: 'Con parcheggi', tone: 'bg-black/[0.05] text-[#334155]' },
              ].map((opt) => (
                <div key={opt.label} className="rounded-2xl bg-[#F4F6FA] p-3.5">
                  <div className="text-[13px] font-semibold text-[#0C1220]">{opt.label}</div>
                  <div className="mt-1 text-[20px] font-bold tracking-[-0.02em] text-[#0C1220] tnum">
                    {opt.time}
                  </div>
                  <span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${opt.tone}`}>
                    {opt.note}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Card 2: Live Arrivals & Tracks */}
          <div className="rounded-[26px] border border-black/[0.06] bg-white p-6 shadow-[0_2px_10px_rgba(12,18,32,0.04)]">
            <h3 className="text-[20px] font-bold tracking-[-0.025em] text-[#0C1220]">
              Orari e binari live
            </h3>
            <p className="mt-1.5 text-[14.5px] leading-[1.55] text-[#5C6573]">
              Segui ritardi, anticipi e passaggi reali fermata per fermata.
            </p>
            <div className="mt-5 space-y-2.5">
              <div className="flex items-center justify-between rounded-2xl bg-[#F4F6FA] px-3.5 py-3">
                <div>
                  <div className="text-[13.5px] font-bold text-[#0C1220]">FR 9587</div>
                  <div className="text-[12px] text-[#5C6573]">Binario 4</div>
                </div>
                <span className="rounded-full bg-[#0E9F6E]/12 px-2.5 py-1 text-[11.5px] font-semibold text-[#047857]">
                  In orario
                </span>
              </div>
              <div className="flex items-center justify-between rounded-2xl bg-[#F4F6FA] px-3.5 py-3">
                <div>
                  <div className="text-[13.5px] font-bold text-[#0C1220]">Tram 4</div>
                  <div className="text-[12px] text-[#5C6573]">Direzione Falchera</div>
                </div>
                <span className="tnum rounded-full bg-[#0066FF]/12 px-2.5 py-1 text-[11.5px] font-semibold text-[#0052CC]">
                  2 min
                </span>
              </div>
            </div>
          </div>

          {/* Card 3: Any Date */}
          <div className="rounded-[26px] border border-black/[0.06] bg-white p-6 shadow-[0_2px_10px_rgba(12,18,32,0.04)]">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#0066FF]/10 text-[#0066FF]">
              <CalendarClock className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-[20px] font-bold tracking-[-0.025em] text-[#0C1220]">
              Parti ora o tra un mese
            </h3>
            <p className="mt-1.5 text-[14.5px] leading-[1.55] text-[#5C6573]">
              Scegli quando partire o entro che ora arrivare, anche con settimane di anticipo.
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5 text-[12px] font-semibold text-[#334155]">
              {['Oggi', 'Domani', 'Weekend', 'Qualsiasi data'].map((tag) => (
                <span key={tag} className="rounded-full bg-[#F4F6FA] px-3 py-1">
                  {tag}
                </span>
              ))}
            </div>
          </div>

          {/* Wide Card 4: One-Handed Mobile Experience */}
          <div className="rounded-[26px] border border-black/[0.06] bg-white p-6 shadow-[0_2px_10px_rgba(12,18,32,0.04)] md:col-span-2">
            <h3 className="text-[20px] font-bold tracking-[-0.025em] text-[#0C1220]">
              Pensata per usarla in movimento
            </h3>
            <p className="mt-1.5 max-w-[52ch] text-[14.5px] leading-[1.55] text-[#5C6573]">
              Controlli rapidi in basso a portata di pollice, preferiti sempre pronti e condivisione
              istantanea del percorso con chi viaggia con te.
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="flex items-start gap-3 rounded-2xl bg-[#F4F6FA] p-3.5">
                <LocateFixed className="mt-0.5 h-4 w-4 shrink-0 text-[#0066FF]" />
                <div className="text-[13px] font-semibold text-[#0C1220]">
                  Fermate vicine in un tocco
                </div>
              </div>
              <div className="flex items-start gap-3 rounded-2xl bg-[#F4F6FA] p-3.5">
                <Bell className="mt-0.5 h-4 w-4 shrink-0 text-[#0E9F6E]" />
                <div className="text-[13px] font-semibold text-[#0C1220]">
                  Avvisi prima della partenza
                </div>
              </div>
              <div className="flex items-start gap-3 rounded-2xl bg-[#F4F6FA] p-3.5">
                <Share2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0C1220]" />
                <div className="text-[13px] font-semibold text-[#0C1220]">
                  Link pronti da condividere
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Final Call to Action */}
      <section className="mx-auto max-w-[1080px] px-4 pb-12 sm:px-6">
        <div className="relative overflow-hidden rounded-[28px] bg-[#0C1220] px-6 py-10 text-center text-white sm:px-10 sm:py-12">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-45"
            style={{
              background:
                'radial-gradient(circle at 20% 20%, rgba(0,102,255,0.45) 0%, transparent 50%), radial-gradient(circle at 80% 80%, rgba(16,185,129,0.32) 0%, transparent 50%)',
            }}
          />
          <div className="relative z-10 mx-auto max-w-[520px]">
            <h2 className="text-[28px] font-bold tracking-[-0.03em] sm:text-[34px]">
              Pronto a partire?
            </h2>
            <p className="mt-2.5 text-[15px] text-[#B8C2D4]">
              Apri la mappa e segui treni, metro, tram e bus in tempo reale.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <a
                href="/map"
                onClick={(e) => handleLinkClick(e, '/map')}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-6 text-[14.5px] font-semibold text-[#0C1220] transition hover:bg-[#E8EEF8]"
              >
                <span>Apri la mappa</span>
                <ArrowRight className="h-4 w-4" />
              </a>
              <a
                href="/map?planner=1"
                onClick={(e) => handleLinkClick(e, '/map?planner=1')}
                className="inline-flex h-11 items-center rounded-full border border-white/20 bg-white/10 px-6 text-[14.5px] font-semibold text-white backdrop-blur-md transition hover:bg-white/18"
              >
                Pianifica percorso
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Minimal Consumer Footer */}
      <footer className="border-t border-black/[0.06] bg-white">
        <div className="mx-auto flex max-w-[1080px] flex-wrap items-center justify-between gap-4 px-4 py-6 text-[13px] text-[#5C6573] sm:px-6">
          <span className="font-semibold text-[#0C1220]">LiveTracking</span>
          <div className="flex items-center gap-5">
            <a
              href="/map"
              onClick={(e) => handleLinkClick(e, '/map')}
              className="transition hover:text-[#0C1220]"
            >
              Mappa live
            </a>
            <a
              href="/map?planner=1"
              onClick={(e) => handleLinkClick(e, '/map?planner=1')}
              className="transition hover:text-[#0C1220]"
            >
              Percorsi
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
