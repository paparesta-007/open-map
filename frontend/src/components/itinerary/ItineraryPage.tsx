import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Bike,
  BusFront,
  Car,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Clock3,
  Copy,
  DoorOpen,
  Footprints,
  Lightbulb,
  LocateFixed,
  MapPin,
  Menu,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Ship,
  TrainFront,
  TrainFrontTunnel,
  TramFront,
  X,
} from 'lucide-react';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import { buildMapUrl } from '../../utils/urlRouting';
import { resolveOperatorLogo } from '../../../../shared/utils/operatorLogos';
import {
  isDuplicateStationPlace,
  scoreUnifiedSearchCandidate,
} from '../../../../shared/utils/searchRanking';
import type {
  TripModeFilter,
  TripPlanResponse,
  TripPlannerPoint,
  UnifiedSearchResponse,
  VehicleType,
} from '../../types';
import {
  buildDynamicAdvice,
  formatClockFromMs,
  formatClockOffset,
  formatDistance,
  formatDurationMin,
  MODE_META,
  normalizeTripOptions,
  type ItineraryVisualMode,
} from './itineraryAdapter';
import './itinerary.css';

import type { LiveLegVehicle } from './ItineraryRouteMap';
const ItineraryRouteMap = lazy(() => import('./ItineraryRouteMap'));

interface ItineraryPageProps {
  onNavigate: (to: string, opts?: { replace?: boolean }) => void;
}

interface SearchChoice {
  id: string;
  name: string;
  subtitle?: string;
  lat: number;
  lon: number;
  kind: 'stop' | 'place' | 'airport';
  iconUrl?: string;
  vehicleType?: VehicleType;
}

const MODE_FILTERS: Array<{ id: TripModeFilter; label: string }> = [
  { id: 'all', label: 'Tutti' },
  { id: 'transit', label: 'Mezzi & Treni' },
  { id: 'train', label: 'Solo treni' },
  { id: 'car', label: 'Auto' },
  { id: 'bike', label: 'Bici' },
  { id: 'walk', label: 'A piedi' },
];

const QUICK_ROUTES: Array<{ from: TripPlannerPoint; to: TripPlannerPoint; label: string }> = [
  {
    label: 'Torino Porta Nuova → Milano Centrale',
    from: { name: 'Torino Porta Nuova', lat: 45.0623, lon: 7.6783 },
    to: { name: 'Milano Centrale', lat: 45.4859, lon: 9.2043 },
  },
  {
    label: 'Torino Lingotto → Piazza Castello',
    from: { name: 'Torino Lingotto', lat: 45.0309, lon: 7.6644 },
    to: { name: 'Piazza Castello, Torino', lat: 45.0713, lon: 7.6856 },
  },
  {
    label: 'Milano Centrale → Roma Termini',
    from: { name: 'Milano Centrale', lat: 45.4859, lon: 9.2043 },
    to: { name: 'Roma Termini', lat: 41.9009, lon: 12.502 },
  },
];

function getModeIcon(mode: ItineraryVisualMode) {
  switch (mode) {
    case 'metro':
      return TrainFrontTunnel;
    case 'tram':
      return TramFront;
    case 'bus':
      return BusFront;
    case 'ferry':
      return Ship;
    case 'car':
      return Car;
    case 'bike':
      return Bike;
    case 'walk':
      return Footprints;
    default:
      return TrainFront;
  }
}

function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toLocalTimeStr(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function readInitialFromUrl() {
  const sp = new URLSearchParams(window.location.search);
  const fLat = Number(sp.get('daLat'));
  const fLon = Number(sp.get('daLon'));
  const tLat = Number(sp.get('aLat'));
  const tLon = Number(sp.get('aLon'));
  const from: TripPlannerPoint | null =
    Number.isFinite(fLat) && Number.isFinite(fLon) && fLat !== 0 && fLon !== 0
      ? { lat: fLat, lon: fLon, name: sp.get('daNome') || `${fLat.toFixed(4)}, ${fLon.toFixed(4)}` }
      : null;
  const to: TripPlannerPoint | null =
    Number.isFinite(tLat) && Number.isFinite(tLon) && tLat !== 0 && tLon !== 0
      ? { lat: tLat, lon: tLon, name: sp.get('aNome') || `${tLat.toFixed(4)}, ${tLon.toFixed(4)}` }
      : null;
  const now = new Date();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('data') || '') ? sp.get('data')! : toLocalDateStr(now);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(sp.get('ora') || '') ? sp.get('ora')! : toLocalTimeStr(now);
  const via = Math.max(0, Number(sp.get('via')) || 0);
  return { from, to, date, time, via };
}

function MoviaLogo({ onNavigate }: { onNavigate: (to: string) => void }) {
  return (
    <a
      href="/"
      onClick={(e) => {
        e.preventDefault();
        onNavigate('/');
      }}
      className="inline-flex items-center gap-2 text-[26px] sm:text-[30px] font-extrabold tracking-[-0.065em] text-[#111111] hover:text-[#1959ee] transition-colors shrink-0"
      style={{ fontFamily: "'Manrope Variable', sans-serif" }}
    >
      <svg width="36" height="30" viewBox="0 0 42 36" fill="none" aria-hidden="true">
        <path
          d="M4 29L15 8Q18 3 20 9L23 17M16 29L28 7Q31 2 33 9L39 29"
          stroke="#1959ee"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
      </svg>
      <span>Movia</span>
    </a>
  );
}

