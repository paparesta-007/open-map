import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeft,
  Bell,
  Bike,
  Briefcase,
  CalendarClock,
  Car,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Footprints,
  Home,
  LocateFixed,
  MapPin,
  Navigation,
  Plane,
  RefreshCw,
  Share2,
  SquareParking,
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
import { OperatorBadge, resolveTripLegVisual } from '../utils/operatorLogos';
import { formatClockTime, formatCompactMinutes, formatDelayBadge } from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';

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

function formatDistanceCompact(meters: number): string {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

function renderChainLegChip(leg: TripLeg, key: string) {
  if (leg.mode === 'walk') {
    const mins = Math.max(1, Math.round(leg.durationSec / 60));
    return (
      <span
        key={key}
        className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-neutral-600"
        title={`${mins} min a piedi (${formatDistanceCompact(leg.distanceMeters)})`}
      >
        <Footprints className="h-3.5 w-3.5 text-neutral-500" />
        <span className="tnum">{mins}</span>
      </span>
    );
  }

  if (leg.mode === 'car') {
    return (
      <span
        key={key}
        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#EFF6FF] px-2 py-0.5 text-xs font-semibold text-[#1D4ED8]"
      >
        <Car className="h-3.5 w-3.5" />
        <span>Auto</span>
      </span>
    );
  }

  if (leg.mode === 'bike') {
    return (
      <span
        key={key}
        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#ECFDF5] px-2 py-0.5 text-xs font-semibold text-[#15803D]"
      >
        <Bike className="h-3.5 w-3.5" />
        <span>Bici</span>
      </span>
    );
  }

  if (leg.mode === 'flight') {
    return (
      <span
        key={key}
        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#FFF1F2] px-2 py-0.5 text-xs font-semibold text-[#BE123C]"
      >
        <Plane className="h-3.5 w-3.5" />
        <span>{leg.line || 'Volo'}</span>
      </span>
    );
  }

  const vis = resolveTripLegVisual(leg);

  if (leg.mode === 'micromobility') {
    return (
      <span
        key={key}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold"
        style={{ backgroundColor: vis.lineBg, color: vis.lineFg }}
      >
        <Zap className="h-3.5 w-3.5" />
        <span>{vis.lineCode}</span>
      </span>
    );
  }

  return (
    <span key={key} className="inline-flex shrink-0 items-center gap-1">
      {vis.logo ? (
        <OperatorBadge info={vis.logo} size="xs" />
      ) : leg.vehicleType ? (
        <VehicleGlyph type={leg.vehicleType} className="h-3.5 w-3.5 shrink-0" />
      ) : null}
      <span
        className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-bold leading-none"
        style={{ backgroundColor: vis.lineBg, color: vis.lineFg }}
      >
        {vis.lineCode}
      </span>
    </span>
  );
}

function renderJourneyChain(opt: TripOption) {
  const visibleLegs = opt.legs.filter((leg) => {
    if (leg.mode !== 'walk') return true;
    if (opt.legs.length === 1) return true;
    return leg.durationSec >= 90;
  });

  if (opt.modeSummary === 'car_park' && opt.selectedParking) {
    const walkLeg = opt.legs.find((l) => l.mode === 'walk');
    const walkMins = walkLeg ? Math.max(1, Math.round(walkLeg.durationSec / 60)) : 0;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {renderChainLegChip(opt.legs[0], `${opt.id}-car`)}
        <ChevronRight className="h-3 w-3 shrink-0 text-neutral-300" />
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-[#15803D]">
          <SquareParking className="h-3.5 w-3.5" />
          <span className="tnum">{opt.selectedParking.freeSpots} liberi</span>
        </span>
        {walkMins > 0 && (
          <>
            <ChevronRight className="h-3 w-3 shrink-0 text-neutral-300" />
            <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-neutral-600">
              <Footprints className="h-3.5 w-3.5 text-neutral-500" />
              <span className="tnum">{walkMins}</span>
            </span>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {visibleLegs.map((leg, idx) => (
        <span key={`${opt.id}-chain-${idx}`} className="inline-flex shrink-0 items-center gap-1">
          {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-neutral-300" />}
          {renderChainLegChip(leg, `${opt.id}-chip-${idx}`)}
        </span>
      ))}
    </div>
  );
}

const COINCIDENCE_TEXT_CLS: Record<TransferSyncStatus, string> = {
  safe: 'text-[#15803D]',
  tight: 'text-[#B45309]',
  at_risk: 'text-[#DC2626]',
  missed: 'text-[#B45309]',
  rescued: 'text-[#1D4ED8]',
};

const COINCIDENCE_PANEL_CLS: Record<TransferSyncStatus, string> = {
  safe: 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]',
  tight: 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]',
  at_risk: 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]',
  missed: 'border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]',
  rescued: 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1E40AF]',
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
  const [detailOptionId, setDetailOptionId] = useState<string | null>(null);
  const [expandedStopLeg, setExpandedStopLeg] = useState<string | null>(null);
  const [locatingField, setLocatingField] = useState<'from' | 'to' | null>(null);

  useEffect(() => {
    setDetailOptionId(null);
    setExpandedStopLeg(null);
  }, [from?.lat, from?.lon, to?.lat, to?.lon]);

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
            sub: p.subtitle || 'Indirizzo',
            badge: p.kind === 'station' ? 'Stazione' : 'Luogo',
            point: { lat: p.lat, lon: p.lon, name: p.name },
          });
        }
        for (const s of json.stops.slice(0, 5)) {
          items.push({
            id: `st-${s.feedId}-${s.stopId}`,
            label: s.stopName,
            sub: s.stopCode ? `${s.feedId} (#${s.stopCode})` : s.feedId,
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
            sub: pk.freeSpots !== null ? `${pk.city} (${pk.freeSpots} liberi)` : pk.city,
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

  useEffect(() => {
    if (from && to) {
      onRunPlan(from, to, { mode: timingMode, targetMs: computeTargetMs() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from?.lat, from?.lon, to?.lat, to?.lon, timingMode, customTime]);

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

    const bikeTier = (opt: TripOption): number =>
      modeFilter === 'all' &&
      sortBy !== 'greenest' &&
      (opt.modeSummary === 'bike' || opt.modeSummary === 'micromobility')
        ? 1
        : 0;

    return [...filtered].sort((a, b) => {
      const tierDiff = bikeTier(a) - bikeTier(b);
      if (tierDiff !== 0) return tierDiff;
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

  const detailOption = useMemo(
    () =>
      detailOptionId
        ? filteredAndSortedOptions.find((o) => o.id === detailOptionId) ?? null
        : null,
    [filteredAndSortedOptions, detailOptionId],
  );

  const availableModes = useMemo(() => {
    const raw = planData?.options ?? [];
    const tabs: Array<{ id: ModeFilter; label: string }> = [
      { id: 'all', label: `Tutte (${raw.length})` },
    ];
    if (
      raw.some(
        (o) => o.modeSummary === 'transit' || o.modeSummary === 'train' || o.modeSummary === 'multimodal',
      )
    ) {
      tabs.push({ id: 'transit', label: 'Mezzi' });
    }
    if (raw.some((o) => o.modeSummary === 'train')) {
      tabs.push({ id: 'train', label: 'Treni' });
    }
    if (raw.some((o) => o.modeSummary === 'car' || o.modeSummary === 'car_park')) {
      tabs.push({ id: 'car', label: 'Auto' });
    }
    if (raw.some((o) => o.modeSummary === 'bike' || o.modeSummary === 'micromobility')) {
      tabs.push({ id: 'bike', label: 'Bici' });
    }
    if (raw.some((o) => o.modeSummary === 'walk')) {
      tabs.push({ id: 'walk', label: 'Piedi' });
    }
    if (raw.some((o) => o.modeSummary === 'flight')) {
      tabs.push({ id: 'flight', label: 'Voli' });
    }
    return tabs;
  }, [planData?.options]);

  useEffect(() => {
    if (
      activeOption &&
      selectedOptionId &&
      !filteredAndSortedOptions.some((o) => o.id === selectedOptionId)
    ) {
      onSelectOption(activeOption);
    }
  }, [activeOption, filteredAndSortedOptions, selectedOptionId, onSelectOption]);

  return (
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[416px] max-w-[100vw] flex-col border-l border-neutral-200 bg-white text-[#14171C] shadow-[-8px_0_28px_rgba(20,23,28,0.08)]">
      {/* Spacious Apple-style Header */}
      <div className="shrink-0 border-b border-neutral-200 px-5 pt-4 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[17px] font-semibold tracking-tight text-neutral-900">
              Percorso
            </h2>
            {from && to && timingMode === 'now' && planData?.computedAtMs && (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-[#15803D]"
                title={`Aggiornato alle ${formatClockTime(planData.computedAtMs)}`}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#15803D] animate-pulse" />
                Live
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {from && to && (
              <button
                type="button"
                onClick={() => onRunPlan(from, to, { mode: timingMode, targetMs: computeTargetMs() })}
                title="Ricalcola percorsi"
                aria-label="Ricalcola percorsi"
                className="rounded-xl p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
            {from && to && onShareTrip && (
              <button
                type="button"
                onClick={onShareTrip}
                title="Condividi percorso"
                aria-label="Condividi percorso"
                className="rounded-xl p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
              >
                <Share2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi pianificatore"
              className="rounded-xl p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Connected A/B Well */}
        <div className="relative mt-3 flex items-center gap-2">
          <div className="flex-1 overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-50/70 divide-y divide-neutral-200 focus-within:border-[#1D4ED8] focus-within:bg-white transition">
            {/* Origin Row */}
            <div className="flex items-center">
              <span className="ml-3 h-2.5 w-2.5 shrink-0 rounded-full border-2 border-[#15803D] bg-white" />
              <input
                type="text"
                value={fromQuery}
                onFocus={() => setActiveField('from')}
                onChange={(e) => {
                  setFromQuery(e.target.value);
                  setActiveField('from');
                }}
                placeholder="Origine"
                className="w-full bg-transparent px-2.5 py-2 text-[13px] text-neutral-900 placeholder-neutral-400 outline-none"
              />
              <button
                type="button"
                onClick={() => handleUseMyLocation('from')}
                title="Usa la mia posizione"
                className={`mr-0.5 rounded-lg p-1.5 text-neutral-500 hover:text-neutral-900 cursor-pointer ${
                  locatingField === 'from' ? 'animate-pulse text-[#1D4ED8]' : ''
                }`}
              >
                <LocateFixed className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onRequestMapPick(mapPickTarget === 'from' ? null : 'from')}
                title="Scegli partenza sulla mappa"
                className={`mr-2 rounded-lg p-1.5 cursor-pointer ${
                  mapPickTarget === 'from'
                    ? 'bg-[#15803D] text-white'
                    : 'text-neutral-500 hover:text-neutral-900'
                }`}
              >
                <Crosshair className="h-4 w-4" />
              </button>
            </div>

            {/* Destination Row */}
            <div className="flex items-center">
              <span className="ml-3 h-2.5 w-2.5 shrink-0 rounded-full bg-[#DC2626]" />
              <input
                type="text"
                value={toQuery}
                onFocus={() => setActiveField('to')}
                onChange={(e) => {
                  setToQuery(e.target.value);
                  setActiveField('to');
                }}
                placeholder="Destinazione"
                className="w-full bg-transparent px-2.5 py-2 text-[13px] text-neutral-900 placeholder-neutral-400 outline-none"
              />
              <button
                type="button"
                onClick={() => handleUseMyLocation('to')}
                title="Usa la mia posizione"
                className={`mr-0.5 rounded-lg p-1.5 text-neutral-500 hover:text-neutral-900 cursor-pointer ${
                  locatingField === 'to' ? 'animate-pulse text-[#1D4ED8]' : ''
                }`}
              >
                <LocateFixed className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onRequestMapPick(mapPickTarget === 'to' ? null : 'to')}
                title="Scegli destinazione sulla mappa"
                className={`mr-2 rounded-lg p-1.5 cursor-pointer ${
                  mapPickTarget === 'to'
                    ? 'bg-[#DC2626] text-white'
                    : 'text-neutral-500 hover:text-neutral-900'
                }`}
              >
                <Crosshair className="h-4 w-4" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSwap}
            title="Inverti origine e destinazione"
            aria-label="Inverti origine e destinazione"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl border border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 cursor-pointer"
          >
            <ArrowDownUp className="h-4 w-4" />
          </button>

          {/* Autocomplete Dropdown */}
          {activeField && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-64 overflow-y-auto drawer-scroll rounded-2xl border border-neutral-200 bg-white shadow-xl divide-y divide-neutral-100">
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
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-neutral-50 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-neutral-900">{item.label}</div>
                    <div className="truncate text-xs text-neutral-500">{item.sub}</div>
                  </div>
                  <span className="shrink-0 text-xs text-neutral-400">{item.badge}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Timing + Places Row */}
        <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            <select
              value={timingMode}
              onChange={(e) => setTimingMode(e.target.value as TimingMode)}
              aria-label="Modalità orario"
              className="rounded-xl border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 outline-none hover:border-neutral-300 cursor-pointer"
            >
              <option value="now">Parti ora</option>
              <option value="depart_at">Parti alle</option>
              <option value="arrive_by">Arriva entro</option>
            </select>
            {timingMode !== 'now' && (
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                className="tnum rounded-xl border border-neutral-900 bg-neutral-900 px-2.5 py-1 text-xs font-medium text-white outline-none"
              />
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (homePlace) onChangeTo(homePlace);
                else if (to) onSetHomePlace(to);
                else if (from) onSetHomePlace(from);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
              title={homePlace ? `Casa (${homePlace.name})` : 'Imposta Casa'}
            >
              <Home className="h-3.5 w-3.5 text-[#15803D]" />
              {homePlace ? 'Casa' : '+ Casa'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (workPlace) onChangeTo(workPlace);
                else if (to) onSetWorkPlace(to);
                else if (from) onSetWorkPlace(from);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
              title={workPlace ? `Lavoro (${workPlace.name})` : 'Imposta Lavoro'}
            >
              <Briefcase className="h-3.5 w-3.5 text-[#1D4ED8]" />
              {workPlace ? 'Lavoro' : '+ Lavoro'}
            </button>
          </div>
        </div>

        {/* Mode Filter & Sort Strip */}
        {planData && planData.options.length > 0 && (
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-neutral-100 pt-2.5">
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {availableModes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setModeFilter(m.id);
                    setDetailOptionId(null);
                  }}
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium cursor-pointer transition ${
                    modeFilter === m.id
                      ? 'bg-neutral-900 text-white'
                      : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              aria-label="Ordina opzioni"
              className="shrink-0 rounded-xl border border-neutral-200 bg-white px-2 py-1 text-xs font-medium text-neutral-600 outline-none cursor-pointer"
            >
              <option value="fastest">Veloci</option>
              <option value="cheapest">Economici</option>
              <option value="fewest_transfers">Meno cambi</option>
              <option value="greenest">Eco</option>
            </select>
          </div>
        )}
      </div>

      {/* Scrollable Apple Cards Body */}
      <div className="flex-1 overflow-y-auto drawer-scroll bg-neutral-50/50">
        {!from || !to ? (
          <div className="p-5 space-y-5">
            <p className="rounded-2xl border border-dashed border-neutral-200 bg-white p-4 text-center text-[13px] text-neutral-500">
              Inserisci partenza e destinazione, oppure usa l&apos;icona mirino per selezionare un punto sulla mappa.
            </p>

            {recentTrips.length > 0 && (
              <div className="rounded-2xl border border-neutral-200 bg-white p-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-500">
                  Recenti
                </h3>
                <div className="divide-y divide-neutral-100">
                  {recentTrips.map((rt, idx) => (
                    <button
                      key={`rt-${idx}-${rt.savedAt}`}
                      type="button"
                      onClick={() => {
                        onChangeFrom(rt.from);
                        onChangeTo(rt.to);
                      }}
                      className="flex w-full items-center justify-between gap-2.5 py-2.5 text-left text-[13px] hover:text-[#1D4ED8] cursor-pointer"
                    >
                      <span className="truncate font-medium text-neutral-900">
                        {rt.from.name || 'Origine'} - {rt.to.name || 'Destinazione'}
                      </span>
                      <Navigation className="h-4 w-4 shrink-0 text-neutral-400" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : loading ? (
          <div className="px-5 py-12 text-center text-sm text-neutral-500 animate-pulse">
            Calcolo percorsi multimodali...
          </div>
        ) : filteredAndSortedOptions.length === 0 ? (
          <div className="m-4 rounded-2xl border border-neutral-200 bg-white p-5 text-center text-[13px] text-neutral-600">
            Nessun percorso trovato con questo filtro.{' '}
            <button
              type="button"
              onClick={() => setModeFilter('all')}
              className="font-semibold text-[#1D4ED8] underline cursor-pointer"
            >
              Mostra tutte le modalità
            </button>
          </div>
        ) : detailOption ? (
          <div className="pb-5">
            {/* Sticky Comparison Bar + Back */}
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-neutral-200 bg-white/95 backdrop-blur px-4 py-2.5">
              <button
                type="button"
                onClick={() => setDetailOptionId(null)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-100 cursor-pointer focus:outline-none"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Opzioni
              </button>
              <div className="flex flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar">
                {filteredAndSortedOptions.slice(0, 6).map((opt) => {
                  const active = opt.id === detailOption.id;
                  return (
                    <button
                      key={`sw-${opt.id}`}
                      type="button"
                      onClick={() => {
                        onSelectOption(opt);
                        setDetailOptionId(opt.id);
                        setExpandedStopLeg(null);
                      }}
                      className={`tnum shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer focus:outline-none ${
                        active
                          ? 'bg-[#1D4ED8] text-white'
                          : 'border border-neutral-200 bg-white text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      {formatDurationCompact(opt.totalDurationSec)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="px-4 pt-3.5 space-y-3.5">
              {/* Summary Card */}
              <div className="rounded-2xl border border-neutral-200 bg-white p-4 space-y-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="tnum text-xl font-semibold tracking-tight text-neutral-900">
                    {formatDurationCompact(detailOption.totalDurationSec)}
                  </span>
                  <span className="tnum text-[13px] font-medium text-neutral-600">
                    {formatClockTime(detailOption.departureMs)} – {formatClockTime(detailOption.arrivalMs)}
                  </span>
                </div>

                <div>{renderJourneyChain(detailOption)}</div>

                {detailOption.coincidenceSummary && detailOption.coincidenceSummary.status !== 'safe' && (
                  <div
                    className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                      COINCIDENCE_PANEL_CLS[detailOption.coincidenceSummary.status]
                    }`}
                  >
                    {detailOption.coincidenceSummary.headline}
                  </div>
                )}
              </div>

              {/* Apple-Style Vertical Rail Roadmap */}
              <div className="rounded-2xl border border-neutral-200 bg-white p-4 space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                  Percorso e fermate
                </div>

                <div className="space-y-3">
                  {detailOption.legs.map((leg: TripLeg, idx: number) => {
                    const vis = resolveTripLegVisual(leg);
                    const legKey = `${detailOption.id}-leg-${idx}`;
                    const stopsExpanded = expandedStopLeg === legKey;
                    const delayBadge =
                      leg.mode === 'transit'
                        ? formatDelayBadge(leg.boardingDeltaSec ?? leg.delaySec)
                        : null;
                    const etaStr = formatClockTime(leg.scheduledDepartureMs);
                    const rtaStr = formatClockTime(leg.departureMs);
                    const hasTimeShift = Boolean(etaStr && rtaStr && etaStr !== rtaStr);
                    const liveCountdown =
                      leg.mode === 'transit' ? formatCompactMinutes(leg.departureMs) : null;
                    const showMinCountdown = Boolean(liveCountdown && !liveCountdown.includes(':'));
                    const arrStr = formatClockTime(leg.arrivalMs);
                    const showExtraNote =
                      Boolean(leg.liveNote) &&
                      (!delayBadge ||
                        !/^(ritardo|anticipo|in orario|soppress|live)/i.test(
                          leg.liveNote!.trim(),
                        ));

                    const prevTransitIdx = (() => {
                      for (let p = idx - 1; p >= 0; p--) {
                        if (detailOption.legs[p].mode === 'transit') return p;
                      }
                      return -1;
                    })();
                    const transferSync =
                      leg.mode === 'transit' && prevTransitIdx >= 0 && detailOption.coincidenceSummary
                        ? detailOption.coincidenceSummary.transfers.find(
                            (t) =>
                              t.toLine === leg.line &&
                              t.fromLine === detailOption.legs[prevTransitIdx]?.line,
                          ) ?? null
                        : null;

                    if (leg.mode === 'walk') {
                      const walkMins = Math.max(1, Math.round(leg.durationSec / 60));
                      const isFirstLeg = idx === 0;
                      const isLastLeg = idx === detailOption.legs.length - 1;
                      const nextLeg = !isLastLeg ? detailOption.legs[idx + 1] : null;
                      const prevLeg = idx > 0 ? detailOption.legs[idx - 1] : null;
                      const walkRangeStr =
                        rtaStr && arrStr && rtaStr !== arrStr
                          ? `${rtaStr} – ${arrStr}`
                          : rtaStr || arrStr || `${walkMins} min`;
                      const nextTransitSync =
                        nextLeg?.mode === 'transit' && prevLeg?.mode === 'transit' && detailOption.coincidenceSummary
                          ? detailOption.coincidenceSummary.transfers.find(
                              (t) => t.toLine === nextLeg.line && t.fromLine === prevLeg.line,
                            ) ?? null
                          : null;
                      const waitSecBeforeNext =
                        nextLeg?.mode === 'transit' && nextLeg.departureMs && leg.arrivalMs
                          ? Math.max(0, Math.round((nextLeg.departureMs - leg.arrivalMs) / 1000))
                          : nextTransitSync
                            ? Math.max(0, Math.round(nextTransitSync.liveMarginSec))
                            : null;
                      const waitMinsBeforeNext =
                        waitSecBeforeNext !== null ? Math.round(waitSecBeforeNext / 60) : null;
                      const nextDepStr = nextLeg?.departureMs ? formatClockTime(nextLeg.departureMs) : null;
                      const showWaitBanner =
                        nextLeg?.mode === 'transit' &&
                        ((nextTransitSync && nextTransitSync.status !== 'safe') ||
                          (waitMinsBeforeNext !== null && (waitMinsBeforeNext >= 1 || prevLeg?.mode === 'transit')));

                      return (
                        <div key={legKey} className="space-y-2">
                          <div className="ml-2 border-l-2 border-dashed border-neutral-300 pl-4 py-1 space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[13px]">
                              <div className="flex min-w-0 items-center gap-2 text-neutral-700">
                                <Footprints className="h-4 w-4 shrink-0 text-neutral-400" />
                                <span className="truncate">
                                  Cammina {walkMins} min ·{' '}
                                  <span className="font-medium text-neutral-900">
                                    {isLastLeg && leg.toName === 'Destinazione'
                                      ? 'fino a destinazione'
                                      : leg.toName}
                                  </span>
                                </span>
                              </div>
                              <span className="shrink-0 tnum text-xs font-medium text-neutral-600">
                                {walkRangeStr}
                              </span>
                            </div>

                            {(leg.distanceMeters >= 80 || leg.liveNote || (leg.steps && leg.steps.length > 0)) && (
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-neutral-500">
                                {leg.distanceMeters >= 80 && (
                                  <span>{formatDistanceCompact(leg.distanceMeters)}</span>
                                )}
                                {leg.liveNote && (
                                  <span className="text-neutral-600">{leg.liveNote}</span>
                                )}
                                {leg.steps && leg.steps.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                                    className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-0.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                                  >
                                    Indicazioni ({leg.steps.length})
                                    {stopsExpanded ? (
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                )}
                              </div>
                            )}

                            {showWaitBanner && nextLeg && (
                              <div
                                className={`mt-1 rounded-xl border px-3 py-1.5 flex items-center justify-between gap-2 text-xs ${
                                  nextTransitSync && nextTransitSync.status !== 'safe'
                                    ? 'bg-amber-50/85 border-amber-200'
                                    : 'bg-neutral-50 border-neutral-200/90'
                                }`}
                              >
                                <span
                                  className={`truncate font-medium ${
                                    nextTransitSync && nextTransitSync.status !== 'safe'
                                      ? COINCIDENCE_TEXT_CLS[nextTransitSync.status]
                                      : 'text-neutral-700'
                                  }`}
                                >
                                  {nextTransitSync?.status === 'missed'
                                    ? `Coincidenza persa · ${nextDepStr ? `parte alle ${nextDepStr}` : ''}`
                                    : nextTransitSync && nextTransitSync.status !== 'safe'
                                      ? `Cambio stretto · Attesa ${waitMinsBeforeNext ?? 0} min${nextDepStr ? ` · parte alle ${nextDepStr}` : ''}`
                                      : `${isFirstLeg ? 'In fermata' : 'Cambio'} · ${
                                          waitMinsBeforeNext !== null && waitMinsBeforeNext > 0
                                            ? `attesa ${waitMinsBeforeNext} min`
                                            : 'pronto al via'
                                        }${nextDepStr ? ` · parte alle ${nextDepStr}` : ''}${
                                          nextLeg.platformLabel ? ` (${nextLeg.platformLabel})` : ''
                                        }`}
                                </span>
                                {waitMinsBeforeNext !== null && (
                                  <span
                                    className={`shrink-0 whitespace-nowrap tnum font-semibold ${
                                      nextTransitSync && nextTransitSync.status !== 'safe'
                                        ? COINCIDENCE_TEXT_CLS[nextTransitSync.status]
                                        : 'text-neutral-600'
                                    }`}
                                  >
                                    {waitMinsBeforeNext} min
                                  </span>
                                )}
                              </div>
                            )}

                            {stopsExpanded && leg.steps && leg.steps.length > 0 && (
                              <ul className="mt-1 space-y-1.5 rounded-xl bg-neutral-50 p-2.5 text-xs text-neutral-600">
                                {leg.steps.slice(0, 12).map((step, sIdx) => (
                                  <li key={`step-${sIdx}`} className="flex justify-between gap-2">
                                    <span>{step.instruction}</span>
                                    {step.distanceMeters > 0 && (
                                      <span className="shrink-0 tnum text-neutral-400">
                                        {formatDistanceCompact(step.distanceMeters)}
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      );
                    }

                    const railColor = leg.mode === 'transit' ? vis.lineBg : '#2563EB';
                    const prevDirectLeg = idx > 0 ? detailOption.legs[idx - 1] : null;
                    const directWaitMin =
                      prevDirectLeg?.mode === 'transit' && leg.mode === 'transit' && leg.departureMs && prevDirectLeg.arrivalMs
                        ? Math.max(0, Math.round((leg.departureMs - prevDirectLeg.arrivalMs) / 60_000))
                        : null;
                    const middleStops =
                      leg.intermediateStops && leg.intermediateStops.length > 2
                        ? leg.intermediateStops.slice(1, -1)
                        : [];

                    return (
                      <div key={legKey} className="space-y-2">
                        {prevDirectLeg?.mode === 'transit' && leg.mode === 'transit' && (transferSync || directWaitMin !== null) && (
                          <div
                            className={`rounded-xl border px-3 py-1.5 flex items-center justify-between gap-2 text-xs ${
                              transferSync && transferSync.status !== 'safe'
                                ? 'bg-amber-50/80 border-amber-200'
                                : 'bg-neutral-50 border-neutral-200/90'
                            }`}
                          >
                            <span
                              className={`font-medium truncate ${
                                transferSync && transferSync.status !== 'safe'
                                  ? COINCIDENCE_TEXT_CLS[transferSync.status]
                                  : 'text-neutral-700'
                              }`}
                            >
                              {transferSync && transferSync.status !== 'safe'
                                ? `Cambio stretto a ${transferSync.stopName}${rtaStr ? ` · parte alle ${rtaStr}` : ''}`
                                : `Cambio a ${leg.fromName} · attesa ${directWaitMin ?? Math.round((transferSync?.liveMarginSec ?? 0) / 60)} min${rtaStr ? ` · parte alle ${rtaStr}` : ''}`}
                            </span>
                            <span
                              className={`shrink-0 whitespace-nowrap tnum font-semibold ${
                                transferSync && transferSync.status !== 'safe'
                                  ? COINCIDENCE_TEXT_CLS[transferSync.status]
                                  : 'text-neutral-600'
                              }`}
                            >
                              {directWaitMin ?? Math.round((transferSync?.liveMarginSec ?? 0) / 60)} min
                            </span>
                          </div>
                        )}

                        <div
                          className="relative ml-2 border-l-[3px] pl-4 space-y-2 py-0.5"
                          style={{ borderColor: railColor }}
                        >
                          {/* Boarding Stop Dot */}
                          <span
                            className="absolute -left-[7px] top-1.5 h-3 w-3 rounded-full border-2 bg-white"
                            style={{ borderColor: railColor }}
                          />

                          {/* Boarding Row: Operator + Line + Destination + Departure Clock */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {vis.logo ? (
                                  <OperatorBadge info={vis.logo} size="xs" />
                                ) : leg.mode === 'car' ? (
                                  <Car className="h-4 w-4 text-[#1D4ED8]" />
                                ) : leg.mode === 'bike' ? (
                                  <Bike className="h-4 w-4 text-[#15803D]" />
                                ) : leg.mode === 'micromobility' ? (
                                  <Zap className="h-4 w-4 text-[#15803D]" />
                                ) : leg.mode === 'flight' ? (
                                  <Plane className="h-4 w-4 text-[#BE123C]" />
                                ) : leg.vehicleType ? (
                                  <VehicleGlyph type={leg.vehicleType} className="h-4 w-4" />
                                ) : null}

                                {leg.mode === 'transit' ? (
                                  <span
                                    className="inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-xs font-bold leading-none"
                                    style={{ backgroundColor: vis.lineBg, color: vis.lineFg }}
                                  >
                                    {vis.lineCode}
                                  </span>
                                ) : (
                                  <span className="text-[13px] font-semibold text-neutral-900">
                                    {leg.mode === 'car'
                                      ? 'Auto'
                                      : leg.mode === 'bike'
                                        ? 'Bici'
                                        : leg.mode === 'micromobility'
                                          ? leg.operator || 'Sharing'
                                          : `Volo ${leg.line || ''}`}
                                  </span>
                                )}

                                <span className="truncate text-[14px] font-semibold text-neutral-900">
                                  {leg.headsign || leg.toName}
                                </span>

                                {leg.platformLabel && (
                                  <span className="shrink-0 tnum rounded-md border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-xs font-medium text-neutral-700">
                                    {leg.platformLabel}
                                  </span>
                                )}
                              </div>

                              <div className="text-[13px] font-medium text-neutral-700">
                                {leg.fromName}
                              </div>
                            </div>

                            <div className="shrink-0 text-right tnum">
                              <div className="flex items-center justify-end gap-1.5 text-[14px]">
                                {showMinCountdown && (
                                  <span className="rounded-md bg-[#EFF6FF] px-1.5 py-0.5 text-xs font-semibold text-[#1D4ED8]">
                                    {liveCountdown}
                                  </span>
                                )}
                                {hasTimeShift && (
                                  <span className="line-through text-neutral-400 text-[13px]">{etaStr}</span>
                                )}
                                {rtaStr && (
                                  <span
                                    className={`font-semibold ${
                                      delayBadge?.tone === 'late' || delayBadge?.tone === 'cancelled'
                                        ? 'text-[#DC2626]'
                                        : delayBadge?.tone === 'early'
                                          ? 'text-[#7E22CE]'
                                          : 'text-neutral-900'
                                    }`}
                                  >
                                    {rtaStr}
                                  </span>
                                )}
                              </div>
                              {delayBadge && delayBadge.tone !== 'ontime' && (
                                <div
                                  className={`text-xs font-medium ${
                                    delayBadge.tone === 'late' || delayBadge.tone === 'cancelled'
                                      ? 'text-[#DC2626]'
                                      : 'text-[#7E22CE]'
                                  }`}
                                >
                                  {delayBadge.label}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Ride Duration & Progressive Disclosure Action Pills */}
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
                            <span className="font-medium text-neutral-600">
                              {formatDurationCompact(leg.durationSec)}
                            </span>

                            {middleStops.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                                className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-0.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                              >
                                {middleStops.length} {middleStops.length === 1 ? 'fermata' : 'fermate'}
                                {stopsExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}

                            {leg.steps && leg.steps.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                                className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-0.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                              >
                                Indicazioni ({leg.steps.length})
                                {stopsExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}

                            {leg.vehicleId && (
                              <button
                                type="button"
                                onClick={() => onSelectVehicle(leg.vehicleId!)}
                                className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-[#15803D] hover:bg-emerald-100 cursor-pointer"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-[#15803D]" />
                                Segui live
                              </button>
                            )}

                            {leg.mode === 'transit' && leg.source && leg.line && onOpenLineTimetable && (
                              <button
                                type="button"
                                onClick={() => onOpenLineTimetable(leg.source!, leg.line!)}
                                className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                              >
                                <CalendarClock className="h-3.5 w-3.5" />
                                Orari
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
                                className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-0.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 cursor-pointer"
                              >
                                <Bell className="h-3.5 w-3.5" />
                                Avvisa
                              </button>
                            )}
                          </div>

                          {showExtraNote && (
                            <div className="text-xs text-neutral-500">{leg.liveNote}</div>
                          )}

                          {stopsExpanded && middleStops.length > 0 && (
                            <ul className="space-y-1.5 py-1 text-[13px] text-neutral-600">
                              {middleStops.map((st, sIdx) => (
                                <li key={`${st.name}-${sIdx}`} className="flex items-center gap-2 truncate">
                                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-300" />
                                  <span className="truncate">{st.name}</span>
                                </li>
                              ))}
                            </ul>
                          )}

                          {stopsExpanded && leg.steps && leg.steps.length > 0 && (
                            <ul className="space-y-1.5 rounded-xl bg-neutral-50 p-2.5 text-xs text-neutral-600">
                              {leg.steps.slice(0, 12).map((step, sIdx) => (
                                <li key={`step-${sIdx}`} className="flex justify-between gap-2">
                                  <span>{step.instruction}</span>
                                  {step.distanceMeters > 0 && (
                                    <span className="shrink-0 tnum text-neutral-400">
                                      {formatDistanceCompact(step.distanceMeters)}
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}

                          {/* Alighting Stop Row + Bottom Ring Dot */}
                          <div className="relative flex items-center justify-between gap-2 pt-0.5 text-[13px]">
                            <span
                              className="absolute -left-[23px] top-1.5 h-3 w-3 rounded-full border-2 bg-white"
                              style={{ borderColor: railColor }}
                            />
                            <span className="truncate font-medium text-neutral-900">{leg.toName}</span>
                            {arrStr && <span className="shrink-0 tnum text-neutral-600">{arrStr}</span>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {detailOption.modeSummary === 'car_park' && detailOption.selectedParking && (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/75 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#15803D] animate-pulse" />
                        <span>Parcheggio Real-Time</span>
                      </div>
                      <div className="mt-1 truncate text-[15px] font-semibold text-neutral-900">
                        {detailOption.selectedParking.name}
                      </div>
                      <div className="mt-0.5 text-[13px] text-neutral-600">
                        +{Math.max(1, Math.round((detailOption.parkingSearchSec ?? 0) / 60))} min ricerca posto stimata
                        {(detailOption.selectedParking.freeSpots ?? 0) <= 10
                          ? ' (posti limitati)'
                          : ' (buona disponibilità)'}
                      </div>
                    </div>
                    <div className="shrink-0 text-right tnum">
                      <div className="text-lg font-bold text-[#15803D]">
                        {detailOption.selectedParking.freeSpots}
                      </div>
                      <div className="text-xs text-neutral-500">
                        {detailOption.selectedParking.totalSpots
                          ? `su ${detailOption.selectedParking.totalSpots} posti`
                          : 'posti liberi'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectParking(detailOption.selectedParking!)}
                    className="mt-3 w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-[13px] font-medium text-[#15803D] hover:bg-emerald-50 transition cursor-pointer"
                  >
                    Apri dettagli e tariffe parcheggio
                  </button>
                </div>
              )}

              {detailOption.parkingSuggestions && detailOption.parkingSuggestions.length > 0 && (
                <div className="rounded-2xl border border-neutral-200 bg-white p-4">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8]">
                    <SquareParking className="h-4 w-4" />
                    <span>Parcheggi vicino alla destinazione</span>
                  </div>
                  <div className="divide-y divide-neutral-100">
                    {detailOption.parkingSuggestions.map((pk) => (
                      <button
                        key={pk.id}
                        type="button"
                        onClick={() => onSelectParking(pk)}
                        className="flex w-full items-center justify-between gap-2 py-2 text-left text-[13px] hover:text-[#1D4ED8] cursor-pointer"
                      >
                        <span className="truncate font-medium text-neutral-900">{pk.name}</span>
                        <span className="shrink-0 tnum font-semibold text-[#15803D]">
                          {pk.freeSpots} liberi
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-3.5 space-y-2.5">
            {filteredAndSortedOptions.map((opt) => {
              const isSelected = activeOption?.id === opt.id;
              const walkMins =
                opt.walkingDistanceMeters && opt.walkingDistanceMeters >= 120
                  ? Math.max(1, Math.round(opt.walkingDistanceMeters / 72))
                  : 0;
              const originStopHint = opt.subtitle.split(' → ')[0]?.trim() || opt.subtitle;
              const showCriticalSync =
                opt.coincidenceSummary &&
                (opt.coincidenceSummary.status === 'at_risk' ||
                  opt.coincidenceSummary.status === 'missed' ||
                  opt.coincidenceSummary.status === 'rescued');

              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    onSelectOption(opt);
                    setDetailOptionId(opt.id);
                    setExpandedStopLeg(null);
                  }}
                  className={`w-full rounded-2xl border p-3.5 text-left transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                    isSelected
                      ? 'border-[#1D4ED8] bg-white shadow-sm ring-1 ring-[#1D4ED8]/20'
                      : 'border-neutral-200 bg-white hover:border-neutral-300'
                  }`}
                >
                  {/* Top Row: Badges + Large Duration */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">{renderJourneyChain(opt)}</div>
                    <div className="shrink-0 text-right tnum">
                      <div className="text-base font-semibold leading-tight text-neutral-900">
                        {formatDurationCompact(opt.totalDurationSec)}
                      </div>
                      <div className="mt-0.5 text-xs text-neutral-500">
                        {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)}
                      </div>
                    </div>
                  </div>

                  {/* Secondary Info Row */}
                  <div className="mt-2 flex items-center justify-between gap-2 text-[13px] text-neutral-500">
                    <span className="truncate">
                      {originStopHint}
                      {sortBy === 'cheapest' && typeof opt.estimatedCostEur === 'number'
                        ? opt.estimatedCostEur === 0
                          ? ' · Gratis'
                          : ` · ~${opt.estimatedCostEur.toFixed(2)} €`
                        : walkMins > 0
                          ? ` · ${walkMins} min a piedi`
                          : ''}
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-neutral-400" />
                  </div>

                  {opt.modeSummary === 'car_park' && opt.selectedParking && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/75 px-3 py-1.5 text-xs">
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-emerald-950">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#15803D] animate-pulse" />
                        <span className="truncate">{opt.selectedParking.name}</span>
                      </span>
                      <span className="shrink-0 tnum font-semibold text-[#15803D]">
                        {opt.selectedParking.freeSpots} posti · +{Math.max(1, Math.round((opt.parkingSearchSec ?? 0) / 60))}m ricerca
                      </span>
                    </div>
                  )}

                  {showCriticalSync && opt.coincidenceSummary && (
                    <div
                      className={`mt-2 flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium ${
                        COINCIDENCE_PANEL_CLS[opt.coincidenceSummary.status]
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{opt.coincidenceSummary.headline}</span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
