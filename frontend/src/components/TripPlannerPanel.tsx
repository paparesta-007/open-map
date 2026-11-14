import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Bell,
  Bike,
  Briefcase,
  CalendarClock,
  Car,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Footprints,
  Home,
  Leaf,
  LocateFixed,
  MapPin,
  Navigation,
  Plane,
  RefreshCw,
  Share2,
  SquareParking,
  TrainFront,
  TramFront,
  X,
  Zap,
} from 'lucide-react';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  DepartureReminder,
  ParkingRecord,
  RecentTripRecord,
  TransferSyncStatus,
  TripLeg,
  TripOption,
  TripPlanResponse,
  TripPlannerPoint,
  UnifiedSearchResponse,
} from '../types';
import { OperatorBadge, resolveOperatorLogo } from '../utils/operatorLogos';
import { formatClockTime, formatDelayBadge, formatEtaLabel } from '../utils/routeFormatting';

type ModeFilter = 'all' | 'transit' | 'train' | 'car' | 'bike' | 'walk' | 'flight';
type SortBy = 'fastest' | 'cheapest' | 'fewest_transfers' | 'greenest';
type TimingMode = 'now' | 'depart_at' | 'arrive_by';

interface TripPlannerPanelProps {
  from: TripPlannerPoint | null;
  to: TripPlannerPoint | null;
  onChangeFrom: (pt: TripPlannerPoint | null) => void;
  onChangeTo: (pt: TripPlannerPoint | null) => void;
  mapPickTarget: 'from' | 'to' | null;
  onRequestMapPick: (target: 'from' | 'to' | null) => void;
  planData: TripPlanResponse | null;
  loading: boolean;
  selectedOptionId: string | null;
  onSelectOption: (option: TripOption | null) => void;
  onRunPlan: (
    from: TripPlannerPoint,
    to: TripPlannerPoint,
    timing: { mode: TimingMode; targetMs: number; silent?: boolean },
  ) => void;
  homePlace: TripPlannerPoint | null;
  workPlace: TripPlannerPoint | null;
  onSetHomePlace: (pt: TripPlannerPoint) => void;
  onSetWorkPlace: (pt: TripPlannerPoint) => void;
  recentTrips: RecentTripRecord[];
  onAddReminder: (rem: DepartureReminder) => void;
  onSelectVehicle: (vehicleId: string) => void;
  onSelectParking: (parking: ParkingRecord) => void;
  onOpenLineTimetable?: (feedId: string, line: string) => void;
  onShareTrip?: () => void;
  viewportCenter?: { lat: number; lon: number };
  onClose: () => void;
}

interface AutocompleteCandidate {
  id: string;
  label: string;
  sub: string;
  point: TripPlannerPoint;
  badge: string;
}

