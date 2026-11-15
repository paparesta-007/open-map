import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeft,
  Bike,
  Car,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Footprints,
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
import { MetroLineBadge } from '../utils/metroIcons';
import { OperatorBadge, resolveTripLegVisual } from '../utils/operatorLogos';
import { formatClockTime, formatCompactMinutes, formatDelayBadge } from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { ResponsiveSheet, type SheetSnap } from './ResponsiveSheet';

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
  onLoadMorePlan?: (direction: 'earlier' | 'later', anchorMs: number) => Promise<string[]>;
  homePlace: TripPlannerPoint | null;
  workPlace: TripPlannerPoint | null;
  onSetHomePlace: (pt: TripPlannerPoint) => void;
  onSetWorkPlace: (pt: TripPlannerPoint) => void;
  recentTrips: RecentTripRecord[];
  onAddReminder: (rem: DepartureReminder) => void;
  onSelectParking: (parking: ParkingRecord) => void;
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

function toLocalDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

  if (vis.metroVisual) {
    return (
      <span key={key} className="inline-flex shrink-0 items-center gap-1">
        {vis.logo?.iconUrl && <OperatorBadge info={vis.logo} size="xs" />}
        <MetroLineBadge visual={vis.metroVisual} size="sm" />
      </span>
    );
  }

  return (
    <span key={key} className="inline-flex shrink-0 items-center gap-1">
      {vis.logo?.iconUrl ? (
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

const PLAN_SCHEDULED_CHUNK = 4;

const isScheduledMode = (modeSummary: TripOption['modeSummary']) =>
  modeSummary === 'transit' ||
  modeSummary === 'train' ||
  modeSummary === 'multimodal' ||
  modeSummary === 'flight';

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
  onLoadMorePlan,
  homePlace: _homePlace,
  workPlace: _workPlace,
  onSetHomePlace: _onSetHomePlace,
  onSetWorkPlace: _onSetWorkPlace,
  recentTrips,
  onAddReminder: _onAddReminder,
  onSelectParking,
  onShareTrip,
  viewportCenter,
  onClose,
}: TripPlannerPanelProps) {
  const [fromQuery, setFromQuery] = useState(from?.name ?? '');
  const [toQuery, setToQuery] = useState(to?.name ?? '');
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('half');
  const [activeField, setActiveField] = useState<'from' | 'to' | null>(null);
  const [suggestions, setSuggestions] = useState<AutocompleteCandidate[]>([]);
  const [timingMode, setTimingMode] = useState<TimingMode>('now');
  const [customDate, setCustomDate] = useState(() => toLocalDateInputValue(new Date()));
  const [customTime, setCustomTime] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [sortBy, setSortBy] = useState<SortBy>('fastest');
  const [detailOptionId, setDetailOptionId] = useState<string | null>(null);
  const [expandedStopLeg, setExpandedStopLeg] = useState<string | null>(null);
  const [locatingField, setLocatingField] = useState<'from' | 'to' | null>(null);
  const [visibleScheduledCount, setVisibleScheduledCount] = useState(PLAN_SCHEDULED_CHUNK);
  const [earlierLoadedIds, setEarlierLoadedIds] = useState<string[]>([]);
  const [loadingMoreDir, setLoadingMoreDir] = useState<'earlier' | 'later' | null>(null);

  useEffect(() => {
    setDetailOptionId(null);
    setExpandedStopLeg(null);
    setVisibleScheduledCount(PLAN_SCHEDULED_CHUNK);
    setEarlierLoadedIds([]);
  }, [from?.lat, from?.lon, to?.lat, to?.lon]);

  useEffect(() => {
    setVisibleScheduledCount(PLAN_SCHEDULED_CHUNK);
    setEarlierLoadedIds([]);
  }, [modeFilter, sortBy, timingMode, customDate, customTime]);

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
    const [yy, mo, dd] = customDate.split('-').map(Number);
    const d =
      Number.isFinite(yy) && Number.isFinite(mo) && Number.isFinite(dd)
        ? new Date(yy, mo - 1, dd, hh, mm, 0, 0)
        : new Date();
    if (!Number.isFinite(yy)) {
      d.setHours(hh, mm, 0, 0);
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
  }, [from?.lat, from?.lon, to?.lat, to?.lon, timingMode, customDate, customTime]);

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

    const earlierSet = new Set(earlierLoadedIds);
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
      const aEarlier = earlierSet.has(a.id) && isScheduledMode(a.modeSummary) ? 0 : 1;
      const bEarlier = earlierSet.has(b.id) && isScheduledMode(b.modeSummary) ? 0 : 1;
      if (aEarlier !== bEarlier) return aEarlier - bEarlier;
      if (aEarlier === 0 && bEarlier === 0) {
        return (a.departureMs ?? 0) - (b.departureMs ?? 0);
      }
      return a.totalDurationSec - b.totalDurationSec;
    });
  }, [planData?.options, modeFilter, sortBy, earlierLoadedIds]);

  const scheduledOptions = useMemo(
    () => filteredAndSortedOptions.filter((opt) => isScheduledMode(opt.modeSummary)),
    [filteredAndSortedOptions],
  );
  const instantOptions = useMemo(
    () => filteredAndSortedOptions.filter((opt) => !isScheduledMode(opt.modeSummary)),
    [filteredAndSortedOptions],
  );
  const displayedScheduledOptions = useMemo(
    () => scheduledOptions.slice(0, visibleScheduledCount),
    [scheduledOptions, visibleScheduledCount],
  );
  const displayedOptions = useMemo(
    () => [...displayedScheduledOptions, ...instantOptions],
    [displayedScheduledOptions, instantOptions],
  );

  const handleLoadEarlier = async () => {
    if (!onLoadMorePlan || loadingMoreDir) return;
    const depTimes = scheduledOptions
      .map((o) => o.departureMs)
      .filter((t): t is number => typeof t === 'number');
    const anchorMs = depTimes.length > 0 ? Math.min(...depTimes) : computeTargetMs();
    setLoadingMoreDir('earlier');
    try {
      const addedIds = await onLoadMorePlan('earlier', anchorMs);
      if (addedIds.length > 0) {
        setEarlierLoadedIds((prev) => [...addedIds, ...prev]);
        setVisibleScheduledCount((c) => c + addedIds.length);
      }
    } finally {
      setLoadingMoreDir(null);
    }
  };

  const handleLoadLater = async () => {
    if (visibleScheduledCount < scheduledOptions.length) {
      setVisibleScheduledCount((c) => c + PLAN_SCHEDULED_CHUNK);
      return;
    }
    if (!onLoadMorePlan || loadingMoreDir) return;
    const depTimes = scheduledOptions
      .map((o) => o.departureMs)
      .filter((t): t is number => typeof t === 'number');
    const anchorMs = depTimes.length > 0 ? Math.max(...depTimes) : computeTargetMs();
    setLoadingMoreDir('later');
    try {
      const addedIds = await onLoadMorePlan('later', anchorMs);
      setVisibleScheduledCount((c) => c + Math.max(PLAN_SCHEDULED_CHUNK, addedIds.length));
    } finally {
      setLoadingMoreDir(null);
    }
  };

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
    <ResponsiveSheet
      onClose={onClose}
      initialSnap="half"
      snap={sheetSnap}
      onSnapChange={setSheetSnap}
      forcedSnap={mapPickTarget ? 'peek' : null}
      ariaLabel="Pianifica percorso A->B"
    >
      {/* Apple Liquid Glass Header */}
      <div className="shrink-0 border-b border-black/[0.07] px-4 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[17px] font-semibold tracking-tight text-[#1D1D1F]">
              Percorso
            </h2>
            {from && to && timingMode === 'now' && planData?.computedAtMs && (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-[#15803D]"
                title={`Aggiornato alle ${formatClockTime(planData.computedAtMs)}`}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#15803D] animate-pulse" />
                Live
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {from && to && (
              <button
                type="button"
                onClick={() => onRunPlan(from, to, { mode: timingMode, targetMs: computeTargetMs() })}
                title="Ricalcola percorsi"
                aria-label="Ricalcola percorsi"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.05] text-[#636366] hover:bg-black/[0.09] hover:text-[#1D1D1F] cursor-pointer"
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
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.05] text-[#636366] hover:bg-black/[0.09] hover:text-[#1D1D1F] cursor-pointer"
              >
                <Share2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi pianificatore"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.05] text-[#636366] hover:bg-black/[0.09] hover:text-[#1D1D1F] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Connected A/B Well */}
        <div className="relative mt-2.5 flex items-center gap-2">
          <div className="flex-1 overflow-hidden rounded-2xl border border-black/[0.08] bg-white/75 divide-y divide-black/[0.06] focus-within:border-[#007AFF]/70 focus-within:bg-white transition">
            {/* Origin Row */}
            <div className="flex items-center">
              <span className="ml-3 h-2.5 w-2.5 shrink-0 rounded-full border-2 border-[#15803D] bg-white" />
              <input
                type="text"
                value={fromQuery}
                onFocus={() => {
                  setActiveField('from');
                  setSheetSnap('full');
                }}
                onChange={(e) => {
                  setFromQuery(e.target.value);
                  setActiveField('from');
                }}
                placeholder="Origine"
                className="w-full bg-transparent px-2.5 py-2.5 md:py-2 text-[15px] md:text-[13px] text-neutral-900 placeholder-neutral-400 outline-none"
              />
              <button
                type="button"
                onClick={() => handleUseMyLocation('from')}
                title="Usa la mia posizione"
                aria-label="Usa la mia posizione come origine"
                className={`mr-0.5 rounded-full p-1.5 text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 cursor-pointer transition ${
                  locatingField === 'from' ? 'animate-pulse text-[#007AFF]' : ''
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onRequestMapPick(mapPickTarget === 'from' ? null : 'from')}
                title="Scegli partenza sulla mappa"
                aria-label="Scegli partenza sulla mappa"
                className={`mr-1.5 rounded-full p-1.5 cursor-pointer transition ${
                  mapPickTarget === 'from'
                    ? 'bg-[#15803D] text-white'
                    : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Destination Row */}
            <div className="flex items-center">
              <span className="ml-3 h-2.5 w-2.5 shrink-0 rounded-full bg-[#DC2626]" />
              <input
                type="text"
                value={toQuery}
                onFocus={() => {
                  setActiveField('to');
                  setSheetSnap('full');
                }}
                onChange={(e) => {
                  setToQuery(e.target.value);
                  setActiveField('to');
                }}
                placeholder="Destinazione"
                className="w-full bg-transparent px-2.5 py-2.5 md:py-2 text-[15px] md:text-[13px] text-neutral-900 placeholder-neutral-400 outline-none"
              />
              <button
                type="button"
                onClick={() => handleUseMyLocation('to')}
                title="Usa la mia posizione"
                aria-label="Usa la mia posizione come destinazione"
                className={`mr-0.5 rounded-full p-1.5 text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 cursor-pointer transition ${
                  locatingField === 'to' ? 'animate-pulse text-[#007AFF]' : ''
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onRequestMapPick(mapPickTarget === 'to' ? null : 'to')}
                title="Scegli destinazione sulla mappa"
                aria-label="Scegli destinazione sulla mappa"
                className={`mr-1.5 rounded-full p-1.5 cursor-pointer transition ${
                  mapPickTarget === 'to'
                    ? 'bg-[#DC2626] text-white'
                    : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSwap}
            title="Inverti origine e destinazione"
            aria-label="Inverti origine e destinazione"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/[0.08] bg-white/75 text-neutral-600 hover:bg-white hover:text-neutral-900 transition cursor-pointer"
          >
            <ArrowDownUp className="h-4 w-4" />
          </button>

          {/* Autocomplete Dropdown */}
          {activeField && suggestions.length > 0 && (
            <div className="liquid-glass-sheet absolute left-0 right-0 top-full z-40 mt-1.5 max-h-64 overflow-y-auto drawer-scroll rounded-2xl border shadow-xl divide-y divide-black/[0.06]">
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
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-white/60 cursor-pointer"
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

        {/* Timing (Mode + Date + Time) Compact Row */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <select
            value={timingMode}
            onChange={(e) => {
              const next = e.target.value as TimingMode;
              if (next !== 'now' && timingMode === 'now') {
                const now = new Date();
                setCustomDate(toLocalDateInputValue(now));
                setCustomTime(
                  `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
                );
              }
              setTimingMode(next);
            }}
            aria-label="Modalità orario"
            className="rounded-full border border-black/[0.08] bg-white/80 px-2.5 py-1 text-xs font-medium text-[#1D1D1F] outline-none hover:bg-white cursor-pointer transition"
          >
            <option value="now">Parti ora</option>
            <option value="depart_at">Parti alle</option>
            <option value="arrive_by">Arriva entro</option>
          </select>

          {timingMode !== 'now' && (
            <>
              <input
                type="date"
                value={customDate}
                min={toLocalDateInputValue(new Date())}
                onChange={(e) => {
                  if (e.target.value) setCustomDate(e.target.value);
                }}
                aria-label="Data partenza o arrivo"
                className="tnum rounded-full border border-black/[0.08] bg-white/85 px-2.5 py-1 text-xs font-medium text-[#1D1D1F] outline-none hover:bg-white focus:border-[#007AFF] cursor-pointer transition"
              />
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                aria-label="Orario partenza o arrivo"
                className="tnum rounded-full border border-black/[0.08] bg-white/85 px-2.5 py-1 text-xs font-medium text-[#1D1D1F] outline-none hover:bg-white focus:border-[#007AFF] cursor-pointer transition"
              />
            </>
          )}
        </div>

        {/* Mode Filter & Sort Strip */}
        {planData && planData.options.length > 0 && (
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-black/[0.06] pt-2">
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {availableModes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setModeFilter(m.id);
                    setDetailOptionId(null);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium cursor-pointer transition ${
                    modeFilter === m.id
                      ? 'bg-[#1D1D1F] text-white shadow-2xs'
                      : 'border border-black/[0.06] bg-white/60 text-neutral-700 hover:bg-white hover:text-[#1D1D1F]'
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
              className="shrink-0 rounded-full border border-black/[0.08] bg-white/80 px-2.5 py-1 text-xs font-medium text-[#1D1D1F] outline-none hover:bg-white cursor-pointer transition"
            >
              <option value="fastest">Veloci</option>
              <option value="cheapest">Economici</option>
              <option value="fewest_transfers">Meno cambi</option>
              <option value="greenest">Eco</option>
            </select>
          </div>
        )}
      </div>

      {/* Scrollable Apple Cards Body — Uniform Liquid Glass Surface */}
      <div className="flex-1 min-h-0 overflow-y-auto drawer-scroll">
        {!from || !to ? (
          <div className="p-5 space-y-4">
            <p className="liquid-glass-card rounded-2xl border-dashed p-4 text-center text-[13.5px] leading-relaxed text-[#636366]">
              Inserisci partenza e destinazione, oppure usa l&apos;icona segnaposto per selezionare un punto sulla mappa.
            </p>

            {recentTrips.length > 0 && (
              <div className="liquid-glass-card rounded-2xl p-4">
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-[#636366]">
                  Recenti
                </h3>
                <div className="divide-y divide-black/[0.06]">
                  {recentTrips.map((rt, idx) => (
                    <button
                      key={`rt-${idx}-${rt.savedAt}`}
                      type="button"
                      onClick={() => {
                        onChangeFrom(rt.from);
                        onChangeTo(rt.to);
                      }}
                      className="flex w-full items-center justify-between gap-3 py-3 text-left text-[13.5px] leading-snug hover:text-[#007AFF] cursor-pointer"
                    >
                      <span className="truncate font-medium text-[#1D1D1F]">
                        {rt.from.name || 'Origine'} → {rt.to.name || 'Destinazione'}
                      </span>
                      <Navigation className="h-4 w-4 shrink-0 text-[#636366]" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : loading ? (
          <div className="px-5 py-12 text-center text-sm text-[#636366] animate-pulse">
            Calcolo percorsi multimodali...
          </div>
        ) : filteredAndSortedOptions.length === 0 ? (
          <div className="liquid-glass-card m-4 rounded-2xl p-5 text-center text-[13.5px] leading-relaxed text-[#636366]">
            Nessun percorso trovato con questo filtro.{' '}
            <button
              type="button"
              onClick={() => setModeFilter('all')}
              className="font-semibold text-[#007AFF] underline cursor-pointer"
            >
              Mostra tutte le modalità
            </button>
          </div>
        ) : detailOption ? (
          <div className="pb-6">
            {/* Sticky Comparison Bar + Back */}
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-black/[0.07] bg-white/85 backdrop-blur-xl px-4 py-2.5">
              <button
                type="button"
                onClick={() => setDetailOptionId(null)}
                className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/80 px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] hover:bg-white cursor-pointer"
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
                      className={`tnum min-h-[34px] shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                        active
                          ? 'bg-[#007AFF] text-white shadow-xs'
                          : 'border border-black/[0.08] bg-white/75 text-[#636366] hover:text-[#1D1D1F]'
                      }`}
                    >
                      {formatDurationCompact(opt.totalDurationSec)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="px-4 pt-4 space-y-4">
              {/* Summary Header (No heavy box) */}
              <div className="liquid-glass-card rounded-2xl p-4 space-y-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="tnum text-[22px] font-semibold tracking-tight text-[#1D1D1F]">
                    {formatDurationCompact(detailOption.totalDurationSec)}
                  </span>
                  <span className="tnum text-[13px] font-medium text-[#636366]">
                    {formatClockTime(detailOption.departureMs)} – {formatClockTime(detailOption.arrivalMs)}
                  </span>
                </div>

                <div>{renderJourneyChain(detailOption)}</div>

                {detailOption.coincidenceSummary && detailOption.coincidenceSummary.status !== 'safe' && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-snug font-medium ${
                      COINCIDENCE_PANEL_CLS[detailOption.coincidenceSummary.status]
                    }`}
                  >
                    {detailOption.coincidenceSummary.headline}
                  </div>
                )}
              </div>

              {/* Apple-Style Vertical Rail Roadmap — Spacious & Breathable */}
              <div className="space-y-3.5 px-1">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#636366]">
                  Percorso e indicazioni
                </div>

                <div className="space-y-4">
                  {detailOption.legs.map((leg: TripLeg, idx: number) => {
                    const vis = resolveTripLegVisual(leg);
                    const legKey = `${detailOption.id}-leg-${idx}`;
                    const stopsExpanded = expandedStopLeg === legKey;
                    const delayBadge =
                      leg.mode === 'transit'
                        ? formatDelayBadge(leg.boardingDeltaSec ?? leg.delaySec)
                        : null;
                    const rtaStr = formatClockTime(leg.departureMs);
                    const liveCountdown =
                      leg.mode === 'transit' ? formatCompactMinutes(leg.departureMs) : null;
                    const minsUntilDep =
                      leg.mode === 'transit' && leg.departureMs
                        ? Math.round((leg.departureMs - Date.now()) / 60_000)
                        : null;
                    const showMinCountdown = Boolean(
                      liveCountdown &&
                        !liveCountdown.includes(':') &&
                        minsUntilDep !== null &&
                        minsUntilDep >= 0 &&
                        minsUntilDep <= 15 &&
                        (!delayBadge || delayBadge.tone === 'ontime'),
                    );
                    const arrStr = formatClockTime(leg.arrivalMs);
                    const showExtraNote =
                      leg.mode !== 'walk' &&
                      Boolean(leg.liveNote) &&
                      (!delayBadge ||
                        !/^(ritardo|anticipo|in orario|soppress|live|incluso)/i.test(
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
                      const depStr = formatClockTime(leg.departureMs);
                      const isFirstLeg = idx === 0;
                      const isLastLeg = idx === detailOption.legs.length - 1;
                      const nextLeg = !isLastLeg ? detailOption.legs[idx + 1] : null;
                      const prevLeg = idx > 0 ? detailOption.legs[idx - 1] : null;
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
                      const isTightTransfer = Boolean(
                        nextTransitSync &&
                          (nextTransitSync.status === 'at_risk' ||
                            nextTransitSync.status === 'tight' ||
                            nextTransitSync.status === 'missed') &&
                          (waitMinsBeforeNext === null || waitMinsBeforeNext < 10),
                      );
                      const showWaitInfo =
                        nextLeg?.mode === 'transit' &&
                        (isTightTransfer ||
                          (prevLeg?.mode === 'transit' &&
                            waitMinsBeforeNext !== null &&
                            waitMinsBeforeNext >= 2));

                      return (
                        <div key={legKey} className="ml-2 border-l-2 border-dashed border-neutral-300/80 pl-4 py-1 space-y-2">
                          <div className="flex items-center justify-between gap-3 text-[13px] text-neutral-600">
                            <div className="flex min-w-0 items-center gap-2">
                              <Footprints className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                              <span className="truncate">
                                <span className="font-medium text-neutral-800">
                                  {walkMins} min a piedi
                                </span>
                                {leg.distanceMeters >= 80 && (
                                  <span className="text-neutral-500">
                                    {' · '}
                                    {formatDistanceCompact(leg.distanceMeters)}
                                  </span>
                                )}
                                {isLastLeg && (
                                  <span className="font-medium text-neutral-900">
                                    {' → '}
                                    {leg.toName === 'Destinazione' ? 'Destinazione' : leg.toName}
                                  </span>
                                )}
                                {isFirstLeg && !nextLeg && (
                                  <span className="font-medium text-neutral-900">
                                    {' → '}
                                    {leg.toName}
                                  </span>
                                )}
                              </span>
                            </div>
                            {isFirstLeg && depStr && isLastLeg && arrStr ? (
                              <span className="shrink-0 tnum text-[13px] font-semibold text-neutral-900">
                                {depStr} → {arrStr}
                              </span>
                            ) : isFirstLeg && depStr ? (
                              <span className="shrink-0 tnum text-[12.5px] font-semibold text-[#007AFF]">
                                Parti alle {depStr}
                              </span>
                            ) : isLastLeg && arrStr ? (
                              <span className="shrink-0 tnum text-[13px] font-semibold text-neutral-900">
                                {arrStr}
                              </span>
                            ) : null}
                          </div>

                          <button
                            type="button"
                            onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#007AFF] hover:underline cursor-pointer"
                          >
                            {stopsExpanded
                              ? 'Nascondi indicazioni'
                              : leg.steps && leg.steps.length > 0
                                ? `Indicazioni (${leg.steps.length})`
                                : 'Indicazioni a piedi'}
                            {stopsExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>

                          {showWaitInfo && nextLeg && (
                            isTightTransfer ? (
                              <div className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200/90 bg-amber-50/85 px-2.5 py-1 text-xs font-medium text-amber-900">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                                <span>
                                  {nextTransitSync?.status === 'missed'
                                    ? 'Coincidenza persa'
                                    : `Cambio stretto · ${waitMinsBeforeNext ?? 0} min`}
                                </span>
                              </div>
                            ) : (
                              <div className="text-xs text-neutral-500">
                                Attesa {waitMinsBeforeNext} min alla fermata
                              </div>
                            )
                          )}

                          {stopsExpanded && (
                            <ul className="space-y-2 rounded-2xl border border-black/[0.07] bg-white/55 p-3 text-[12.5px] leading-relaxed text-neutral-700">
                              {leg.steps && leg.steps.length > 0 ? (
                                leg.steps.slice(0, 12).map((step, sIdx) => (
                                  <li key={`step-${sIdx}`} className="flex items-start justify-between gap-3">
                                    <span className="leading-relaxed">{step.instruction}</span>
                                    {step.distanceMeters > 0 && (
                                      <span className="shrink-0 tnum pt-0.5 text-xs text-neutral-500">
                                        {formatDistanceCompact(step.distanceMeters)}
                                      </span>
                                    )}
                                  </li>
                                ))
                              ) : (
                                <li className="flex items-start justify-between gap-3">
                                  <span className="leading-relaxed">
                                    Verso <span className="font-medium text-neutral-900">{leg.toName}</span> ({Math.max(1, Math.round(leg.durationSec / 60))} min)
                                  </span>
                                  {leg.distanceMeters > 0 && (
                                    <span className="shrink-0 tnum pt-0.5 text-xs text-neutral-500">
                                      {formatDistanceCompact(leg.distanceMeters)}
                                    </span>
                                  )}
                                </li>
                              )}
                            </ul>
                          )}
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
                    const compactDelayText =
                      delayBadge && delayBadge.tone !== 'ontime'
                        ? delayBadge.label.replace(/\s*ritardo$/i, '').replace(/\s*anticipo$/i, '')
                        : null;

                    return (
                      <div key={legKey} className="space-y-2.5">
                        {prevDirectLeg?.mode === 'transit' && leg.mode === 'transit' && (transferSync || (directWaitMin !== null && directWaitMin >= 1)) && (
                          transferSync &&
                          (transferSync.status === 'at_risk' ||
                            transferSync.status === 'tight' ||
                            transferSync.status === 'missed') &&
                          (directWaitMin === null || directWaitMin < 10) ? (
                            <div className="ml-2 inline-flex items-center gap-1.5 rounded-xl border border-amber-200/90 bg-amber-50/85 px-2.5 py-1 text-xs font-medium text-amber-900">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                              <span>
                                Cambio stretto · {directWaitMin ?? Math.round(transferSync.liveMarginSec / 60)} min
                              </span>
                            </div>
                          ) : (
                            <div className="ml-6 text-xs text-neutral-500">
                              Cambio rapido · attesa {directWaitMin ?? Math.round((transferSync?.liveMarginSec ?? 0) / 60)} min
                            </div>
                          )
                        )}

                        <div
                          className="relative ml-2 border-l-[3px] pl-4 space-y-2.5 py-0.5"
                          style={{ borderColor: railColor }}
                        >
                          {/* Top Dot */}
                          <span
                            className="absolute -left-[7px] top-1.5 h-3 w-3 rounded-full border-2 bg-white shadow-xs"
                            style={{ borderColor: railColor }}
                          />

                          {/* Level 1: Boarding Stop + Primary Departure Clock */}
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="text-[14.5px] font-semibold leading-snug text-neutral-900">
                              {leg.fromName}
                            </span>

                            <div className="shrink-0 flex items-baseline gap-1.5 tnum">
                              {showMinCountdown && (
                                <span className="rounded-md bg-[#007AFF]/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#0066CC]">
                                  tra {liveCountdown}
                                </span>
                              )}
                              {compactDelayText && (
                                <span
                                  className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                                    delayBadge?.tone === 'late' || delayBadge?.tone === 'cancelled'
                                      ? 'bg-red-500/10 text-[#DC2626]'
                                      : 'bg-purple-500/10 text-[#7E22CE]'
                                  }`}
                                >
                                  {compactDelayText}
                                </span>
                              )}
                              {rtaStr && (
                                <span
                                  className={`text-[14.5px] font-semibold ${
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
                          </div>

                          {/* Level 2: Line Badge + Direction (Subordinate) */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-neutral-600">
                            {vis.logo?.iconUrl ? (
                              <OperatorBadge info={vis.logo} size="xs" />
                            ) : leg.mode === 'car' ? (
                              <Car className="h-3.5 w-3.5 text-[#1D4ED8]" />
                            ) : leg.mode === 'bike' ? (
                              <Bike className="h-3.5 w-3.5 text-[#15803D]" />
                            ) : leg.mode === 'micromobility' ? (
                              <Zap className="h-3.5 w-3.5 text-[#15803D]" />
                            ) : leg.mode === 'flight' ? (
                              <Plane className="h-3.5 w-3.5 text-[#BE123C]" />
                            ) : leg.vehicleType ? (
                              <VehicleGlyph type={leg.vehicleType} className="h-3.5 w-3.5" />
                            ) : null}

                            {leg.mode === 'transit' ? (
                              vis.metroVisual ? (
                                <MetroLineBadge visual={vis.metroVisual} size="sm" />
                              ) : (
                                <span
                                  className="inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[11.5px] font-bold leading-none"
                                  style={{ backgroundColor: vis.lineBg, color: vis.lineFg }}
                                >
                                  {vis.lineCode}
                                </span>
                              )
                            ) : (
                              <span className="font-semibold text-neutral-800">
                                {leg.mode === 'car'
                                  ? 'Auto'
                                  : leg.mode === 'bike'
                                    ? 'Bici'
                                    : leg.mode === 'micromobility'
                                      ? leg.operator || 'Sharing'
                                      : `Volo ${leg.line || ''}`}
                              </span>
                            )}

                            <span className="truncate font-medium text-neutral-600">
                              → {leg.headsign || leg.toName}
                            </span>

                            {leg.platformLabel && (
                              <span className="shrink-0 tnum rounded-md bg-black/[0.05] px-1.5 py-0.5 text-[11px] font-medium text-neutral-700">
                                {leg.platformLabel}
                              </span>
                            )}
                          </div>

                          {/* Level 3: Compact Metadata & Expandable Stops / Steps */}
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-neutral-500">
                            <span>{formatDurationCompact(leg.durationSec)}</span>

                            {middleStops.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setExpandedStopLeg(stopsExpanded ? null : legKey)}
                                className="inline-flex items-center gap-1 font-medium text-neutral-700 hover:text-neutral-900 cursor-pointer"
                              >
                                · {middleStops.length} {middleStops.length === 1 ? 'fermata' : 'fermate'}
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
                                className="inline-flex items-center gap-1 font-medium text-[#007AFF] hover:underline cursor-pointer"
                              >
                                · Indicazioni ({leg.steps.length})
                                {stopsExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>

                          {showExtraNote && (
                            <div className="text-xs leading-relaxed text-neutral-500">{leg.liveNote}</div>
                          )}

                          {stopsExpanded && middleStops.length > 0 && (
                            <ul className="space-y-1.5 py-1 text-[12.5px] leading-snug text-neutral-600">
                              {middleStops.map((st, sIdx) => (
                                <li key={`${st.name}-${sIdx}`} className="flex items-center gap-2">
                                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-400/80" />
                                  <span className="leading-snug">{st.name}</span>
                                </li>
                              ))}
                            </ul>
                          )}

                          {stopsExpanded && (
                            <ul className="space-y-2 rounded-2xl border border-black/[0.07] bg-white/55 p-3 text-[12.5px] leading-relaxed text-neutral-700">
                              {leg.steps && leg.steps.length > 0 ? (
                                leg.steps.slice(0, 12).map((step, sIdx) => (
                                  <li key={`step-${sIdx}`} className="flex items-start justify-between gap-3">
                                    <span className="leading-relaxed">{step.instruction}</span>
                                    {step.distanceMeters > 0 && (
                                      <span className="shrink-0 tnum pt-0.5 text-xs text-neutral-500">
                                        {formatDistanceCompact(step.distanceMeters)}
                                      </span>
                                    )}
                                  </li>
                                ))
                              ) : (
                                <li className="flex items-start justify-between gap-3">
                                  <span className="leading-relaxed">
                                    Verso <span className="font-medium text-neutral-900">{leg.toName}</span> ({Math.max(1, Math.round(leg.durationSec / 60))} min)
                                  </span>
                                  {leg.distanceMeters > 0 && (
                                    <span className="shrink-0 tnum pt-0.5 text-xs text-neutral-500">
                                      {formatDistanceCompact(leg.distanceMeters)}
                                    </span>
                                  )}
                                </li>
                              )}
                            </ul>
                          )}

                          {/* Level 4: Alighting Stop Row + Bottom Ring Dot */}
                          <div className="relative flex items-baseline justify-between gap-3 pt-1">
                            <span
                              className="absolute -left-[23px] top-2.5 h-3 w-3 rounded-full border-2 bg-white shadow-xs"
                              style={{ borderColor: railColor }}
                            />
                            <span className="text-[14px] font-semibold leading-snug text-neutral-900">
                              {leg.toName}
                            </span>
                            {arrStr && (
                              <span className="shrink-0 tnum text-[13.5px] font-medium text-neutral-600">
                                {arrStr}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {detailOption.modeSummary === 'car_park' && detailOption.selectedParking && (
                <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/75 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#15803D] animate-pulse" />
                        <span>Parcheggio Real-Time</span>
                      </div>
                      <div className="text-[15px] font-semibold leading-snug text-neutral-900">
                        {detailOption.selectedParking.name}
                      </div>
                      <div className="text-[13px] leading-snug text-neutral-600">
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
                    className="w-full min-h-[40px] rounded-xl border border-emerald-200/80 bg-white/80 px-3.5 py-2 text-[13px] font-medium text-[#15803D] hover:bg-white transition cursor-pointer"
                  >
                    Apri dettagli e tariffe parcheggio
                  </button>
                </div>
              )}

              {detailOption.parkingSuggestions && detailOption.parkingSuggestions.length > 0 && (
                <div className="liquid-glass-card rounded-2xl p-4">
                  <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[#007AFF]">
                    <SquareParking className="h-4 w-4" />
                    <span>Parcheggi vicino alla destinazione</span>
                  </div>
                  <div className="divide-y divide-black/[0.06]">
                    {detailOption.parkingSuggestions.map((pk) => (
                      <button
                        key={pk.id}
                        type="button"
                        onClick={() => onSelectParking(pk)}
                        className="flex w-full min-h-[40px] items-center justify-between gap-3 py-2 text-left text-[13px] hover:text-[#007AFF] cursor-pointer"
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
          <div className="p-3.5 sm:p-4 space-y-2.5">
            {scheduledOptions.length > 0 && onLoadMorePlan && (
              <div className="flex items-center justify-center">
                <button
                  type="button"
                  disabled={loadingMoreDir !== null}
                  onClick={() => void handleLoadEarlier()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/80 px-3.5 py-1.5 text-xs font-semibold text-neutral-700 transition hover:bg-white hover:text-neutral-900 disabled:opacity-50 cursor-pointer"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  {loadingMoreDir === 'earlier' ? 'Caricamento...' : 'Mostra 4 prima'}
                </button>
              </div>
            )}

            {displayedOptions.map((opt) => {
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
                  className={`w-full rounded-2xl border p-4 text-left transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
                    isSelected
                      ? 'border-[#007AFF]/60 bg-white/85 shadow-sm ring-1 ring-[#007AFF]/25'
                      : 'liquid-glass-card hover:bg-white/80'
                  }`}
                >
                  {/* Top Row: Badges + Large Duration */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">{renderJourneyChain(opt)}</div>
                    <div className="shrink-0 text-right tnum">
                      <div className="text-base font-semibold leading-tight text-neutral-900">
                        {formatDurationCompact(opt.totalDurationSec)}
                      </div>
                      <div className="mt-1 text-xs text-neutral-500">
                        {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)}
                      </div>
                    </div>
                  </div>

                  {/* Secondary Info Row */}
                  <div className="mt-2.5 flex items-center justify-between gap-2 text-[13px] leading-snug text-neutral-600">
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
                    <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/75 px-3 py-2 text-xs">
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
                      className={`mt-2.5 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium leading-snug ${
                        COINCIDENCE_PANEL_CLS[opt.coincidenceSummary.status]
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="leading-snug">{opt.coincidenceSummary.headline}</span>
                    </div>
                  )}
                </button>
              );
            })}

            {scheduledOptions.length > 0 && (onLoadMorePlan || visibleScheduledCount < scheduledOptions.length) && (
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={loadingMoreDir !== null}
                  onClick={() => void handleLoadLater()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/85 px-4 py-1.5 text-xs font-semibold text-neutral-800 transition hover:bg-white disabled:opacity-50 cursor-pointer"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                  {loadingMoreDir === 'later' ? 'Caricamento...' : 'Mostra 4 dopo'}
                </button>
                {visibleScheduledCount > PLAN_SCHEDULED_CHUNK && (
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleScheduledCount((c) => Math.max(PLAN_SCHEDULED_CHUNK, c - PLAN_SCHEDULED_CHUNK))
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white/60 px-3 py-1.5 text-xs font-medium text-neutral-600 transition hover:bg-white hover:text-neutral-900 cursor-pointer"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                    Mostra meno
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </ResponsiveSheet>
  );
}