export default function ItineraryPage({ onNavigate }: ItineraryPageProps) {
  const initial = useMemo(() => readInitialFromUrl(), []);

  // Empty fields by default unless URL query parameters are provided
  const [fromPoint, setFromPoint] = useState<TripPlannerPoint | null>(initial.from);
  const [toPoint, setToPoint] = useState<TripPlannerPoint | null>(initial.to);
  const [fromText, setFromText] = useState(initial.from?.name || '');
  const [toText, setToText] = useState(initial.to?.name || '');
  const [dateStr, setDateStr] = useState(initial.date);
  const [timeStr, setTimeStr] = useState(initial.time);
  const [modeFilter, setModeFilter] = useState<TripModeFilter>('all');

  const [activeField, setActiveField] = useState<'from' | 'to' | null>(null);
  const [suggestions, setSuggestions] = useState<SearchChoice[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);

  const [plan, setPlan] = useState<TripPlanResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState<'earlier' | 'later' | null>(null);
  const [windowStartMs, setWindowStartMs] = useState<number | null>(null);
  const [windowEndMs, setWindowEndMs] = useState<number | null>(null);
  const [planResetKey, setPlanResetKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState(initial.via);

  const [minute, setMinute] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manualLink, setManualLink] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [focusCoord, setFocusCoord] = useState<{ lat: number; lon: number; zoom?: number; ts: number } | null>(null);
  const [liveVehicles, setLiveVehicles] = useState<Record<string, LiveLegVehicle>>({});
  const [userCoords, setUserCoords] = useState<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    let cancelled = false;
    const trySilentGeo = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!cancelled) {
            setUserCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
          }
        },
        () => {},
        { enableHighAccuracy: false, timeout: 4000, maximumAge: 5 * 60_000 },
      );
    };
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((status) => {
          if (status.state === 'granted') trySilentGeo();
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const areaRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const choicesRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (formRef.current && !formRef.current.contains(e.target as Node)) {
        setActiveField(null);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);

  // Live autocomplete via /api/search
  useEffect(() => {
    if (!activeField) return;
    const raw = (activeField === 'from' ? fromText : toText).trim();
    if (raw.length < 2) {
      setSuggestions([]);
      setSearchBusy(false);
      return;
    }

    setSearchBusy(true);
    const timer = window.setTimeout(() => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      const refPt = activeField === 'from' ? (toPoint ?? userCoords) : (fromPoint ?? userCoords);
      const sp = new URLSearchParams({ q: raw, limit: '10' });
      if (refPt) {
        sp.set('lat', String(refPt.lat));
        sp.set('lon', String(refPt.lon));
      }
      fetch(`${API_HTTP_BASE}/api/search?${sp.toString()}`, {
        signal: ac.signal,
      })
        .then((r) => (r.ok ? (r.json() as Promise<UnifiedSearchResponse>) : Promise.reject()))
        .then((json) => {
          const dedupeSubtitle = (parts: Array<string | undefined>): string | undefined => {
            const seen = new Set<string>();
            const out: string[] = [];
            for (const rawPart of parts) {
              const p = rawPart?.trim();
              if (!p) continue;
              const k = p.toLowerCase();
              if (seen.has(k)) continue;
              seen.add(k);
              out.push(p);
            }
            return out.length > 0 ? out.join(' · ') : undefined;
          };
          const rawStops = (json.stops || []).slice(0, 6);
          const scored: Array<{ choice: SearchChoice; score: number }> = [];
          rawStops.forEach((st, idx) => {
            const logo = resolveOperatorLogo({
              vehicleType: st.vehicleType,
              feedId: st.feedId,
              operator: st.operator || st.stopName,
            });
            const isMetro = st.vehicleType === 'metro';
            const isTrain = st.vehicleType === 'train';
            const iconUrl = isMetro
              ? '/icons/operators/metro_it.png'
              : logo?.iconUrl || (isTrain ? '/icons/operators/trenitalia.png' : undefined);
            const modeLabel = isMetro
              ? 'Metro'
              : isTrain
                ? 'Stazione ferroviaria'
                : st.vehicleType === 'tram'
                  ? 'Tram'
                  : 'Fermata';
            const subtitle =
              dedupeSubtitle([st.city, st.operator, st.desc]) ||
              dedupeSubtitle([st.city, modeLabel]) ||
              modeLabel;
            scored.push({
              choice: {
                id: `stop-${st.feedId}-${st.stopId}`,
                name: st.stopName,
                subtitle,
                lat: st.lat,
                lon: st.lon,
                kind: 'stop',
                iconUrl,
                vehicleType: st.vehicleType,
              },
              score: scoreUnifiedSearchCandidate(raw, {
                kind: 'stop',
                name: st.stopName,
                subtitle,
                vehicleType: st.vehicleType,
                originalIndex: idx,
              }),
            });
          });
          (json.airports || []).slice(0, 2).forEach((ap, idx) => {
            const subtitle = `Aeroporto (${ap.iata || ap.icao})`;
            scored.push({
              choice: {
                id: `air-${ap.iata || ap.icao}`,
                name: ap.name,
                subtitle,
                lat: ap.lat,
                lon: ap.lon,
                kind: 'airport',
              },
              score: scoreUnifiedSearchCandidate(raw, {
                kind: 'airport',
                name: ap.name,
                subtitle,
                originalIndex: idx,
              }),
            });
          });
          (json.places || []).slice(0, 8).forEach((pl, idx) => {
            if (isDuplicateStationPlace(pl, rawStops)) return;
            const isMetro = pl.vehicleType === 'metro';
            const isStation = pl.kind === 'station' || pl.vehicleType === 'train';
            const iconUrl = isMetro
              ? '/icons/operators/metro_it.png'
              : isStation
                ? '/icons/operators/trenitalia.png'
                : undefined;
            scored.push({
              choice: {
                id: `place-${pl.id}`,
                name: pl.name,
                subtitle: pl.subtitle,
                lat: pl.lat,
                lon: pl.lon,
                kind: 'place',
                iconUrl,
                vehicleType: pl.vehicleType,
              },
              score: scoreUnifiedSearchCandidate(raw, {
                kind: 'place',
                name: pl.name,
                subtitle: pl.subtitle,
                placeKind: pl.kind,
                vehicleType: pl.vehicleType,
                originalIndex: idx,
              }),
            });
          });
          scored.sort((a, b) => b.score - a.score);
          setSuggestions(scored.slice(0, 10).map((s) => s.choice));
          setActiveIdx(-1);
        })
        .catch(() => {
          if (!ac.signal.aborted) setSuggestions([]);
        })
        .finally(() => {
          if (!ac.signal.aborted) setSearchBusy(false);
        });
    }, 220);

    return () => window.clearTimeout(timer);
  }, [activeField, fromText, toText, fromPoint, toPoint, userCoords]);

  const runPlan = useCallback(
    async (
      f: TripPlannerPoint,
      t: TripPlannerPoint,
      dStr: string,
      tStr: string,
      mode: TripModeFilter,
      keepChoiceIdx?: number,
    ) => {
      planAbortRef.current?.abort();
      const ac = new AbortController();
      planAbortRef.current = ac;

      setLoading(true);
      setError(null);
      setPlaying(false);
      setMinute(0);

      const [yy, mm, dd] = dStr.split('-').map(Number);
      const [hh, min] = tStr.split(':').map(Number);
      const targetMs = new Date(yy, mm - 1, dd, hh, min, 0, 0).getTime();

      const sp = new URLSearchParams({
        fromLat: String(f.lat),
        fromLon: String(f.lon),
        toLat: String(t.lat),
        toLon: String(t.lon),
        mode,
      });
      if (f.name) sp.set('fromName', f.name);
      if (t.name) sp.set('toName', t.name);
      if (Number.isFinite(targetMs)) sp.set('departureMs', String(targetMs));

      try {
        const res = await fetch(`${API_HTTP_BASE}/api/plan?${sp.toString()}`, {
          signal: ac.signal,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error || `Errore calcolo percorso (${res.status})`);
        }
        const data = (await res.json()) as TripPlanResponse;
        setPlan(data);
        if (Number.isFinite(targetMs)) {
          setWindowStartMs(targetMs);
          setWindowEndMs(targetMs);
        }
        setPlanResetKey((k) => k + 1);
        const nextIdx =
          typeof keepChoiceIdx === 'number' && keepChoiceIdx < data.options.length
            ? keepChoiceIdx
            : 0;
        setChoice(nextIdx);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Impossibile calcolare gli itinerari.');
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    },
    [],
  );

  // Auto-run only if URL explicitly passed origin & destination
  useEffect(() => {
    if (initial.from && initial.to) {
      void runPlan(initial.from, initial.to, initial.date, initial.time, 'all', initial.via);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const options = useMemo(() => normalizeTripOptions(plan?.options || []), [plan?.options]);
  const safeChoice = Math.min(choice, Math.max(0, options.length - 1));
  const selected = options[safeChoice] ?? null;

  const totalMin = selected?.totalMinutes || 1;
  const currentLeg =
    selected?.legs.find((l) => l.end > minute) ??
    selected?.legs[selected.legs.length - 1] ??
    null;
  const waiting = currentLeg ? minute < currentLeg.start : false;
  const done = selected ? minute >= totalMin : false;
  const nextLeg =
    selected && currentLeg ? selected.legs[selected.legs.indexOf(currentLeg) + 1] : undefined;
  const elapsed = Math.floor(minute);

  const advice = useMemo(() => {
    if (!selected || !currentLeg) return '';
    return buildDynamicAdvice({
      option: selected,
      currentLeg,
      nextLeg,
      waiting,
      done,
      elapsedMin: elapsed,
    });
  }, [selected, currentLeg, nextLeg, waiting, done, elapsed]);

  // Animate proportional segment bars with GSAP only on fresh searches (not incremental load-more)
  useLayoutEffect(() => {
    if (!areaRef.current || options.length === 0) return;
    const media = gsap.matchMedia();
    media.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.from(areaRef.current!.querySelectorAll('.segment'), {
        scaleX: 0,
        transformOrigin: 'left',
        stagger: 0.04,
        duration: 0.36,
        ease: 'power2.out',
      });
    });
    return () => media.revert();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planResetKey]);

  // Poll live positions for transit legs:
  // - Uses /api/vehicles/:id when vehicleId is present
  // - Falls back to /api/rfi/train-track?numero=... for train legs (like FR 9635) without vehicleId
  useEffect(() => {
    if (!selected) {
      setLiveVehicles({});
      return;
    }

    const targets = selected.legs
      .map((leg) => {
        const isRail =
          leg.visualMode === 'express' ||
          leg.visualMode === 'intercity' ||
          leg.visualMode === 'regional';
        const numMatch = isRail ? (leg.code || '').match(/\d{2,6}/) : null;
        const key = leg.vehicleId || (numMatch ? `train:${numMatch[0]}` : '');
        return { leg, key, trainNum: numMatch?.[0] };
      })
      .filter((t) => Boolean(t.key));

    if (targets.length === 0) {
      setLiveVehicles({});
      return;
    }

    let cancelled = false;
    const poll = async () => {
      const nextMap: Record<string, LiveLegVehicle> = {};
      await Promise.all(
        targets.map(async ({ leg, key, trainNum }) => {
          try {
            let v: { lat?: number; lon?: number; speed?: number; speedKmh?: number; heading?: number; callsign?: string; id?: string } | null = null;
            if (leg.vehicleId) {
              const res = await fetch(`${API_HTTP_BASE}/api/vehicles/${encodeURIComponent(leg.vehicleId)}`);
              if (res.ok) {
                const body = await res.json();
                v = body?.vehicle ?? null;
              }
            }
            if ((!v || !Number.isFinite(v.lat)) && trainNum) {
              const res = await fetch(`${API_HTTP_BASE}/api/rfi/train-track?numero=${encodeURIComponent(trainNum)}`);
              if (res.ok) {
                const body = await res.json();
                if (body?.found && body?.vehicle) {
                  v = body.vehicle;
                }
              }
            }
            if (!v || !Number.isFinite(v.lat) || !Number.isFinite(v.lon)) return;
            const nowMs = Date.now();
            const isApproaching = nowMs < leg.departureMs - 45_000;
            const speedKmh =
              typeof v.speedKmh === 'number'
                ? Math.round(v.speedKmh)
                : typeof v.speed === 'number'
                  ? Math.round(v.speed * 3.6)
                  : undefined;
            nextMap[key] = {
              id: v.id || key,
              lat: v.lat!,
              lon: v.lon!,
              speedKmh,
              heading: typeof v.heading === 'number' ? v.heading : undefined,
              label: leg.code || v.callsign,
              state: isApproaching ? 'approaching' : 'active',
              vehicleType:
                leg.visualMode === 'metro'
                  ? 'metro'
                  : leg.visualMode === 'tram'
                    ? 'tram'
                    : leg.visualMode === 'bus'
                      ? 'bus'
                      : leg.visualMode === 'ferry'
                        ? 'ship'
                        : 'train',
              operator: leg.operator || leg.operatorLabel,
            };
          } catch {
            // Silent ignore on transient poll error
          }
        }),
      );
      if (!cancelled) setLiveVehicles(nextMap);
    };

    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void poll();
    }, 15_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selected]);

  // Balanced non-linear GSAP playback timeline:
  // short walks/waits stay clearly visible (~1.6–2.4s), long trains stay brisk (~3.6–5.0s)
  useLayoutEffect(() => {
    if (!playing || !selected) return;
    const startVal = minute >= totalMin ? 0 : minute;
    const target = { value: startVal };
    const tl = gsap.timeline({
      onUpdate() {
        setMinute(target.value);
      },
      onComplete: () => setPlaying(false),
    });

    const segments: Array<{ from: number; to: number; dur: number }> = [];
    for (const leg of selected.legs) {
      if (leg.wait > 0) {
        const wStart = leg.start - leg.wait;
        const wEnd = leg.start;
        if (wEnd > startVal) {
          const from = Math.max(startVal, wStart);
          const frac = (wEnd - from) / Math.max(1, wEnd - wStart);
          segments.push({ from, to: wEnd, dur: Math.max(0.6, 1.5 * frac) });
        }
      }
      if (leg.end > startVal) {
        const from = Math.max(startVal, leg.start);
        const frac = (leg.end - from) / Math.max(1, leg.end - leg.start);
        const baseDur =
          leg.visualMode === 'walk'
            ? 1.9
            : leg.visualMode === 'bike'
              ? 2.2
              : leg.visualMode === 'metro' || leg.visualMode === 'tram' || leg.visualMode === 'bus'
                ? 2.9
                : 4.2;
        segments.push({ from, to: leg.end, dur: Math.max(0.7, baseDur * frac) });
      }
    }

    if (segments.length === 0) {
      setPlaying(false);
      return;
    }

    for (const seg of segments) {
      tl.to(target, { value: seg.to, duration: seg.dur, ease: 'none' });
    }

    return () => {
      tl.kill();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, selected]);

  // Keep mobile carousel scrolled to selected option
  useLayoutEffect(() => {
    const list = choicesRef.current;
    if (!list) return;
    const btn = list.children[safeChoice] as HTMLElement | undefined;
    if (btn && window.innerWidth < 800) {
      list.scrollTo({ left: btn.offsetLeft - 16, behavior: 'smooth' });
    }
  }, [safeChoice]);

  const jump = (t: number) => {
    setPlaying(false);
    setMinute(Math.max(0, Math.min(totalMin, t)));
  };

  const showStep = (t: number) => {
    // Update active step & map position in place without disorienting scroll jumps
    jump(t);
  };

  const chooseOption = (idx: number) => {
    setChoice(idx);
    setPlaying(false);
    setMinute(0);
    setCopied(false);
    setManualLink('');
    setLiveVehicles({});
    setFocusCoord(null);
  };

  const pickSuggestion = (field: 'from' | 'to', item: SearchChoice) => {
    const pt: TripPlannerPoint = { name: item.name, lat: item.lat, lon: item.lon };
    if (field === 'from') {
      setFromPoint(pt);
      setFromText(item.name);
    } else {
      setToPoint(pt);
      setToText(item.name);
    }
    setActiveField(null);
    setSuggestions([]);
  };

  const handleGeolocate = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const pt: TripPlannerPoint = {
          name: 'La mia posizione',
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
        };
        setUserCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        setFromPoint(pt);
        setFromText('La mia posizione');
        setActiveField(null);
      },
      () => {},
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleSwap = () => {
    const pf = fromPoint;
    const pt = toPoint;
    const tf = fromText;
    const tt = toText;
    setFromPoint(pt);
    setToPoint(pf);
    setFromText(tt);
    setToText(tf);
  };

  const handleShare = async () => {
    if (!fromPoint || !toPoint) return;
    const sp = new URLSearchParams({
      daLat: fromPoint.lat.toFixed(5),
      daLon: fromPoint.lon.toFixed(5),
      daNome: fromPoint.name || '',
      aLat: toPoint.lat.toFixed(5),
      aLon: toPoint.lon.toFixed(5),
      aNome: toPoint.name || '',
      data: dateStr,
      ora: timeStr,
      via: String(safeChoice),
    });
    const shareUrl = `${window.location.origin}/itinerario?${sp.toString()}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      setManualLink(shareUrl);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromPoint || !toPoint) {
      setError('Seleziona partenza e destinazione dai suggerimenti per calcolare l’itinerario.');
      return;
    }
    const sp = new URLSearchParams({
      daLat: fromPoint.lat.toFixed(5),
      daLon: fromPoint.lon.toFixed(5),
      daNome: fromPoint.name || '',
      aLat: toPoint.lat.toFixed(5),
      aLon: toPoint.lon.toFixed(5),
      aNome: toPoint.name || '',
      data: dateStr,
      ora: timeStr,
    });
    window.history.replaceState({}, '', `/itinerario?${sp.toString()}`);
    void runPlan(fromPoint, toPoint, dateStr, timeStr, modeFilter);
    if (window.innerWidth < 800) {
      window.setTimeout(() => areaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
    }
  };

  const handleQuickRoute = (qr: (typeof QUICK_ROUTES)[number]) => {
    setFromPoint(qr.from);
    setToPoint(qr.to);
    setFromText(qr.from.name || '');
    setToText(qr.to.name || '');
    void runPlan(qr.from, qr.to, dateStr, timeStr, 'all');
  };

  const getBaseDepartureMs = (): number => {
    const [yy, mm, dd] = dateStr.split('-').map(Number);
    const [hh, min] = timeStr.split(':').map(Number);
    return new Date(yy, mm - 1, dd, hh, min, 0, 0).getTime();
  };

  const optionDedupSig = (opt: TripPlanResponse['options'][number]): string => {
    if (opt.modeSummary === 'car' || opt.modeSummary === 'bike' || opt.modeSummary === 'walk') {
      return `direct|${opt.modeSummary}`;
    }
    const depBucket = Math.round((opt.departureMs ?? 0) / 120_000);
    const arrBucket = Math.round((opt.arrivalMs ?? 0) / 120_000);
    const legSig = (opt.legs || [])
      .filter((l) => l.mode === 'transit')
      .map((l) => `${(l.line || l.operator || l.mode).trim().toUpperCase()}`)
      .join('>');
    return `${depBucket}|${arrBucket}|${legSig}`;
  };

  const loadAdjacentWindow = async (direction: 'earlier' | 'later') => {
    if (!fromPoint || !toPoint || loading || loadingMore) return;
    const baseMs = getBaseDepartureMs();
    const targetMs =
      direction === 'earlier'
        ? (windowStartMs ?? baseMs) - 60 * 60_000
        : (windowEndMs ?? baseMs) + 60 * 60_000;

    setLoadingMore(direction);
    setError(null);

    const sp = new URLSearchParams({
      fromLat: String(fromPoint.lat),
      fromLon: String(fromPoint.lon),
      toLat: String(toPoint.lat),
      toLon: String(toPoint.lon),
      mode: modeFilter,
      departureMs: String(targetMs),
    });
    if (fromPoint.name) sp.set('fromName', fromPoint.name);
    if (toPoint.name) sp.set('toName', toPoint.name);

    try {
      const res = await fetch(`${API_HTTP_BASE}/api/plan?${sp.toString()}`);
      if (!res.ok) throw new Error(`Errore caricamento corse (${res.status})`);
      const data = (await res.json()) as TripPlanResponse;

      if (direction === 'earlier') {
        setWindowStartMs(targetMs);
      } else {
        setWindowEndMs(targetMs);
      }

      setPlan((prev) => {
        if (!prev) return data;
        const existingSigs = new Set(prev.options.map(optionDedupSig));
        const existingIds = new Set(prev.options.map((o) => o.id));
        const fresh = data.options
          .filter((o) => {
            const sig = optionDedupSig(o);
            if (existingSigs.has(sig)) return false;
            existingSigs.add(sig);
            return true;
          })
          .map((o, idx) => {
            const id = existingIds.has(o.id) ? `${o.id}-${direction}-${targetMs}-${idx}` : o.id;
            existingIds.add(id);
            return { ...o, id };
          });

        if (fresh.length === 0) return prev;
        if (direction === 'earlier') {
          setChoice((c) => c + fresh.length);
          return { ...prev, options: [...fresh, ...prev.options] };
        }
        return { ...prev, options: [...prev.options, ...fresh] };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile caricare altre corse.');
    } finally {
      setLoadingMore(null);
    }
  };

  const formatAdjacentClock = (direction: 'earlier' | 'later'): string => {
    const baseMs = getBaseDepartureMs();
    const targetMs =
      direction === 'earlier'
        ? (windowStartMs ?? baseMs) - 60 * 60_000
        : (windowEndMs ?? baseMs) + 60 * 60_000;
    if (!Number.isFinite(targetMs)) return '';
    return toLocalTimeStr(new Date(targetMs));
  };

  const availableModes = plan?.availableModes;

  return (
    <div className="movia-itin-root">
      {/* Shared page-based navbar */}
      <header className="sticky top-0 z-30 border-b border-[#e8e8e8] bg-white">
        <div className="mx-auto flex h-[70px] sm:h-[84px] w-[min(91%,1410px)] items-center justify-between gap-4">
          <MoviaLogo onNavigate={onNavigate} />

          <nav
            aria-label="Navigazione principale"
            className="hidden md:flex items-center gap-10 text-[15px] font-medium text-[#222222]"
          >
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="py-2 hover:text-[#1959ee] transition-colors"
            >
              Home
            </a>
            <a
              href="/itinerario"
              aria-current="page"
              onClick={(e) => {
                e.preventDefault();
              }}
              className="py-2 font-semibold text-[#1959ee]"
            >
              Itinerari
            </a>
            <a
              href="/orari"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/orari');
              }}
              className="py-2 hover:text-[#1959ee] transition-colors"
            >
              Orari
            </a>
            <a
              href="/stazione"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/stazione');
              }}
              className="py-2 hover:text-[#1959ee] transition-colors"
            >
              Stazioni
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('/map')}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-[11px] bg-[#121212] px-5 py-2.5 text-[14px] font-semibold text-white hover:bg-[#1959ee] transition-colors cursor-pointer"
            >
              <span>Apri mappa</span>
              <ArrowUpRight size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="inline-flex h-11 w-11 items-center justify-center rounded-[11px] border border-[#cfd4dc] text-[#111111] md:hidden cursor-pointer"
              aria-label={mobileMenuOpen ? 'Chiudi menu' : 'Apri menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav aria-label="Menu mobile" className="border-t border-[#e8e8e8] bg-white px-[4.5%] py-4 md:hidden">
            <ul className="flex flex-col gap-1 text-[16px] font-medium">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/');
                  }}
                  className="block py-2.5 text-[#111111]"
                >
                  Home
                </a>
              </li>
              <li>
                <a
                  href="/itinerario"
                  aria-current="page"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                  }}
                  className="block py-2.5 font-semibold text-[#1959ee]"
                >
                  Itinerari
                </a>
              </li>
              <li>
                <a
                  href="/orari"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/orari');
                  }}
                  className="block py-2.5 text-[#111111]"
                >
                  Orari
                </a>
              </li>
              <li>
                <a
                  href="/stazione"
                  onClick={(e) => {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onNavigate('/stazione');
                  }}
                  className="block py-2.5 text-[#111111]"
                >
                  Stazioni
                </a>
              </li>
            </ul>
          </nav>
        )}
      </header>

      <main className="trip-page wrap">
        <div className="trip-title">
          <h1>
            Il tuo{' '}
            <em>
              itinerario.
              <svg viewBox="0 0 310 16" aria-hidden="true">
                <path
                  d="M4 13 Q110 -2 305 8 Q238 8 195 13"
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="4.5"
                  strokeLinecap="round"
                />
              </svg>
            </em>
          </h1>

          {fromPoint && toPoint && (
            <button type="button" className="share" onClick={handleShare}>
              {copied ? <Check size={17} /> : <Copy size={17} />}
              <span>{copied ? 'Link copiato' : 'Copia link'}</span>
            </button>
          )}
        </div>

        {manualLink && (
          <input
            className="manual-link"
            aria-label="Link da copiare"
            readOnly
            onFocus={(e) => e.target.select()}
            value={manualLink}
          />
        )}

        {/* Search Form (starts empty) */}
        <form className="trip-form" onSubmit={handleSubmit} ref={formRef}>
          {/* FROM */}
          <div className="trip-field from-field">
            <CircleDot size={20} className="trip-field-icon" aria-hidden="true" />
            <label htmlFor="itin-from" className="trip-field-label">
              Partenza
            </label>
            <input
              id="itin-from"
              type="text"
              autoComplete="off"
              placeholder="Cerca fermata, via, negozio o luogo"
              value={fromText}
              onFocus={() => setActiveField('from')}
              onChange={(e) => {
                setFromText(e.target.value);
                setFromPoint(null);
                setActiveField('from');
              }}
              onKeyDown={(e) => {
                if (activeField !== 'from' || suggestions.length === 0) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIdx((i) => Math.min(suggestions.length - 1, i + 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIdx((i) => Math.max(0, i - 1));
                } else if (e.key === 'Enter' && activeIdx >= 0) {
                  e.preventDefault();
                  pickSuggestion('from', suggestions[activeIdx]);
                } else if (e.key === 'Escape') {
                  setActiveField(null);
                }
              }}
            />
            <button
              type="button"
              className="trip-geo-btn"
              title="Usa posizione attuale"
              aria-label="Usa posizione attuale"
              onClick={handleGeolocate}
            >
              <LocateFixed size={16} />
            </button>

            {activeField === 'from' && (searchBusy || suggestions.length > 0) && (
              <div className="trip-dropdown" role="listbox">
                {searchBusy && suggestions.length === 0 && (
                  <div className="px-3 py-2.5 text-[13px] text-[#56585e]">Ricerca in corso…</div>
                )}
                {suggestions.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => pickSuggestion('from', s)}
                  >
                    {s.iconUrl ? (
                      <img src={s.iconUrl} alt="" className="h-6 w-6 shrink-0 rounded-md object-contain bg-white border border-black/5 p-0.5" />
                    ) : (
                      <MapPin size={15} className="shrink-0 text-[#1959ee]" />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold">{s.name}</span>
                      {s.subtitle && (
                        <span className="block truncate text-[12px] text-[#56585e]">{s.subtitle}</span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* TO */}
          <div className="trip-field to-field">
            <MapPin size={20} className="trip-field-icon" aria-hidden="true" />
            <label htmlFor="itin-to" className="trip-field-label">
              Destinazione
            </label>
            <input
              id="itin-to"
              type="text"
              autoComplete="off"
              placeholder="Dove vuoi andare?"
              value={toText}
              onFocus={() => setActiveField('to')}
              onChange={(e) => {
                setToText(e.target.value);
                setToPoint(null);
                setActiveField('to');
              }}
              onKeyDown={(e) => {
                if (activeField !== 'to' || suggestions.length === 0) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIdx((i) => Math.min(suggestions.length - 1, i + 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIdx((i) => Math.max(0, i - 1));
                } else if (e.key === 'Enter' && activeIdx >= 0) {
                  e.preventDefault();
                  pickSuggestion('to', suggestions[activeIdx]);
                } else if (e.key === 'Escape') {
                  setActiveField(null);
                }
              }}
            />

            {activeField === 'to' && (searchBusy || suggestions.length > 0) && (
              <div className="trip-dropdown" role="listbox">
                {searchBusy && suggestions.length === 0 && (
                  <div className="px-3 py-2.5 text-[13px] text-[#56585e]">Ricerca in corso…</div>
                )}
                {suggestions.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => pickSuggestion('to', s)}
                  >
                    {s.iconUrl ? (
                      <img src={s.iconUrl} alt="" className="h-6 w-6 shrink-0 rounded-md object-contain bg-white border border-black/5 p-0.5" />
                    ) : (
                      <MapPin size={15} className="shrink-0 text-[#ec573c]" />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold">{s.name}</span>
                      {s.subtitle && (
                        <span className="block truncate text-[12px] text-[#56585e]">{s.subtitle}</span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Swap button */}
          <button
            className="reverse"
            type="button"
            aria-label="Inverti partenza e destinazione"
            onClick={handleSwap}
          >
            <ArrowLeftRight size={16} />
          </button>

          {/* Date */}
          <div className="trip-field">
            <Clock3 size={18} className="trip-field-icon" aria-hidden="true" />
            <label htmlFor="itin-date" className="trip-field-label">
              Data
            </label>
            <input
              id="itin-date"
              type="date"
              value={dateStr}
              onChange={(e) => setDateStr(e.target.value)}
            />
          </div>

          {/* Time */}
          <div className="trip-field">
            <label htmlFor="itin-time" className="trip-field-label">
              Parti alle
            </label>
            <input
              id="itin-time"
              type="time"
              required
              value={timeStr}
              onChange={(e) => setTimeStr(e.target.value)}
            />
          </div>

          <button className="primary" type="submit" disabled={loading || !fromPoint || !toPoint}>
            {loading ? <RefreshCw size={17} className="animate-spin" /> : null}
            <span>{loading ? 'Cerco…' : 'Cerca'}</span>
            {!loading && <ArrowRight size={18} />}
          </button>
        </form>

        {/* Mode filter strip */}
        {plan && (
          <div className="mode-strip" role="group" aria-label="Filtra modalità di trasporto">
            {MODE_FILTERS.map((mf) => {
              const info = availableModes?.find((m) => m.id === mf.id);
              const count = info?.count;
              return (
                <button
                  key={mf.id}
                  type="button"
                  className="mode-chip"
                  aria-pressed={modeFilter === mf.id}
                  onClick={() => {
                    setModeFilter(mf.id);
                    if (fromPoint && toPoint) {
                      void runPlan(fromPoint, toPoint, dateStr, timeStr, mf.id);
                    }
                  }}
                >
                  {mf.label}
                  {typeof count === 'number' && <span>{count}</span>}
                </button>
              );
            })}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-[14px] border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-[14px] font-semibold text-[#b91c1c]"
          >
            {error}
          </div>
        )}

        {/* Empty State */}
        {!plan && !loading && (
          <section className="itin-empty">
            <h2>Dove vuoi andare?</h2>
            <p>
              Inserisci partenza e destinazione per confrontare treni alta velocità, regionali,
              metro, bus, auto, bici e percorsi a piedi con consigli dinamici e mappa degli
              ingressi stazione.
            </p>
            <div className="quick-routes">
              {QUICK_ROUTES.map((qr) => (
                <button
                  key={qr.label}
                  type="button"
                  className="quick-route-btn"
                  onClick={() => handleQuickRoute(qr)}
                >
                  <span>{qr.label}</span>
                  <ArrowRight size={14} />
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Loading shimmer skeleton matching the two-column layout */}
        {loading && (
          <div className="trip-layout animate-pulse" aria-busy="true" aria-label="Caricamento itinerari">
            <aside className="alternatives">
              <div className="h-7 w-32 rounded-lg bg-[#e8ecf3]" />
              <div className="mt-2 h-4 w-48 rounded-md bg-[#eef2f7]" />
              <div className="trip-options">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="rounded-[13px] border border-[#e5e9f0] p-3.5 space-y-2.5">
                    <div className="flex justify-between">
                      <div className="h-4 w-24 rounded bg-[#e8ecf3]" />
                      <div className="h-4 w-12 rounded bg-[#e8ecf3]" />
                    </div>
                    <div className="flex justify-between items-center">
                      <div className="h-6 w-36 rounded bg-[#e8ecf3]" />
                      <div className="h-4 w-16 rounded bg-[#eef2f7]" />
                    </div>
                    <div className="flex gap-1.5">
                      <div className="h-7 w-16 rounded-md bg-[#e8ecf3]" />
                      <div className="h-7 flex-1 rounded-md bg-[#e8ecf3]" />
                    </div>
                  </div>
                ))}
              </div>
            </aside>
            <section className="trip-detail space-y-4">
              <div className="flex justify-between items-center gap-3">
                <div className="space-y-2">
                  <div className="h-8 w-64 rounded-lg bg-[#e8ecf3]" />
                  <div className="h-4 w-44 rounded-md bg-[#eef2f7]" />
                </div>
                <div className="h-10 w-36 rounded-[11px] bg-[#e8ecf3]" />
              </div>
              <div className="h-[320px] w-full rounded-[16px] bg-[#eef2f7]" />
              <div className="h-12 w-full rounded-xl bg-[#eef2f7]" />
              <div className="h-14 w-full rounded-xl bg-[#f2f6ff]" />
              <div className="space-y-4 pt-2">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="flex gap-4">
                    <div className="h-5 w-14 rounded bg-[#e8ecf3]" />
                    <div className="h-9 w-9 rounded-[10px] bg-[#e8ecf3]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-5 w-52 rounded bg-[#e8ecf3]" />
                      <div className="h-4 w-full max-w-md rounded bg-[#eef2f7]" />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* Main Figma-style split layout */}
        {!loading && plan && options.length === 0 && (
          <section className="itin-empty">
            <h2>Nessuna opzione trovata per questo filtro</h2>
            <p>Prova a selezionare “Tutti” oppure sposta l’orario di partenza.</p>
            <div className="time-shift-inline">
              <button
                type="button"
                className="time-shift-btn"
                onClick={() => void loadAdjacentWindow('earlier')}
                disabled={Boolean(loadingMore)}
              >
                {loadingMore === 'earlier' ? <RefreshCw size={14} className="animate-spin" /> : <ChevronUp size={15} />}
                <span>Mostra prima ({formatAdjacentClock('earlier')})</span>
              </button>
              <button
                type="button"
                className="time-shift-btn"
                onClick={() => void loadAdjacentWindow('later')}
                disabled={Boolean(loadingMore)}
              >
                {loadingMore === 'later' ? <RefreshCw size={14} className="animate-spin" /> : <ChevronDown size={15} />}
                <span>Mostra dopo ({formatAdjacentClock('later')})</span>
              </button>
            </div>
          </section>
        )}

        {!loading && options.length > 0 && selected && (
          <div className="trip-layout" ref={areaRef}>
            {/* Left column: Alternatives */}
            <aside className="alternatives">
              <h2>
                {options.length} {options.length === 1 ? 'percorso' : 'percorsi'}
              </h2>
              <small>Orari, ritardi live e costi indicativi</small>

              <button
                type="button"
                className="time-shift-btn is-top"
                onClick={() => void loadAdjacentWindow('earlier')}
                disabled={loading || Boolean(loadingMore)}
              >
                {loadingMore === 'earlier' ? <RefreshCw size={14} className="animate-spin" /> : <ChevronUp size={15} />}
                <span>
                  {loadingMore === 'earlier'
                    ? 'Carico corse precedenti…'
                    : `Mostra prima (${formatAdjacentClock('earlier')})`}
                </span>
              </button>

              <div className="trip-options" ref={choicesRef}>
                {options.map((opt, i) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={safeChoice === i}
                    onClick={() => chooseOption(i)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong>{opt.label}</strong>
                      {opt.priceEur !== undefined && (
                        <b>
                          {opt.priceEur === 0 ? 'Gratis' : `~${opt.priceEur.toFixed(opt.priceEur >= 10 ? 0 : 1)} €`}
                        </b>
                      )}
                    </div>
                    <div className="time-row">
                      {formatClockFromMs(opt.departureMs)} <ArrowRight size={15} />{' '}
                      {formatClockFromMs(opt.arrivalMs)}{' '}
                      <span>{formatDurationMin(opt.totalMinutes)}</span>
                    </div>
                    <div className="segments">
                      {opt.legs.map((leg, j) => {
                        const Icon = getModeIcon(leg.visualMode);
                        const isWalk = leg.visualMode === 'walk';
                        const brandCol = leg.brandColor || MODE_META[leg.visualMode].color;
                        const textCol = leg.brandTextColor || '#ffffff';
                        const title = isWalk
                          ? `A piedi · ${leg.minutes} min`
                          : `${leg.operatorLabel || leg.operator} · ${leg.code} · ${leg.minutes} min`;
                        if (isWalk) {
                          return (
                            <div
                              className="segment is-walk"
                              key={j}
                              style={{ flexGrow: 0, flexShrink: 0 }}
                              title={title}
                            >
                              <Icon size={13} />
                            </div>
                          );
                        }
                        return (
                          <div
                            className="segment-item"
                            key={j}
                            style={{
                              flexGrow: Math.max(1, leg.minutes),
                              flexShrink: 1,
                            }}
                            title={title}
                          >
                            {leg.operatorLogoUrl && (
                              <img
                                src={leg.operatorLogoUrl}
                                alt={leg.operatorLabel || leg.operator || ''}
                                className="segment-op-logo"
                                loading="lazy"
                              />
                            )}
                            <div
                              className="segment is-transit"
                              style={{
                                background: brandCol,
                                color: textCol,
                              }}
                            >
                              {!leg.operatorLogoUrl && <Icon size={14} />}
                              <span>{leg.code || MODE_META[leg.visualMode].name}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <small>
                        {opt.transfers === 0
                          ? 'Diretto'
                          : opt.transfers === 1
                            ? '1 cambio'
                            : `${opt.transfers} cambi`}
                      </small>
                      {opt.liveSummaryText ? (
                        <span className={`opt-live-chip is-${opt.liveSummaryKind}`}>
                          {opt.liveSummaryText}
                        </span>
                      ) : opt.comparisonHint ? (
                        <small>{opt.comparisonHint}</small>
                      ) : null}
                    </div>
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="time-shift-btn is-bottom"
                onClick={() => void loadAdjacentWindow('later')}
                disabled={loading || Boolean(loadingMore)}
              >
                {loadingMore === 'later' ? <RefreshCw size={14} className="animate-spin" /> : <ChevronDown size={15} />}
                <span>
                  {loadingMore === 'later'
                    ? 'Carico corse successive…'
                    : `Mostra dopo (${formatAdjacentClock('later')})`}
                </span>
              </button>
            </aside>

            {/* Right column: Detail, Map, Scrub, Tips & Timeline */}
            <section className="trip-detail" key={selected.id} ref={detailRef}>
              <div className="trip-heading flex-wrap">
                <div className="min-w-0">
                  <h2>
                    {plan?.from.name || fromText} <em className="not-italic text-[#1959ee]">→</em> {plan?.to.name || toText}
                  </h2>
                  <small>
                    {formatDurationMin(selected.totalMinutes)} · Arrivo alle{' '}
                    {formatClockFromMs(selected.arrivalMs)}
                    {selected.priceEur !== undefined
                      ? ` · ${selected.priceEur === 0 ? 'Gratis' : `~${selected.priceEur.toFixed(1)} €`}`
                      : ''}
                    {selected.co2Grams !== undefined && selected.co2Grams > 0
                      ? ` · ${(selected.co2Grams / 1000).toFixed(1)} kg CO₂`
                      : ''}
                  </small>
                </div>

                {fromPoint && toPoint && (
                  <button
                    type="button"
                    onClick={() => onNavigate(buildMapUrl({ from: fromPoint, to: toPoint }))}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[11px] border border-[#d6dae2] bg-white px-3.5 text-[13px] font-semibold text-[#111111] hover:border-[#1959ee] hover:text-[#1959ee] transition-colors cursor-pointer"
                  >
                    <span>Apri su mappa live</span>
                    <ArrowUpRight size={15} />
                  </button>
                )}
              </div>

              <Suspense fallback={<div className="route-map" />}>
                <ItineraryRouteMap
                  key={`${selected.id}-${safeChoice}`}
                  option={selected}
                  minute={minute}
                  playing={playing}
                  onJump={jump}
                  focusCoord={focusCoord}
                  liveVehicles={liveVehicles}
                />
              </Suspense>

              {/* Playback Scrub Bar */}
              <div className="scrub">
                <button
                  type="button"
                  aria-label={playing ? 'Pausa' : done ? 'Rivedi viaggio' : 'Riproduci viaggio'}
                  onClick={() => {
                    if (done) setMinute(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? <Pause /> : done ? <RotateCcw /> : <Play />}
                </button>
                <div className="scale">
                  <div className="travel-rule">
                    {selected.legs.map((leg, i) => (
                      <i
                        key={i}
                        style={{
                          left: `${(100 * leg.start) / totalMin}%`,
                          width: `${(100 * (leg.end - leg.start)) / totalMin}%`,
                          background: MODE_META[leg.visualMode].color,
                        }}
                      />
                    ))}
                  </div>
                  <input
                    type="range"
                    aria-label="Esplora il viaggio"
                    aria-valuetext={formatClockOffset(selected.departureMs, elapsed)}
                    min={0}
                    max={totalMin}
                    value={elapsed}
                    onChange={(e) => jump(Number(e.target.value))}
                  />
                  <div className="flex justify-between">
                    <small>{formatClockFromMs(selected.departureMs)}</small>
                    <small>{formatClockFromMs(selected.arrivalMs)}</small>
                  </div>
                </div>
              </div>

              <div className="travel-status">
                {done && currentLeg
                  ? `Sei arrivato a ${currentLeg.toName}.`
                  : waiting && currentLeg
                    ? `A ${currentLeg.fromName}: ${Math.max(0, Math.round(currentLeg.start - elapsed))} min per il cambio.`
                    : currentLeg
                      ? `Verso ${currentLeg.toName} · ${formatDurationMin(Math.max(0, currentLeg.end - elapsed))} all’arrivo`
                      : ''}
              </div>

              {/* Dynamic contextual advice */}
              {advice && (
                <aside className="trip-tip">
                  <Lightbulb size={20} />
                  <span>{advice}</span>
                </aside>
              )}

              {/* Step-by-step timeline */}
              <ol className="trip-steps">
                {selected.legs.map((leg, i) => {
                  const Icon = getModeIcon(leg.visualMode);
                  const isWalk = leg.visualMode === 'walk';
                  const isRail =
                    leg.visualMode === 'express' ||
                    leg.visualMode === 'intercity' ||
                    leg.visualMode === 'regional';
                  const numMatch = isRail ? (leg.code || '').match(/\d{2,6}/) : null;
                  const liveKey = leg.vehicleId || (numMatch ? `train:${numMatch[0]}` : '');
                  const liveVehicle = liveKey ? liveVehicles[liveKey] : undefined;
                  const isDelayed = leg.delaySec >= 120 || leg.liveStatus === 'cancelled';
                  const isLiveOk = (leg.isLive || Boolean(liveVehicle)) && !isDelayed;
                  const livePillText = isDelayed
                    ? leg.status
                    : liveVehicle
                      ? liveVehicle.state === 'approaching'
                        ? liveVehicle.speedKmh
                          ? `In arrivo · ${liveVehicle.speedKmh} km/h`
                          : 'In avvicinamento'
                        : liveVehicle.speedKmh
                          ? `Live · ${liveVehicle.speedKmh} km/h`
                          : 'Live · In orario'
                      : leg.isLive
                        ? leg.status
                        : 'Orario programmato';
                  const isTight = leg.wait > 0 && leg.wait <= 5;
                  const isStationLeg =
                    leg.entranceKind === 'station' || leg.entranceKind === 'metro';
                  const isStreetLeg = leg.entranceKind === 'stop';
                  const accessPoint = selected.entrancePoints.find(
                    (ep) =>
                      (ep.kind === 'entry' || ep.kind === 'stop') &&
                      Math.abs(ep.lat - leg.fromLat) < 0.0005 &&
                      Math.abs(ep.lon - leg.fromLon) < 0.0005,
                  );

                  return (
                    <li
                      key={`${selected.id}-leg-${i}`}
                      aria-current={!done && currentLeg === leg ? 'step' : undefined}
                    >
                      {leg.wait > 0 && (
                        <button
                          type="button"
                          className={`wait ${isTight ? 'tight' : ''}`}
                          onClick={() => showStep(leg.start - leg.wait)}
                        >
                          <Footprints size={15} />
                          {formatClockOffset(selected.departureMs, leg.start - leg.wait)} ·{' '}
                          {leg.wait} min {isTight ? '(cambio stretto)' : 'per il cambio'}
                        </button>
                      )}

                      <button
                        type="button"
                        className="leg-button"
                        onClick={() => showStep(leg.start)}
                      >
                        <time className="flex flex-col leading-tight">
                          <span>{formatClockFromMs(leg.departureMs)}</span>
                          {leg.scheduledDepartureMs &&
                            Math.abs(leg.departureMs - leg.scheduledDepartureMs) >= 60_000 && (
                              <span className="text-[11px] font-medium line-through text-[#8a909e]">
                                {formatClockFromMs(leg.scheduledDepartureMs)}
                              </span>
                            )}
                        </time>
                        {!isWalk && leg.operatorLogoUrl ? (
                          <span className="leg-op-wrap">
                            <img
                              src={leg.operatorLogoUrl}
                              alt={leg.operatorLabel || leg.operator}
                              className="leg-op-img"
                            />
                          </span>
                        ) : (
                          <span
                            style={{
                              background: leg.brandColor || MODE_META[leg.visualMode].color,
                              color: leg.brandTextColor || '#ffffff',
                            }}
                          >
                            <Icon size={18} />
                          </span>
                        )}
                        <b>{leg.fromName}</b>
                        <ChevronRight size={17} />
                      </button>

                      <div className="leg-copy">
                        <div className="leg-rich-head">
                          <span
                            className="leg-code-pill"
                            style={{
                              background: leg.brandColor || MODE_META[leg.visualMode].color,
                              color: leg.brandTextColor || '#ffffff',
                            }}
                          >
                            {leg.code}
                          </span>
                          {leg.operator && !isWalk && (
                            <b className="text-[13.5px] text-[#111111] font-semibold">
                              {leg.operator}
                            </b>
                          )}
                          <span className="leg-dir-pill">
                            <ArrowRight size={12} aria-hidden="true" />
                            <span>Dir. {leg.terminus}</span>
                          </span>
                          <span
                            className={`leg-live-pill ${
                              isDelayed ? 'delayed' : isLiveOk ? 'live' : 'scheduled'
                            }`}
                          >
                            {(isDelayed || isLiveOk) && <i />}
                            {livePillText}
                          </span>
                        </div>

                        <div className="leg-rich-meta">
                          <span>
                            {leg.platform ? `${leg.platform} · ` : ''}
                            {formatDurationMin(leg.minutes)}
                            {leg.distanceMeters > 0 ? ` · ${formatDistance(leg.distanceMeters)}` : ''}
                          </span>
                          {!isWalk && accessPoint && (isStationLeg || isStreetLeg) && (
                            <button
                              type="button"
                              className={`entrance-jump-btn ${isStreetLeg ? 'is-stop' : ''}`}
                              onClick={() => {
                                setFocusCoord({
                                  lat: accessPoint.lat,
                                  lon: accessPoint.lon,
                                  ts: Date.now(),
                                });
                                detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                              }}
                            >
                              {isStationLeg ? <DoorOpen size={13} /> : <MapPin size={13} />}
                              <span>{isStationLeg ? 'Vedi ingresso' : 'Vedi fermata'}</span>
                            </button>
                          )}
                          {(() => {
                            const isRail =
                              leg.visualMode === 'express' ||
                              leg.visualMode === 'intercity' ||
                              leg.visualMode === 'regional';
                            const numMatch = isRail ? (leg.code || '').match(/\d{2,6}/) : null;
                            const liveKey = leg.vehicleId || (numMatch ? `train:${numMatch[0]}` : '');
                            const lv = liveKey ? liveVehicles[liveKey] : undefined;
                            if (!lv || isWalk) return null;
                            return (
                              <>
                                <span
                                  className={`leg-live-state ${lv.state === 'approaching' ? 'is-approaching' : ''}`}
                                >
                                  {lv.state === 'approaching'
                                    ? 'In avvicinamento'
                                    : `In viaggio${lv.speedKmh ? ` · ${lv.speedKmh} km/h` : ''}`}
                                </span>
                                <button
                                  type="button"
                                  className="leg-action-link"
                                  onClick={() => {
                                    setFocusCoord({
                                      lat: lv.lat,
                                      lon: lv.lon,
                                      zoom: isRail ? 12.2 : 14.5,
                                      ts: Date.now(),
                                    });
                                    detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                  }}
                                >
                                  <span>Segui live sulla mappa</span>
                                </button>
                              </>
                            );
                          })()}
                          {!isWalk && leg.monitorUrl && (
                            <a
                              href={leg.monitorUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="leg-action-link external"
                            >
                              <span>Monitora ({leg.monitorLabel})</span>
                              <ArrowUpRight size={12} />
                            </a>
                          )}
                        </div>

                        <p>{leg.tip}</p>

                        {leg.via.length > 0 && (() => {
                          const stopsList = leg.fullStops.length > 0 ? leg.fullStops : leg.via.map((v, idx) => ({
                            ...v,
                            role: (idx === 0 ? 'board' : idx === leg.via.length - 1 ? 'alight' : 'ride') as
                              | 'before'
                              | 'board'
                              | 'ride'
                              | 'alight'
                              | 'after',
                          }));
                          return (
                            <details className="leg-via-details">
                              <summary>
                                {leg.via.length}{' '}
                                {leg.via.length === 1 ? 'fermata intermedia' : 'fermate intermedie'}
                                <ChevronDown size={14} />
                              </summary>
                              <ul>
                                {stopsList.map((v, vIdx) => (
                                  <li
                                    key={`${v.name}-${vIdx}`}
                                    className={`stop-row is-${v.role}`}
                                  >
                                    {v.timeMs ? (
                                      <span className="stop-time">
                                        {formatClockFromMs(v.timeMs)}
                                      </span>
                                    ) : null}
                                    <span className="stop-name">{v.name}</span>
                                    {v.role === 'board' && (
                                      <span className="stop-role-badge is-board">Sali</span>
                                    )}
                                    {v.role === 'alight' && (
                                      <span className="stop-role-badge is-alight">Scendi</span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          );
                        })()}

                        {leg.via.length === 0 && leg.steps.length > 0 && (
                          <details className="leg-via-details">
                            <summary>
                              Indicazioni ({leg.steps.length})
                              <ChevronDown size={14} />
                            </summary>
                            <ul>
                              {leg.steps.map((st, sIdx) => (
                                <li key={sIdx}>
                                  {st.instruction}{' '}
                                  {st.distanceMeters > 0 && (
                                    <span className="text-[#56585e]">({formatDistance(st.distanceMeters)})</span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </div>
                    </li>
                  );
                })}

                <li aria-current={done ? 'step' : undefined}>
                  <button type="button" className="leg-button" onClick={() => showStep(totalMin)}>
                    <time>{formatClockFromMs(selected.arrivalMs)}</time>
                    <span>
                      <MapPin size={18} />
                    </span>
                    <b>{plan?.to.name || toText}</b>
                  </button>
                </li>
              </ol>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