function formatDurationCompact(sec: number): string {
  const totalMin = Math.max(1, Math.round(sec / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function renderModeBadgeIcon(mode: TripOption['modeSummary']) {
  switch (mode) {
    case 'train':
      return <TrainFront className="h-3.5 w-3.5 text-red-600" />;
    case 'transit':
    case 'multimodal':
      return <TramFront className="h-3.5 w-3.5 text-emerald-700" />;
    case 'car':
    case 'car_park':
      return <Car className="h-3.5 w-3.5 text-blue-600" />;
    case 'bike':
      return <Bike className="h-3.5 w-3.5 text-emerald-600" />;
    case 'micromobility':
      return <Zap className="h-3.5 w-3.5 text-lime-700" />;
    case 'walk':
      return <Footprints className="h-3.5 w-3.5 text-slate-600" />;
    case 'flight':
      return <Plane className="h-3.5 w-3.5 text-rose-600" />;
  }
}

const TAG_META: Record<string, { label: string; cls: string }> = {
  fastest: { label: 'Più veloce', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  cheapest: { label: 'Più economico', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  greenest: { label: 'Eco', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  direct: { label: 'Diretto', cls: 'bg-neutral-100 text-neutral-700 border-neutral-200' },
  live: { label: 'Live', cls: 'bg-green-50 text-green-700 border-green-200' },
};

const COINCIDENCE_BANNER_CLS: Record<TransferSyncStatus, string> = {
  safe: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  tight: 'border-amber-200 bg-amber-50 text-amber-900',
  at_risk: 'border-red-200 bg-red-50 text-red-900',
  missed: 'border-orange-300 bg-orange-50 text-orange-950',
  rescued: 'border-sky-200 bg-sky-50 text-sky-900',
};

export function TripPlannerPanel({
  from,
  to,
  onChangeFrom,
  onChangeTo,
  mapPickTarget,
  onRequestMapPick,
  planData,
  loading,
  selectedOptionId,
  onSelectOption,
  onRunPlan,
  homePlace,
  workPlace,
  onSetHomePlace,
  onSetWorkPlace,
  recentTrips,
  onAddReminder,
  onSelectVehicle,
  onSelectParking,
  onOpenLineTimetable,
  onShareTrip,
  viewportCenter,
  onClose,
}: TripPlannerPanelProps) {
  const [fromQuery, setFromQuery] = useState(from?.name ?? '');
  const [toQuery, setToQuery] = useState(to?.name ?? '');
  const [activeField, setActiveField] = useState<'from' | 'to' | null>(null);
  const [suggestions, setSuggestions] = useState<AutocompleteCandidate[]>([]);
  const [timingMode, setTimingMode] = useState<TimingMode>('now');
  const [customTime, setCustomTime] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [sortBy, setSortBy] = useState<SortBy>('fastest');
  const [expandedStopLeg, setExpandedStopLeg] = useState<string | null>(null);
  const [locatingField, setLocatingField] = useState<'from' | 'to' | null>(null);

  useEffect(() => {
    setFromQuery(from?.name ?? '');
  }, [from?.name, from?.lat, from?.lon]);

  useEffect(() => {
    setToQuery(to?.name ?? '');
  }, [to?.name, to?.lat, to?.lon]);

  const computeTargetMs = (): number => {
    if (timingMode === 'now') return Date.now();
    const [hh, mm] = customTime.split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return Date.now();
    const d = new Date();
    d.setHours(hh, mm, 0, 0);
    if (d.getTime() < Date.now() - 15 * 60_000) {
      d.setDate(d.getDate() + 1);
    }
    return d.getTime();
  };

  // Autocomplete fetch when typing in active input A or B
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

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: raw });
        if (viewportCenter) {
          params.set('lat', String(viewportCenter.lat));
          params.set('lon', String(viewportCenter.lon));
        }
        const res = await fetch(`${API_HTTP_BASE}/api/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;
        const json = (await res.json()) as UnifiedSearchResponse;
        const items: AutocompleteCandidate[] = [];

        for (const p of json.places.slice(0, 4)) {
          items.push({
            id: `pl-${p.id}`,
            label: p.name,
            sub: p.subtitle || 'Luogo / Indirizzo',
            badge: p.kind === 'station' ? 'Stazione' : 'Luogo',
            point: { lat: p.lat, lon: p.lon, name: p.name },
          });
        }
        for (const s of json.stops.slice(0, 5)) {
          items.push({
            id: `st-${s.feedId}-${s.stopId}`,
            label: s.stopName,
            sub: `${s.feedId}${s.stopCode ? ` · #${s.stopCode}` : ''}`,
            badge: s.vehicleType === 'train' ? 'Treno' : 'Fermata',
            point: { lat: s.lat, lon: s.lon, name: s.stopName, stopId: s.stopId, feedId: s.feedId },
          });
        }
        for (const ap of json.airports.slice(0, 3)) {
          items.push({
            id: `ap-${ap.iata}`,
            label: `${ap.name} (${ap.iata})`,
            sub: `${ap.city}, ${ap.country}`,
            badge: 'Aeroporto',
            point: { lat: ap.lat, lon: ap.lon, name: `${ap.name} (${ap.iata})` },
          });
        }
        for (const pk of json.parkings.slice(0, 3)) {
          items.push({
            id: `pk-${pk.id}`,
            label: pk.name,
            sub: `${pk.city}${pk.freeSpots !== null ? ` · ${pk.freeSpots} liberi` : ''}`,
            badge: 'Parcheggio',
            point: { lat: pk.lat, lon: pk.lon, name: pk.name },
          });
        }
        if (!controller.signal.aborted) {
          setSuggestions(items.slice(0, 10));
        }
      } catch {
        // ignore abort
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeField, fromQuery, toQuery, viewportCenter?.lat, viewportCenter?.lon]);

  // Automatically trigger routing whenever both points or timing mode change
  useEffect(() => {
    if (from && to) {
      onRunPlan(from, to, { mode: timingMode, targetMs: computeTargetMs() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from?.lat, from?.lon, to?.lat, to?.lon, timingMode, customTime]);

  // Live auto-refresh every 15 seconds in "Adesso" mode so delays/early shifts update coincidences
  useEffect(() => {
    if (!from || !to || timingMode !== 'now') return;
    const timer = window.setInterval(() => {
      onRunPlan(from, to, { mode: 'now', targetMs: Date.now(), silent: true });
    }, 15_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from?.lat, from?.lon, to?.lat, to?.lon, timingMode]);

  const handleUseMyLocation = (field: 'from' | 'to') => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setLocatingField(field);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingField(null);
        const pt: TripPlannerPoint = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          name: 'La mia posizione',
        };
        if (field === 'from') onChangeFrom(pt);
        else onChangeTo(pt);
      },
      () => setLocatingField(null),
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 30_000 },
    );
  };

  const handleSwap = () => {
    const prevFrom = from;
    const prevTo = to;
    onChangeFrom(prevTo);
    onChangeTo(prevFrom);
  };

  const filteredAndSortedOptions = useMemo(() => {
    const raw = planData?.options ?? [];
    const filtered = raw.filter((opt) => {
      if (modeFilter === 'all') return true;
      if (modeFilter === 'transit') {
        return opt.modeSummary === 'transit' || opt.modeSummary === 'train' || opt.modeSummary === 'multimodal';
      }
      if (modeFilter === 'train') return opt.modeSummary === 'train';
      if (modeFilter === 'car') return opt.modeSummary === 'car' || opt.modeSummary === 'car_park';
      if (modeFilter === 'bike') return opt.modeSummary === 'bike' || opt.modeSummary === 'micromobility';
      if (modeFilter === 'walk') return opt.modeSummary === 'walk';
      if (modeFilter === 'flight') return opt.modeSummary === 'flight';
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'cheapest') {
        return (a.estimatedCostEur ?? 999) - (b.estimatedCostEur ?? 999) || a.totalDurationSec - b.totalDurationSec;
      }
      if (sortBy === 'fewest_transfers') {
        return a.transfers - b.transfers || a.totalDurationSec - b.totalDurationSec;
      }
      if (sortBy === 'greenest') {
        return (a.co2Grams ?? 99_999) - (b.co2Grams ?? 99_999) || a.totalDurationSec - b.totalDurationSec;
      }
      return a.totalDurationSec - b.totalDurationSec;
    });
  }, [planData?.options, modeFilter, sortBy]);

  const activeOption = useMemo(
    () =>
      filteredAndSortedOptions.find((o) => o.id === selectedOptionId) ??
      filteredAndSortedOptions[0] ??
      null,
    [filteredAndSortedOptions, selectedOptionId],
  );

  return (
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[404px] max-w-[100vw] flex-col border-l border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-2xl shadow-black/10">
      {/* Pinned Header */}
      <div className="shrink-0 border-b border-neutral-200 px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-neutral-900 text-white">
              <Navigation className="h-3.5 w-3.5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-neutral-900 leading-tight">
                Percorsi A → B Multi-Modali
              </h2>
              <p className="text-[10px] text-neutral-500">
                Mezzi pubblici, treni, auto + parcheggi P, sharing, bici, piedi e voli
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {from && to && onShareTrip && (
              <button
                type="button"
                onClick={onShareTrip}
                title="Condividi questo percorso"
                className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
              >
                <Share2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi pianificatore percorso"
              className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Inputs A & B */}
        <div className="relative mt-3 space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 flex items-center rounded-xl border border-neutral-200 bg-neutral-50/70 focus-within:border-neutral-400 focus-within:bg-white">
              <span className="ml-2.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[9px] font-bold text-white">
                A
              </span>
              <input
                type="text"
                value={fromQuery}
                onFocus={() => setActiveField('from')}
                onChange={(e) => {
                  setFromQuery(e.target.value);
                  setActiveField('from');
                }}
                placeholder="Origine (fermata, indirizzo, stazione...)"
                className="w-full bg-transparent px-2 py-2 text-xs text-neutral-900 placeholder-neutral-400 outline-none"
              />
              <button
                type="button"
                onClick={() => handleUseMyLocation('from')}
                title="Usa la mia posizione GPS"
                className={`mr-1 rounded-lg p-1 text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900 cursor-pointer ${
                  locatingField === 'from' ? 'animate-pulse text-sky-600' : ''
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onRequestMapPick(mapPickTarget === 'from' ? null : 'from')}
                title="Scegli partenza cliccando sulla mappa"
                className={`mr-1.5 rounded-lg p-1 cursor-pointer transition ${
                  mapPickTarget === 'from'
                    ? 'bg-emerald-600 text-white'
                    : 'text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 flex items-center rounded-xl border border-neutral-200 bg-neutral-50/70 focus-within:border-neutral-400 focus-within:bg-white">
              <span className="ml-2.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-600 text-[9px] font-bold text-white">
                B
              </span>
              <input
                type="text"
                value={toQuery}
                onFocus={() => setActiveField('to')}
                onChange={(e) => {
                  setToQuery(e.target.value);
                  setActiveField('to');
                }}
                placeholder="Destinazione (piazza, aeroporto, parcheggio...)"
                className="w-full bg-transparent px-2 py-2 text-xs text-neutral-900 placeholder-neutral-400 outline-none"
              />
              <button
                type="button"
                onClick={() => handleUseMyLocation('to')}
                title="Usa la mia posizione GPS"
                className={`mr-1 rounded-lg p-1 text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900 cursor-pointer ${
                  locatingField === 'to' ? 'animate-pulse text-sky-600' : ''
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onRequestMapPick(mapPickTarget === 'to' ? null : 'to')}
                title="Scegli destinazione cliccando sulla mappa"
                className={`mr-1.5 rounded-lg p-1 cursor-pointer transition ${
                  mapPickTarget === 'to'
                    ? 'bg-red-600 text-white'
                    : 'text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleSwap}
              title="Inverti Partenza A e Destinazione B"
              className="rounded-xl border border-neutral-200 bg-white p-2 text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            >
              <ArrowDownUp className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Autocomplete Dropdown */}
          {activeField && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-56 overflow-y-auto rounded-xl border border-neutral-200 bg-white shadow-lg divide-y divide-neutral-100">
              {suggestions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (activeField === 'from') {
                      onChangeFrom(item.point);
                      setFromQuery(item.point.name || '');
                    } else {
                      onChangeTo(item.point);
                      setToQuery(item.point.name || '');
                    }
                    setActiveField(null);
                    setSuggestions([]);
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-neutral-50 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-neutral-900">{item.label}</div>
                    <div className="truncate text-[10px] text-neutral-500">{item.sub}</div>
                  </div>
                  <span className="shrink-0 rounded-full bg-neutral-100 px-2 py-0.5 text-[9px] font-semibold text-neutral-600">
                    {item.badge}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Casa / Lavoro + Orario partenza */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                if (homePlace) onChangeTo(homePlace);
                else if (to) onSetHomePlace(to);
                else if (from) onSetHomePlace(from);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 font-medium text-neutral-700 hover:border-neutral-400 hover:bg-white cursor-pointer"
              title={
                homePlace
                  ? `Vai a Casa (${homePlace.name})`
                  : 'Seleziona B o A e clicca per impostare Casa'
              }
            >
              <Home className="h-2.5 w-2.5 text-emerald-700" />
              {homePlace ? 'Casa' : '+ Casa'}
            </button>

            <button
              type="button"
              onClick={() => {
                if (workPlace) onChangeTo(workPlace);
                else if (to) onSetWorkPlace(to);
                else if (from) onSetWorkPlace(from);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 font-medium text-neutral-700 hover:border-neutral-400 hover:bg-white cursor-pointer"
              title={
                workPlace
                  ? `Vai al Lavoro (${workPlace.name})`
                  : 'Seleziona B o A e clicca per impostare Lavoro'
              }
            >
              <Briefcase className="h-2.5 w-2.5 text-blue-700" />
              {workPlace ? 'Lavoro' : '+ Lavoro'}
            </button>
          </div>

          <div className="flex items-center gap-1">
            <Clock className="h-3 w-3 text-neutral-400" />
            <button
              type="button"
              onClick={() => setTimingMode('now')}
              className={`rounded-full px-2 py-0.5 font-semibold cursor-pointer ${
                timingMode === 'now'
                  ? 'bg-emerald-700 text-white'
                  : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-100'
              }`}
              title="Monitora in tempo reale coincidenze e ritardi"
            >
              Live adesso
            </button>
            <button
              type="button"
              onClick={() => setTimingMode('depart_at')}
              className={`rounded-full px-1.5 py-0.5 font-semibold cursor-pointer ${
                timingMode === 'depart_at'
                  ? 'bg-neutral-900 text-white'
                  : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-100'
              }`}
            >
              Parti alle
            </button>
            <button
              type="button"
              onClick={() => setTimingMode('arrive_by')}
              className={`rounded-full px-1.5 py-0.5 font-semibold cursor-pointer ${
                timingMode === 'arrive_by'
                  ? 'bg-neutral-900 text-white'
                  : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-100'
              }`}
            >
              Arriva entro
            </button>
            {timingMode !== 'now' && (
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                className="rounded-full border border-neutral-900 bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] text-white outline-none"
              />
            )}
          </div>
        </div>

        {/* Live timing status bar */}
        {from && to && planData && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-neutral-50 px-2.5 py-1 text-[10px] text-neutral-600">
            <span className="flex items-center gap-1.5">
              {timingMode === 'now' ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
                  <span>
                    Monitoraggio coincidenze attivo
                    {planData.computedAtMs
                      ? ` · agg. ${formatClockTime(planData.computedAtMs)}`
                      : ''}
                  </span>
                </>
              ) : timingMode === 'arrive_by' ? (
                <span>Arrivo richiesto entro le {customTime}</span>
              ) : (
                <span>Partenza programmata alle {customTime}</span>
              )}
            </span>
            <button
              type="button"
              onClick={() =>
                onRunPlan(from, to, { mode: timingMode, targetMs: computeTargetMs() })
              }
              title="Ricalcola ora con ultimi dati live e treni"
              className="inline-flex items-center gap-1 font-semibold text-neutral-700 hover:text-neutral-900 cursor-pointer"
            >
              <RefreshCw className={`h-2.5 w-2.5 ${loading ? 'animate-spin' : ''}`} />
              Aggiorna
            </button>
          </div>
        )}

        {/* Mode Filters & Sort */}
        {planData && planData.options.length > 0 && (
          <div className="mt-2.5 space-y-1.5">
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              {(
                [
                  { id: 'all', label: `Tutte (${planData.options.length})` },
                  { id: 'transit', label: 'Mezzi' },
                  { id: 'train', label: 'Treni' },
                  { id: 'car', label: 'Auto + P' },
                  { id: 'bike', label: 'Bici / Sharing' },
                  { id: 'walk', label: 'Piedi' },
                  { id: 'flight', label: 'Voli' },
                ] as Array<{ id: ModeFilter; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setModeFilter(m.id)}
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold cursor-pointer transition ${
                    modeFilter === m.id
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-white'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span className="text-neutral-400">Ordina:</span>
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'fastest', label: 'Veloce' },
                    { id: 'cheapest', label: 'Economico' },
                    { id: 'fewest_transfers', label: 'Meno cambi' },
                    { id: 'greenest', label: 'Eco CO₂' },
                  ] as Array<{ id: SortBy; label: string }>
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSortBy(s.id)}
                    className={`rounded-md px-1.5 py-0.5 font-medium cursor-pointer ${
                      sortBy === s.id
                        ? 'bg-neutral-200/80 text-neutral-900 font-semibold'
                        : 'text-neutral-500 hover:bg-neutral-100'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Results & Active Itinerary */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
        {!from || !to ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50/70 p-3.5 text-center text-xs text-neutral-600">
              Imposta <span className="font-semibold text-emerald-700">Partenza A</span> e{' '}
              <span className="font-semibold text-red-600">Destinazione B</span> cercando un luogo o
              cliccando sulla mappa con l&apos;icona <Crosshair className="inline h-3 w-3" />.
            </div>

            {recentTrips.length > 0 && (
              <div>
                <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                  Percorsi recenti
                </h3>
                <div className="space-y-1.5">
                  {recentTrips.map((rt, idx) => (
                    <button
                      key={`rt-${idx}-${rt.savedAt}`}
                      type="button"
                      onClick={() => {
                        onChangeFrom(rt.from);
                        onChangeTo(rt.to);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-left text-xs hover:bg-neutral-50 cursor-pointer"
                    >
                      <span className="truncate font-medium text-neutral-800">
                        {rt.from.name || 'A'} → {rt.to.name || 'B'}
                      </span>
                      <Navigation className="h-3 w-3 shrink-0 text-neutral-400" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : loading ? (
          <div className="py-8 text-center text-xs text-neutral-500 animate-pulse">
            Calcolo tutte le opzioni multimodali (TPL, treni, auto, sharing, bici, a piedi)...
          </div>
        ) : filteredAndSortedOptions.length === 0 ? (
          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-center text-xs text-neutral-600">
            Nessuna opzione disponibile per questo filtro. Prova a selezionare{' '}
            <button
              type="button"
              onClick={() => setModeFilter('all')}
              className="font-semibold underline cursor-pointer"
            >
              Tutte le modalità
            </button>
            .
          </div>
        ) : (
          filteredAndSortedOptions.map((opt) => {
            const isSelected = activeOption?.id === opt.id;
            return (
              <div
                key={opt.id}
                className={`rounded-2xl border transition ${
                  isSelected
                    ? 'border-neutral-900 bg-white shadow-sm'
                    : 'border-neutral-200 bg-neutral-50/60 hover:border-neutral-300 hover:bg-white'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectOption(opt)}
                  className="w-full p-3 text-left cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-lg bg-neutral-100 px-1.5 py-0.5 text-[11px] font-bold text-neutral-900">
                          {renderModeBadgeIcon(opt.modeSummary)}
                          <span>{opt.title}</span>
                        </span>
                        {opt.tags.slice(0, 3).map((t) => {
                          const meta = TAG_META[t];
                          return meta ? (
                            <span
                              key={t}
                              className={`rounded-full border px-1.5 py-0.2 text-[9px] font-semibold ${meta.cls}`}
                            >
                              {meta.label}
                            </span>
                          ) : null;
                        })}
                      </div>
                      <p className="mt-1 truncate text-[11px] text-neutral-600">{opt.subtitle}</p>
                      {opt.coincidenceSummary && (
                        <div
                          className={`mt-1.5 flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] font-medium ${
                            COINCIDENCE_BANNER_CLS[opt.coincidenceSummary.status]
                          }`}
                        >
                          {opt.coincidenceSummary.status === 'safe' ||
                          opt.coincidenceSummary.status === 'rescued' ? (
                            <CheckCircle2 className="h-3 w-3 shrink-0" />
                          ) : (
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                          )}
                          <span className="truncate">{opt.coincidenceSummary.headline}</span>
                        </div>
                      )}
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="font-mono text-sm font-extrabold text-neutral-900">
                        {formatDurationCompact(opt.totalDurationSec)}
                      </div>
                      <div className="font-mono text-[10px] text-neutral-500">
                        {formatClockTime(opt.departureMs)} → {formatClockTime(opt.arrivalMs)}
                      </div>
                    </div>
                  </div>

                  {/* Quick bottom KPI strip */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-500">
                    <div className="flex items-center gap-2">
                      <span>{(opt.totalDistanceMeters / 1000).toFixed(1)} km</span>
                      <span>·</span>
                      <span>
                        {opt.transfers === 0
                          ? 'Diretto'
                          : `${opt.transfers} ${opt.transfers === 1 ? 'cambio' : 'cambi'}`}
                      </span>
                      {typeof opt.estimatedCostEur === 'number' && (
                        <>
                          <span>·</span>
                          <span className="font-mono font-semibold text-neutral-800">
                            {opt.estimatedCostEur === 0
                              ? 'Gratis'
                              : `~${opt.estimatedCostEur.toFixed(2)} €`}
                          </span>
                        </>
                      )}
                    </div>
                    {typeof opt.co2Grams === 'number' && (
                      <span className="inline-flex items-center gap-0.5 text-emerald-700 font-medium">
                        <Leaf className="h-2.5 w-2.5" />
                        {opt.co2Grams === 0
                          ? '0g CO₂'
                          : opt.co2Grams >= 1000
                            ? `${(opt.co2Grams / 1000).toFixed(1)}kg CO₂`
                            : `${opt.co2Grams}g CO₂`}
                      </span>
                    )}
                  </div>
                </button>

                {/* Detailed Step-by-Step Timeline when selected */}
                {isSelected && (
                  <div className="border-t border-neutral-200 px-3 py-2.5 space-y-2 text-xs">
                    {opt.legs.map((leg: TripLeg, idx: number) => {
                      const opLogo =
                        leg.mode === 'transit'
                          ? resolveOperatorLogo({
                              vehicleType: leg.vehicleType,
                              operator: leg.operator,
                              line: leg.line,
                              source: leg.source,
                            })
                          : null;
                      const legKey = `${opt.id}-leg-${idx}`;
                      const stopsExpanded = expandedStopLeg === legKey;
                      const delayBadge =
                        leg.mode === 'transit'
                          ? formatDelayBadge(leg.boardingDeltaSec ?? leg.delaySec)
                          : null;
                      const etaStr = formatClockTime(leg.scheduledDepartureMs);
                      const rtaStr = formatClockTime(leg.departureMs);
                      const hasTimeShift = Boolean(etaStr && rtaStr && etaStr !== rtaStr);
                      const liveCountdown =
                        leg.mode === 'transit' ? formatEtaLabel(leg.departureMs) : null;

                      // Show transfer margin badge between consecutive transit legs (with or without intermediate walk)
                      const prevTransitIdx = (() => {
                        for (let p = idx - 1; p >= 0; p--) {
                          if (opt.legs[p].mode === 'transit') return p;
                        }
                        return -1;
                      })();
                      const transferSync =
                        leg.mode === 'transit' && prevTransitIdx >= 0 && opt.coincidenceSummary
                          ? opt.coincidenceSummary.transfers.find(
                              (t) =>
                                t.toLine === leg.line &&
                                t.fromLine === opt.legs[prevTransitIdx]?.line,
                            ) ?? null
                          : null;

                      return (
                        <div key={legKey} className="space-y-1.5">
                          {transferSync && (
                            <div
                              className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[10px] ${
                                COINCIDENCE_BANNER_CLS[transferSync.status]
                              }`}
                            >
                              <span className="truncate font-semibold">
                                Cambio a {transferSync.stopName}: {transferSync.walkSec}s a piedi
                              </span>
                              <span className="shrink-0 font-mono font-bold">
                                margine {Math.round(transferSync.liveMarginSec / 60)}m
                              </span>
                            </div>
                          )}

                        <div
                          className="rounded-xl border border-neutral-100 bg-neutral-50/70 p-2.5 space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {opLogo && <OperatorBadge info={opLogo} size="xs" />}
                              <span className="truncate font-semibold text-neutral-900">
                                {leg.mode === 'walk'
                                  ? `A piedi · ${leg.distanceMeters} m`
                                  : leg.mode === 'car'
                                    ? 'Auto'
                                    : leg.mode === 'bike'
                                      ? 'Bicicletta'
                                      : leg.mode === 'micromobility'
                                        ? `${leg.operator || 'Sharing'}`
                                        : leg.mode === 'flight'
                                          ? `Volo ${leg.line || ''}`
                                          : `${leg.line || 'Mezzo'}${leg.headsign ? ` → ${leg.headsign}` : ''}`}
                              </span>
                              {leg.platformLabel && (
                                <span className="shrink-0 rounded bg-neutral-200 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-neutral-800">
                                  {leg.platformLabel}
                                </span>
                              )}
                            </div>
                            <div className="shrink-0 flex items-center gap-1.5">
                              {liveCountdown && (
                                <span className="rounded-full bg-neutral-900 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-white">
                                  {liveCountdown}
                                </span>
                              )}
                              <span className="font-mono text-[10px] font-semibold text-neutral-600">
                                {formatDurationCompact(leg.durationSec)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[10.5px] text-neutral-600">
                            <span className="truncate">
                              {leg.fromName} → {leg.toName}
                            </span>
                            {leg.departureMs && (
                              <span className="shrink-0 font-mono text-neutral-800">
                                {hasTimeShift && (
                                  <span className="mr-1 line-through text-neutral-400">{etaStr}</span>
                                )}
                                <span
                                  className={
                                    delayBadge?.tone === 'late'
                                      ? 'font-bold text-red-600'
                                      : delayBadge?.tone === 'early'
                                        ? 'font-bold text-violet-700'
                                        : ''
                                  }
                                >
                                  {rtaStr}
                                </span>
                                {leg.arrivalMs ? `–${formatClockTime(leg.arrivalMs)}` : ''}
                              </span>
                            )}
                          </div>

                          {(delayBadge || leg.liveNote) && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                              {delayBadge && (
                                <span
                                  className={`font-semibold ${
                                    delayBadge.tone === 'late' || delayBadge.tone === 'cancelled'
                                      ? 'text-red-600'
                                      : delayBadge.tone === 'early'
                                        ? 'text-violet-700'
                                        : 'text-emerald-700'
                                  }`}
                                >
                                  {delayBadge.label}
                                </span>
                              )}
                              {leg.liveNote && (
                                <span className="rounded bg-white px-1.5 py-0.2 text-neutral-700 border border-neutral-200">
                                  {leg.liveNote}
                                </span>
                              )}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5">
                            {leg.vehicleId && (
                              <button
                                type="button"
                                onClick={() => onSelectVehicle(leg.vehicleId!)}
                                className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[9.5px] font-semibold text-emerald-900 hover:bg-emerald-200 cursor-pointer"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
                                Segui veicolo live
                              </button>
                            )}
                            {leg.mode === 'transit' && leg.source && leg.line && onOpenLineTimetable && (
                              <button
                                type="button"
                                onClick={() => onOpenLineTimetable(leg.source!, leg.line!)}
                                className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[9.5px] font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                              >
                                <CalendarClock className="h-2.5 w-2.5 text-emerald-700" />
                                Orari {leg.line}
                              </button>
                            )}
                            {leg.mode === 'transit' && leg.departureMs && leg.departureMs > Date.now() && (
                              <button
                                type="button"
                                onClick={() =>
                                  onAddReminder({
                                    id: `${leg.line || 'mezzo'}-${leg.departureMs}`,
                                    line: leg.line || 'Mezzo',
                                    destination: leg.headsign || leg.toName,
                                    stopName: leg.fromName,
                                    targetMs: leg.departureMs!,
                                    notifyBeforeMin: 3,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[9.5px] font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                              >
                                <Bell className="h-2.5 w-2.5 text-amber-600" />
                                Avvisami 3 min prima
                              </button>
                            )}
                            {leg.intermediateStops && leg.intermediateStops.length > 2 && (
                              <button
                                type="button"
                                onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                                className="inline-flex items-center gap-0.5 text-[10px] font-medium text-neutral-500 hover:text-neutral-900 cursor-pointer"
                              >
                                {leg.stopCount ?? leg.intermediateStops.length - 1} fermate
                                {stopsExpanded ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </button>
                            )}
                            {leg.steps && leg.steps.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                                className="inline-flex items-center gap-0.5 text-[10px] font-medium text-neutral-500 hover:text-neutral-900 cursor-pointer"
                              >
                                Indicazioni ({leg.steps.length})
                                {stopsExpanded ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </button>
                            )}
                          </div>

                          {stopsExpanded && leg.intermediateStops && (
                            <ul className="mt-1 space-y-0.5 border-l-2 border-neutral-300 pl-2.5 text-[10px] text-neutral-600">
                              {leg.intermediateStops.map((st, sIdx) => (
                                <li key={`${st.name}-${sIdx}`} className="truncate">
                                  {st.name}
                                </li>
                              ))}
                            </ul>
                          )}

                          {stopsExpanded && leg.steps && leg.steps.length > 0 && (
                                <ul className="mt-1 space-y-1 border-l-2 border-blue-200 pl-2.5 text-[10px] text-neutral-600">
                              {leg.steps.slice(0, 12).map((step, sIdx) => (
                                <li key={`step-${sIdx}`} className="flex justify-between gap-2">
                                  <span>{step.instruction}</span>
                                  {step.distanceMeters > 0 && (
                                    <span className="shrink-0 font-mono text-neutral-400">
                                      {step.distanceMeters >= 1000
                                        ? `${(step.distanceMeters / 1000).toFixed(1)} km`
                                        : `${step.distanceMeters} m`}
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        </div>
                      );
                    })}

                    {/* Live Parkings Near Destination for Car options */}
                    {opt.parkingSuggestions && opt.parkingSuggestions.length > 0 && (
                      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-2.5">
                        <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-blue-900">
                          <SquareParking className="h-3.5 w-3.5 text-blue-600" />
                          Parcheggi liberi vicino a B
                        </div>
                        <div className="space-y-1">
                          {opt.parkingSuggestions.map((pk) => (
                            <button
                              key={pk.id}
                              type="button"
                              onClick={() => onSelectParking(pk)}
                              className="flex w-full items-center justify-between gap-2 rounded-lg bg-white/90 px-2 py-1 text-left text-[11px] hover:bg-white cursor-pointer"
                            >
                              <span className="truncate font-medium text-neutral-900">
                                <MapPin className="mr-1 inline h-3 w-3 text-blue-600" />
                                {pk.name}
                              </span>
                              <span className="shrink-0 font-mono font-bold text-emerald-700">
                                {pk.freeSpots} liberi
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
