import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowRight,
  Clock,
  LocateFixed,
  MapPin,
  TrainFront,
  TramFront,
  Bus,
  Ship,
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

const CITY_PRESETS = [
  { name: 'Torino', lat: 45.0703, lon: 7.6869, zoom: 13 },
  { name: 'Milano', lat: 45.4642, lon: 9.19, zoom: 13 },
  { name: 'Roma', lat: 41.9028, lon: 12.4964, zoom: 13 },
  { name: 'Napoli', lat: 40.8518, lon: 14.2681, zoom: 13 },
  { name: 'Bologna', lat: 44.4949, lon: 11.3426, zoom: 13 },
  { name: 'Firenze', lat: 43.7696, lon: 11.2558, zoom: 13 },
  { name: 'Venezia', lat: 45.4408, lon: 12.3155, zoom: 13 },
  { name: 'Genova', lat: 44.4056, lon: 8.9463, zoom: 13 },
] as const;

const SAMPLE_ROUTES: Array<{
  label: string;
  from: TripPlannerPoint;
  to: TripPlannerPoint;
}> = [
  {
    label: 'Torino Porta Nuova → Lingotto',
    from: { lat: 45.0622, lon: 7.678, name: 'Porta Nuova' },
    to: { lat: 45.032, lon: 7.663, name: 'Lingotto' },
  },
  {
    label: 'Roma Termini → Colosseo',
    from: { lat: 41.9009, lon: 12.502, name: 'Roma Termini' },
    to: { lat: 41.8902, lon: 12.4922, name: 'Colosseo' },
  },
  {
    label: 'Torino → Milano Centrale',
    from: { lat: 45.0622, lon: 7.678, name: 'Torino Porta Nuova' },
    to: { lat: 45.4859, lon: 9.2043, name: 'Milano Centrale' },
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
  const cls = 'h-3.5 w-3.5 shrink-0 text-[#5A616B]';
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
    if (raw.length < 2) {
      setSuggestions([]);
      return;
    }
    if (parseCoordPair(raw)) {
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
        setGeoError('Permesso posizione negato o non disponibile.');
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
    <div className="h-full w-full overflow-y-auto overflow-x-hidden bg-white text-[#111315]">
      {/* Minimal Header */}
      <header className="sticky top-0 z-20 border-b border-[#ECEEF2] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1040px] items-center justify-between px-5 sm:px-6">
          <a
            href="/"
            onClick={(e) => handleLinkClick(e, '/')}
            className="inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.02em] text-[#111315]"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <line x1="4" y1="15" x2="16" y2="5" stroke="#111315" strokeWidth="1.75" strokeLinecap="round" />
              <circle cx="4" cy="15" r="2.75" fill="#FFFFFF" stroke="#111315" strokeWidth="1.75" />
              <circle cx="16" cy="5" r="2.75" fill="#0B5FFF" />
            </svg>
            <span>LiveTracking</span>
          </a>

          <div className="flex items-center gap-3">
            {apiOnline && (
              <span className="hidden sm:inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#5A616B] tnum">
                <span className="h-1.5 w-1.5 rounded-full bg-[#15803D]" />
                {liveCount ? `${liveCount.toLocaleString('it-IT')} mezzi live` : 'Live'}
              </span>
            )}
            <a
              href="/map"
              onClick={(e) => handleLinkClick(e, '/map')}
              className="rounded-full bg-[#111315] px-4 py-1.5 text-[13px] font-medium text-white transition hover:bg-[#23272D]"
            >
              Apri mappa
            </a>
          </div>
        </div>
      </header>

      {/* Main Hero */}
      <main>
        <section className="mx-auto max-w-[1040px] px-5 pt-12 pb-12 sm:px-6 md:pt-20 md:pb-16">
          <div className="grid items-start gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14">
            {/* Left Copy */}
            <div className="pt-1 md:pt-3">
              <h1 className="max-w-[15ch] text-[34px] font-semibold leading-[1.08] tracking-[-0.035em] text-[#111315] sm:text-[42px] md:text-[46px]">
                Trasporti in tempo reale e percorsi multimodali.
              </h1>
              <p className="mt-4 max-w-[44ch] text-[15.5px] leading-[1.6] text-[#5A616B]">
                Treni, metro, tram e bus su un&apos;unica mappa live. Pianifica spostamenti porta a
                porta per oggi o per qualsiasi data, con orari, coincidenze e link condivisibili.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <a
                  href="/map"
                  onClick={(e) => handleLinkClick(e, '/map')}
                  className="inline-flex items-center gap-2 rounded-full bg-[#111315] px-5 py-2.5 text-[14px] font-medium text-white transition hover:bg-[#23272D]"
                >
                  <span>Apri la mappa</span>
                  <ArrowRight className="h-4 w-4" />
                </a>
                <button
                  type="button"
                  onClick={handleLocateHero}
                  disabled={locating === 'hero'}
                  className="inline-flex items-center gap-2 rounded-full border border-[#E2E5EA] bg-white px-4 py-2.5 text-[14px] font-medium text-[#111315] transition hover:bg-[#F7F8F9] disabled:opacity-60 cursor-pointer"
                >
                  <LocateFixed className="h-4 w-4 text-[#5A616B]" />
                  <span>{locating === 'hero' ? 'Ricerca posizione…' : 'Vicino a me'}</span>
                </button>
              </div>
              {geoError && (
                <p className="mt-3 text-[12.5px] text-[#B91C1C]" role="alert">
                  {geoError}
                </p>
              )}
            </div>

            {/* Right Quick Route Composer */}
            <div
              ref={formRef}
              className="rounded-2xl border border-[#E6E8EC] bg-white p-5 shadow-[0_1px_3px_rgba(17,19,21,0.04)]"
            >
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#111315]">
                  Calcola un percorso
                </h2>
                <button
                  type="button"
                  onClick={handleSwap}
                  aria-label="Inverti partenza e destinazione"
                  title="Inverti partenza e destinazione"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#ECEEF2] text-[#5A616B] transition hover:bg-[#F7F8F9] hover:text-[#111315] cursor-pointer"
                >
                  <ArrowDownUp className="h-3.5 w-3.5" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
                <div className="relative">
                  <div className="overflow-hidden rounded-xl border border-[#E2E5EA] bg-white divide-y divide-[#ECEEF2] transition focus-within:border-[#0B5FFF]">
                    {/* Partenza */}
                    <div className="flex items-center">
                      <span
                        className="ml-3.5 h-2 w-2 shrink-0 rounded-full border-2 border-[#15803D] bg-white"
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
                        placeholder="Partenza o coordinate (es. 45.062, 7.678)"
                        aria-label="Partenza"
                        className="w-full bg-transparent px-3 py-2.5 text-[14px] text-[#111315] placeholder-[#8A919B] outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleLocateFrom}
                        title="Usa la mia posizione"
                        aria-label="Usa la mia posizione come partenza"
                        className={`mr-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#5A616B] transition hover:bg-[#F3F4F6] hover:text-[#111315] cursor-pointer ${
                          locating === 'from' ? 'text-[#0B5FFF]' : ''
                        }`}
                      >
                        <LocateFixed className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Destinazione */}
                    <div className="flex items-center">
                      <span
                        className="ml-3.5 h-2 w-2 shrink-0 rounded-full bg-[#DC2626]"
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
                        placeholder="Destinazione o coordinate"
                        aria-label="Destinazione"
                        className="w-full bg-transparent px-3 py-2.5 text-[14px] text-[#111315] placeholder-[#8A919B] outline-none"
                      />
                    </div>
                  </div>

                  {/* Autocomplete Dropdown */}
                  {activeField && suggestions.length > 0 && (
                    <div
                      role="listbox"
                      className="absolute left-0 right-0 top-full z-30 mt-1.5 max-h-60 overflow-y-auto rounded-xl border border-[#E6E8EC] bg-white shadow-[0_8px_24px_rgba(17,19,21,0.08)] divide-y divide-[#F1F3F5]"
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
                          className={`flex w-full items-center justify-between gap-2.5 px-3 py-2.5 text-left transition cursor-pointer ${
                            idx === activeIdx ? 'bg-[#F5F7FA]' : 'hover:bg-[#F9FAFB]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <CandidateIcon kind={item.kind} />
                            <div className="min-w-0">
                              <div className="truncate text-[13.5px] font-medium text-[#111315]">
                                {item.label}
                              </div>
                              <div className="truncate text-[12px] text-[#5A616B]">{item.sub}</div>
                            </div>
                          </div>
                          <span className="shrink-0 text-[11.5px] text-[#8A919B]">{item.badge}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Timing Selector */}
                <div className="space-y-2 pt-0.5">
                  <div className="inline-flex rounded-lg border border-[#ECEEF2] bg-[#F7F8F9] p-0.5 text-[12.5px]">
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
                        className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                          timingMode === id
                            ? 'bg-white text-[#111315] shadow-[0_1px_2px_rgba(17,19,21,0.06)]'
                            : 'text-[#5A616B] hover:text-[#111315]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {timingMode !== 'now' && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setTargetDate(todayStr)}
                        className={`rounded-lg border px-2.5 py-1.5 text-[12.5px] font-medium transition cursor-pointer ${
                          targetDate === todayStr
                            ? 'border-[#111315] bg-[#111315] text-white'
                            : 'border-[#E2E5EA] bg-white text-[#5A616B] hover:text-[#111315]'
                        }`}
                      >
                        Oggi
                      </button>
                      <button
                        type="button"
                        onClick={() => setTargetDate(tomorrowStr)}
                        className={`rounded-lg border px-2.5 py-1.5 text-[12.5px] font-medium transition cursor-pointer ${
                          targetDate === tomorrowStr
                            ? 'border-[#111315] bg-[#111315] text-white'
                            : 'border-[#E2E5EA] bg-white text-[#5A616B] hover:text-[#111315]'
                        }`}
                      >
                        Domani
                      </button>
                      <input
                        type="date"
                        value={targetDate}
                        onChange={(e) => {
                          if (e.target.value) setTargetDate(e.target.value);
                        }}
                        aria-label="Data"
                        className="tnum rounded-lg border border-[#E2E5EA] bg-white px-2.5 py-1.5 text-[12.5px] text-[#111315] outline-none focus:border-[#0B5FFF]"
                      />
                      <input
                        type="time"
                        value={targetTime}
                        onChange={(e) => setTargetTime(e.target.value)}
                        aria-label="Ora"
                        className="tnum rounded-lg border border-[#E2E5EA] bg-white px-2.5 py-1.5 text-[12.5px] text-[#111315] outline-none focus:border-[#0B5FFF]"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0B5FFF] px-4 py-2.5 text-[14px] font-medium text-white transition hover:bg-[#004CE0] disabled:bg-[#ECEEF2] disabled:text-[#8A919B] disabled:cursor-not-allowed cursor-pointer"
                >
                  <span>Mostra percorso sulla mappa</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>

              {recentTrips.length > 0 && (
                <div className="mt-4 border-t border-[#ECEEF2] pt-3">
                  <div className="mb-1.5 text-[12px] font-medium text-[#5A616B]">Recenti</div>
                  <div className="space-y-1">
                    {recentTrips.map((rt, idx) => {
                      const href = buildMapUrl({ from: rt.from, to: rt.to });
                      return (
                        <a
                          key={`${rt.savedAt}-${idx}`}
                          href={href}
                          onClick={(e) => handleLinkClick(e, href)}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[13px] text-[#111315] transition hover:bg-[#F7F8F9]"
                        >
                          <span className="inline-flex min-w-0 items-center gap-2">
                            <Clock className="h-3.5 w-3.5 shrink-0 text-[#8A919B]" />
                            <span className="truncate">
                              {rt.from.name || 'Origine'} → {rt.to.name || 'Destinazione'}
                            </span>
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#8A919B]" />
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Quick City & Sample Route Band */}
        <section className="border-y border-[#ECEEF2] bg-[#FAFAFB]">
          <div className="mx-auto max-w-[1040px] space-y-5 px-5 py-7 sm:px-6">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
              <span className="text-[12.5px] font-medium text-[#5A616B]">Città sulla mappa</span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {CITY_PRESETS.map((city) => {
                  const href = buildMapUrl({
                    center: { lat: city.lat, lon: city.lon, zoom: city.zoom },
                  });
                  return (
                    <a
                      key={city.name}
                      href={href}
                      onClick={(e) => handleLinkClick(e, href)}
                      className="text-[13.5px] font-medium text-[#111315] underline-offset-4 transition hover:text-[#0B5FFF] hover:underline"
                    >
                      {city.name}
                    </a>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="mr-2 text-[12.5px] font-medium text-[#5A616B]">Esempi rapidi</span>
              {SAMPLE_ROUTES.map((sample) => {
                const href = buildMapUrl({ from: sample.from, to: sample.to });
                return (
                  <a
                    key={sample.label}
                    href={href}
                    onClick={(e) => handleLinkClick(e, href)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E5EA] bg-white px-3 py-1 text-[12.5px] font-medium text-[#111315] transition hover:border-[#C5CBD4] hover:bg-[#F7F8F9]"
                  >
                    <span>{sample.label}</span>
                    <ArrowRight className="h-3 w-3 text-[#5A616B]" />
                  </a>
                );
              })}
            </div>
          </div>
        </section>

        {/* Essential Features */}
        <section className="mx-auto max-w-[1040px] px-5 py-12 sm:px-6 md:py-14">
          <div className="grid gap-8 md:grid-cols-3 md:gap-10">
            <div>
              <div className="tnum text-[12px] font-medium text-[#8A919B]">01</div>
              <h3 className="mt-2 text-[15px] font-semibold tracking-[-0.01em] text-[#111315]">
                Mezzi e fermate live
              </h3>
              <p className="mt-1.5 text-[14px] leading-[1.6] text-[#5A616B]">
                Posizione dei veicoli in tempo reale, tabelloni di fermata, ritardi e binari
                confermati su una mappa essenziale e leggibile.
              </p>
            </div>
            <div>
              <div className="tnum text-[12px] font-medium text-[#8A919B]">02</div>
              <h3 className="mt-2 text-[15px] font-semibold tracking-[-0.01em] text-[#111315]">
                Routing per qualsiasi data
              </h3>
              <p className="mt-1.5 text-[14px] leading-[1.6] text-[#5A616B]">
                Confronta mezzi pubblici, treni, auto, bici e percorsi a piedi con partenza ora,
                partenza programmata o arrivo entro un orario preciso.
              </p>
            </div>
            <div>
              <div className="tnum text-[12px] font-medium text-[#8A919B]">03</div>
              <h3 className="mt-2 text-[15px] font-semibold tracking-[-0.01em] text-[#111315]">
                Link diretti al percorso
              </h3>
              <p className="mt-1.5 text-[14px] leading-[1.6] text-[#5A616B]">
                Apri o condividi una tratta direttamente con{' '}
                <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[12px] text-[#111315]">
                  /map?inizio=lat,lon&amp;fine=lat,lon
                </code>
                .
              </p>
            </div>
          </div>
        </section>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-[#ECEEF2]">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-center justify-between gap-4 px-5 py-6 text-[13px] text-[#5A616B] sm:px-6">
          <span>LiveTracking</span>
          <div className="flex items-center gap-5">
            <a
              href="/map"
              onClick={(e) => handleLinkClick(e, '/map')}
              className="transition hover:text-[#111315]"
            >
              Mappa
            </a>
            <a
              href="/map?planner=1"
              onClick={(e) => handleLinkClick(e, '/map?planner=1')}
              className="transition hover:text-[#111315]"
            >
              Pianifica
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
