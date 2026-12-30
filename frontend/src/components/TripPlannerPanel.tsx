import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeft,
  Bike,
  Bus,
  Car,
  Check,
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
  Ship,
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
  TripModeFilter,
  TripOption,
  TripPlanResponse,
  TripPlannerPoint,
  TripSafetyLevel,
  TripSortMode,
  UnifiedSearchResponse,
} from '../types';
import { MetroLineBadge } from '../utils/metroIcons';
import { OperatorBadge, resolveTripLegVisual } from '../utils/operatorLogos';
import {
  isDuplicateStationPlace,
  scoreUnifiedSearchCandidate,
} from '../../../shared/utils/searchRanking';
import {
  formatClockTime,
  formatCompactMinutes,
  formatDelayBadge,
} from '../utils/routeFormatting';
import {
  isValidLocalDateString,
  isValidLocalTimeString,
  parseCoordPair,
  toLocalDateInputValue,
  toLocalTimeInputValue,
  type TimingMode,
} from '../utils/urlRouting';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { PlatformBadge } from './PlatformBadge';
import { ResponsiveSheet, type SheetSnap } from './ResponsiveSheet';
import { TripJourneyView } from './TripJourneyView';

type ModeFilter = TripModeFilter;
type SortBy = TripSortMode;

const SAFETY_PILL_CLS: Record<TripSafetyLevel, string> = {
  assured: 'border-emerald-200/80 bg-emerald-50/85 text-emerald-800',
  tight: 'border-amber-200/80 bg-amber-50/90 text-amber-800',
  at_risk: 'border-red-200/80 bg-red-50/90 text-red-700',
  missed: 'border-red-200/80 bg-red-50/90 text-red-700',
};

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
  restoreDetailOptionId?: string | null;
  onSelectOption: (option: TripOption | null) => void;
  onRunPlan: (
    from: TripPlannerPoint,
    to: TripPlannerPoint,
    timing: {
      mode: TimingMode;
      targetMs: number;
      silent?: boolean;
      sort?: TripSortMode;
      modeFilter?: TripModeFilter;
    },
  ) => void;
  onInspectLegVehicle?: (leg: TripLeg) => void;
  onLoadMorePlan?: (direction: 'earlier' | 'later', anchorMs: number) => Promise<string[]>;
  homePlace: TripPlannerPoint | null;
  workPlace: TripPlannerPoint | null;
  onSetHomePlace: (pt: TripPlannerPoint) => void;
  onSetWorkPlace: (pt: TripPlannerPoint) => void;
  recentTrips: RecentTripRecord[];
  onAddReminder: (rem: DepartureReminder) => void;
  onSelectParking: (parking: ParkingRecord) => void;
  onShareTrip?: (timing: { mode: TimingMode; date: string; time: string }) => void;
  initialTimingMode?: TimingMode;
  initialCustomDate?: string;
  initialCustomTime?: string;
  initialModeFilter?: ModeFilter;
  initialSortBy?: SortBy;
  onTimingChange?: (timing: { mode: TimingMode; date: string; time: string }) => void;
  onFilterSortChange?: (opts: { modeFilter: ModeFilter; sortBy: SortBy }) => void;
  viewportCenter?: { lat: number; lon: number };
  onClose: () => void;
}

type AutocompleteKind = 'station' | 'bus' | 'tram' | 'metro' | 'ship' | 'parking' | 'place';

interface AutocompleteCandidate {
  id: string;
  label: string;
  sub: string;
  point: TripPlannerPoint;
  badge: string;
  kind: AutocompleteKind;
}

function renderAutocompleteIcon(kind: AutocompleteKind) {
  switch (kind) {
    case 'station':
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#007AFF]/10 text-[#007AFF]">
          <TrainFront className="h-4 w-4" />
        </span>
      );
    case 'metro':
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-red-500/10 text-[#DC2626]">
          <TrainFront className="h-4 w-4" />
        </span>
      );
    case 'tram':
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-[#B45309]">
          <TramFront className="h-4 w-4" />
        </span>
      );
    case 'bus':
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-[#15803D]">
          <Bus className="h-4 w-4" />
        </span>
      );
    case 'ship':
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-[#0284C7]">
          <Ship className="h-4 w-4" />
        </span>
      );
    case 'parking':
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-[#15803D]">
          <SquareParking className="h-4 w-4" />
        </span>
      );
    default:
      return (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/[0.05] text-neutral-600">
          <MapPin className="h-4 w-4" />
        </span>
      );
  }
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

function resolveOptionCategoryLabel(opt: TripOption): string {
  if (opt.modeSummary === 'car_park') return 'Auto + Parcheggio';
  if (opt.modeSummary === 'car') return 'Auto';
  if (opt.modeSummary === 'bike') return 'Bicicletta';
  if (opt.modeSummary === 'micromobility') return 'Sharing';
  if (opt.modeSummary === 'walk') return 'A piedi';
  if (opt.modeSummary === 'flight') return 'Volo';

  const tLegs = opt.legs.filter((l) => l.mode === 'transit');
  const suffix =
    opt.transfers === 0
      ? 'Diretto'
      : `${opt.transfers} ${opt.transfers === 1 ? 'cambio' : 'cambi'}`;

  let main = 'Mezzi';
  if (
    tLegs.some(
      (l) =>
        l.source === 'italia-italo' ||
        /^(?:FR|FA|FB|AV|ITALO|FRECCIA|TGV)\b/i.test((l.line || '').trim()),
    )
  ) {
    main = 'Alta Velocità';
  } else if (tLegs.some((l) => /^(?:IC|ICN|EC|EN)\b/i.test((l.line || '').trim()))) {
    main = 'Intercity';
  } else if (tLegs.some((l) => l.vehicleType === 'train')) {
    main = 'Regionale';
  } else if (
    tLegs.some((l) =>
      /flixbus|itabus|marino|baltour|blablacar/i.test(`${l.source || ''} ${l.operator || ''}`),
    )
  ) {
    main = 'Pullman';
  } else if (tLegs.some((l) => l.vehicleType === 'metro')) {
    main = 'Metro';
  } else if (tLegs.some((l) => l.vehicleType === 'tram')) {
    main = 'Tram';
  } else if (tLegs.some((l) => l.vehicleType === 'ship')) {
    main = 'Traghetto';
  } else if (tLegs.some((l) => l.vehicleType === 'bus')) {
    main = 'Bus';
  }

  return `${main} · ${suffix}`;
}

function renderJourneyChain(opt: TripOption) {
  const visibleLegs = opt.legs.filter((leg) => {
    if (leg.mode !== 'walk') return true;
    if (opt.legs.length === 1) return true;
    return leg.durationSec >= 180;
  });

  if (opt.modeSummary === 'car_park' && opt.selectedParking) {
    const walkLeg = opt.legs.find((l) => l.mode === 'walk');
    const walkMins = walkLeg ? Math.max(1, Math.round(walkLeg.durationSec / 60)) : 0;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {renderChainLegChip(opt.legs[0], `${opt.id}-car`)}
        <span className="text-neutral-300" aria-hidden="true">·</span>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/12 px-2 py-0.5 text-xs font-semibold text-[#15803D]">
          <SquareParking className="h-3.5 w-3.5" />
          <span className="tnum">{opt.selectedParking.freeSpots} liberi</span>
        </span>
        {walkMins >= 3 && (
          <>
            <span className="text-neutral-300" aria-hidden="true">·</span>
            <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-neutral-600">
              <Footprints className="h-3.5 w-3.5 text-neutral-400" />
              <span className="tnum">{walkMins}′</span>
            </span>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {visibleLegs.map((leg, idx) => (
        <span key={`${opt.id}-chain-${idx}`} className="inline-flex shrink-0 items-center gap-1.5">
          {idx > 0 && <span className="text-xs text-neutral-300" aria-hidden="true">›</span>}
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

const PLAN_SCHEDULED_CHUNK = 6;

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
  restoreDetailOptionId,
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
  initialTimingMode,
  initialCustomDate,
  initialCustomTime,
  initialModeFilter,
  initialSortBy,
  onTimingChange,
  onFilterSortChange,
  onInspectLegVehicle,
  viewportCenter,
  onClose,
}: TripPlannerPanelProps) {
  const [fromQuery, setFromQuery] = useState(from?.name ?? '');
  const [toQuery, setToQuery] = useState(to?.name ?? '');
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('half');
  const [activeField, setActiveField] = useState<'from' | 'to' | null>(null);
  const [suggestions, setSuggestions] = useState<AutocompleteCandidate[]>([]);
  const [timingMode, setTimingMode] = useState<TimingMode>(initialTimingMode ?? 'now');
  const [customDate, setCustomDate] = useState(() =>
    initialCustomDate && isValidLocalDateString(initialCustomDate)
      ? initialCustomDate
      : toLocalDateInputValue(new Date()),
  );
  const [customTime, setCustomTime] = useState(() =>
    initialCustomTime && isValidLocalTimeString(initialCustomTime)
      ? initialCustomTime
      : toLocalTimeInputValue(new Date()),
  );
  const [modeFilter, setModeFilter] = useState<ModeFilter>(initialModeFilter ?? 'all');
  const [sortBy, setSortBy] = useState<SortBy>(initialSortBy ?? 'recommended');
  const [shareCopied, setShareCopied] = useState(false);
  const [detailOptionId, setDetailOptionId] = useState<string | null>(restoreDetailOptionId ?? null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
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

  const computeTargetMs = (): number | null => {
    if (timingMode === 'now') return Date.now();
    if (!isValidLocalDateString(customDate) || !isValidLocalTimeString(customTime)) return null;
    const [hh, mm] = customTime.split(':').map(Number);
    const [yy, mo, dd] = customDate.split('-').map(Number);
    return new Date(yy, mo - 1, dd, hh, mm, 0, 0).getTime();
  };

  const formatDayTagIfDifferent = (ms?: number): string | null => {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
    const d = new Date(ms);
    const now = new Date();
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return null;
    }
    return new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' }).format(d);
  };

  useEffect(() => {
    onTimingChange?.({ mode: timingMode, date: customDate, time: customTime });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timingMode, customDate, customTime]);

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
        const rawStops = (json.stops || []).slice(0, 8);
        const scored: Array<{ item: AutocompleteCandidate; score: number }> = [];

        rawStops.forEach((s, idx) => {
          const sub =
            [s.city, s.operator, s.stopCode ? `#${s.stopCode}` : null]
              .filter(Boolean)
              .join(' · ') || (s.vehicleType === 'train' ? 'Stazione' : 'Fermata');
          const stopKind: AutocompleteKind =
            s.vehicleType === 'train'
              ? 'station'
              : s.vehicleType === 'metro'
                ? 'metro'
                : s.vehicleType === 'tram'
                  ? 'tram'
                  : s.vehicleType === 'ship'
                    ? 'ship'
                    : 'bus';
          scored.push({
            item: {
              id: `st-${s.feedId}-${s.stopId}`,
              label: s.stopName,
              sub,
              badge:
                s.vehicleType === 'train'
                  ? 'Treno'
                  : s.vehicleType === 'metro'
                    ? 'Metro'
                    : s.vehicleType === 'tram'
                      ? 'Tram'
                      : s.vehicleType === 'ship'
                        ? 'Traghetto'
                        : 'Fermata',
              kind: stopKind,
              point: { lat: s.lat, lon: s.lon, name: s.stopName, stopId: s.stopId, feedId: s.feedId },
            },
            score: scoreUnifiedSearchCandidate(raw, {
              kind: 'stop',
              name: s.stopName,
              subtitle: sub,
              vehicleType: s.vehicleType,
              originalIndex: idx,
            }),
          });
        });

        (json.places || []).slice(0, 8).forEach((p, idx) => {
          if (isDuplicateStationPlace(p, rawStops)) return;
          const isStation = p.kind === 'station';
          const sub = p.subtitle || (isStation ? 'Stazione ferroviaria' : 'Luogo');
          scored.push({
            item: {
              id: `pl-${p.id}`,
              label: p.name,
              sub,
              badge: isStation
                ? 'Stazione'
                : p.kind === 'city'
                  ? 'Città'
                  : p.kind === 'address'
                    ? 'Indirizzo'
                    : 'Luogo',
              kind: isStation ? 'station' : 'place',
              point: { lat: p.lat, lon: p.lon, name: p.name },
            },
            score: scoreUnifiedSearchCandidate(raw, {
              kind: 'place',
              name: p.name,
              subtitle: sub,
              placeKind: p.kind,
              originalIndex: idx,
            }),
          });
        });

        // Parkings (airports omitted since flight is disabled)
        for (const [idx, pk] of json.parkings.slice(0, 2).entries()) {
          const sub = pk.freeSpots !== null ? `${pk.city} (${pk.freeSpots} liberi)` : pk.city;
          scored.push({
            item: {
              id: `pk-${pk.id}`,
              label: pk.name,
              sub,
              badge: 'Parcheggio',
              kind: 'parking',
              point: { lat: pk.lat, lon: pk.lon, name: pk.name },
            },
            score:
              scoreUnifiedSearchCandidate(raw, {
                kind: 'place',
                name: pk.name,
                subtitle: sub,
                placeKind: 'poi',
                originalIndex: idx,
              }) - 8,
          });
        }
        scored.sort((a, b) => b.score - a.score);
        if (!controller.signal.aborted) {
          setSuggestions(scored.slice(0, 10).map((entry) => entry.item));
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
    if (!from || !to) return;
    const targetMs = computeTargetMs();
    if (targetMs === null) return;
    const run = () => {
      onRunPlan(from, to, { mode: timingMode, targetMs, sort: sortBy, modeFilter });
    };
    if (timingMode === 'now') {
      run();
      return;
    }
    const timer = window.setTimeout(run, 220);
    return () => window.clearTimeout(timer);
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

  // Backend provides sorted & filtered options; enforce chronological departure order
  // for 'recommended' and 'departure' (and keep client fallback consistent for load-more chunks).
  const filteredAndSortedOptions = useMemo(() => {
    const raw = planData?.options ?? [];
    const filtered =
      planData?.appliedMode === modeFilter && planData?.appliedSort === sortBy
        ? raw
        : raw.filter((opt) => {
            if (modeFilter === 'all') return true;
            const hasCar =
              opt.modeSummary === 'car' ||
              opt.modeSummary === 'car_park' ||
              opt.legs.some((l) => l.mode === 'car');
            const hasPrivateAccess =
              hasCar ||
              opt.modeSummary === 'bike' ||
              opt.modeSummary === 'micromobility' ||
              opt.legs.some((l) => l.mode === 'bike' || l.mode === 'micromobility');
            if (modeFilter === 'transit') {
              return (
                (opt.modeSummary === 'transit' ||
                  opt.modeSummary === 'train' ||
                  opt.modeSummary === 'multimodal') &&
                !hasPrivateAccess
              );
            }
            if (modeFilter === 'train') return opt.modeSummary === 'train' && !hasCar;
            if (modeFilter === 'car') return hasCar;
            if (modeFilter === 'bike') {
              return (
                opt.modeSummary === 'bike' ||
                opt.modeSummary === 'micromobility' ||
                (!hasCar && opt.legs.some((l) => l.mode === 'bike' || l.mode === 'micromobility'))
              );
            }
            if (modeFilter === 'walk') return opt.modeSummary === 'walk';
            return true;
          });

    if (sortBy === 'recommended' || sortBy === 'departure') {
      return [...filtered].sort((a, b) => {
        const aInstant = a.modeBucket === 'instant' ? 1 : 0;
        const bInstant = b.modeBucket === 'instant' ? 1 : 0;
        if (aInstant !== bInstant) return aInstant - bInstant;
        return (
          (a.departureMs ?? Number.MAX_SAFE_INTEGER) - (b.departureMs ?? Number.MAX_SAFE_INTEGER) ||
          (a.arrivalMs ?? Number.MAX_SAFE_INTEGER) - (b.arrivalMs ?? Number.MAX_SAFE_INTEGER)
        );
      });
    }
    return filtered;
  }, [planData?.options, planData?.appliedMode, planData?.appliedSort, modeFilter, sortBy]);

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
    const anchorMs = depTimes.length > 0 ? Math.min(...depTimes) : (computeTargetMs() ?? Date.now());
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
    const anchorMs = depTimes.length > 0 ? Math.max(...depTimes) : (computeTargetMs() ?? Date.now());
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
    if (planData?.availableModes && planData.availableModes.length > 0) {
      return planData.availableModes;
    }
    const raw = planData?.options ?? [];
    return [{ id: 'all' as ModeFilter, label: `Tutte (${raw.length})`, count: raw.length }];
  }, [planData?.availableModes, planData?.options]);

  const sortTabs = useMemo(
    () =>
      planData?.sortTabs && planData.sortTabs.length > 0
        ? planData.sortTabs
        : [
            { id: 'recommended' as SortBy, label: 'Consigliato' },
            { id: 'fastest' as SortBy, label: 'Più veloce' },
            { id: 'safest' as SortBy, label: 'Assicurato' },
            { id: 'fewest_transfers' as SortBy, label: 'Meno cambi' },
            { id: 'cheapest' as SortBy, label: 'Economico' },
          ],
    [planData?.sortTabs],
  );

  const handleChangeSort = (nextSort: SortBy) => {
    setSortBy(nextSort);
    setDetailOptionId(null);
    onFilterSortChange?.({ modeFilter, sortBy: nextSort });
    const targetMs = computeTargetMs();
    if (from && to && targetMs !== null) {
      onRunPlan(from, to, {
        mode: timingMode,
        targetMs,
        silent: true,
        sort: nextSort,
        modeFilter,
      });
    }
  };

  const handleChangeModeFilter = (nextMode: ModeFilter) => {
    setModeFilter(nextMode);
    setDetailOptionId(null);
    onFilterSortChange?.({ modeFilter: nextMode, sortBy });
    const targetMs = computeTargetMs();
    if (from && to && targetMs !== null) {
      onRunPlan(from, to, {
        mode: timingMode,
        targetMs,
        silent: true,
        sort: sortBy,
        modeFilter: nextMode,
      });
    }
  };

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
      <div
        data-sheet-header
        className="shrink-0 border-b border-black/[0.07] px-3 pt-1.5 pb-2 sm:px-4 sm:pt-3 sm:pb-2.5 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[17px] font-semibold tracking-tight text-[#1D1D1F]">
              Percorso
            </h2>
            {from && to && timingMode === 'now' && planData?.computedAtMs && (
              <span
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#15803D]"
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
                onClick={() => {
                  const targetMs = computeTargetMs();
                  if (targetMs !== null) {
                    onRunPlan(from, to, { mode: timingMode, targetMs, sort: sortBy, modeFilter });
                  }
                }}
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
                onClick={() => {
                  onShareTrip({ mode: timingMode, date: customDate, time: customTime });
                  setShareCopied(true);
                  window.setTimeout(() => setShareCopied(false), 1800);
                }}
                title="Condividi link percorso"
                aria-label="Condividi link percorso"
                className={`flex h-8 w-8 items-center justify-center rounded-full cursor-pointer transition ${
                  shareCopied
                    ? 'bg-emerald-500/15 text-[#15803D]'
                    : 'bg-black/[0.05] text-[#636366] hover:bg-black/[0.09] hover:text-[#1D1D1F]'
                }`}
              >
                {shareCopied ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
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
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const coord = parseCoordPair(fromQuery);
                    if (coord) {
                      e.preventDefault();
                      onChangeFrom({
                        lat: coord.lat,
                        lon: coord.lon,
                        name: `${coord.lat.toFixed(4)}, ${coord.lon.toFixed(4)}`,
                      });
                      setActiveField(null);
                      setSuggestions([]);
                    }
                  }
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
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const coord = parseCoordPair(toQuery);
                    if (coord) {
                      e.preventDefault();
                      onChangeTo({
                        lat: coord.lat,
                        lon: coord.lon,
                        name: `${coord.lat.toFixed(4)}, ${coord.lon.toFixed(4)}`,
                      });
                      setActiveField(null);
                      setSuggestions([]);
                    }
                  }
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
                  className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-white/60 cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {renderAutocompleteIcon(item.kind)}
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-neutral-900">{item.label}</div>
                      <div className="truncate text-xs text-neutral-500">{item.sub}</div>
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-neutral-400">{item.badge}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Unified Controls Row: hidden while inspecting a route itinerary for extra vertical space */}
        {!detailOption && (
        <>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs">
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
            className="rounded-full bg-black/[0.05] px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] outline-none hover:bg-black/[0.08] cursor-pointer transition"
          >
            <option value="now">Parti ora</option>
            <option value="depart_at">Parti alle</option>
            <option value="arrive_by">Arriva entro</option>
          </select>

          {planData && planData.options.length > 0 && (
            <select
              value={sortBy}
              onChange={(e) => handleChangeSort(e.target.value as SortBy)}
              aria-label="Ordina opzioni"
              className="shrink-0 max-w-[132px] truncate rounded-full bg-black/[0.05] px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] outline-none hover:bg-black/[0.08] cursor-pointer transition"
            >
              {sortTabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {timingMode !== 'now' && (() => {
          const todayStr = toLocalDateInputValue(new Date());
          const tom = new Date();
          tom.setDate(tom.getDate() + 1);
          const tomorrowStr = toLocalDateInputValue(tom);
          return (
            <div className="mt-2 flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar text-xs">
              <button
                type="button"
                onClick={() => setCustomDate(todayStr)}
                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                  customDate === todayStr
                    ? 'bg-[#1D1D1F] text-white'
                    : 'bg-black/[0.05] text-[#48484A] hover:bg-black/[0.09]'
                }`}
              >
                Oggi
              </button>
              <button
                type="button"
                onClick={() => setCustomDate(tomorrowStr)}
                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                  customDate === tomorrowStr
                    ? 'bg-[#1D1D1F] text-white'
                    : 'bg-black/[0.05] text-[#48484A] hover:bg-black/[0.09]'
                }`}
              >
                Domani
              </button>
              <input
                type="date"
                value={customDate}
                min={todayStr}
                onChange={(e) => {
                  if (e.target.value) setCustomDate(e.target.value);
                }}
                aria-label="Data partenza o arrivo"
                className="tnum shrink-0 rounded-full border border-black/[0.08] bg-white/85 px-2.5 py-1 text-xs font-medium text-[#1D1D1F] outline-none hover:bg-white focus:border-[#007AFF] cursor-pointer transition"
              />
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                aria-label="Orario partenza o arrivo"
                className="tnum shrink-0 rounded-full border border-black/[0.08] bg-white/85 px-2.5 py-1 text-xs font-medium text-[#1D1D1F] outline-none hover:bg-white focus:border-[#007AFF] cursor-pointer transition"
              />
            </div>
          );
        })()}
        </>
        )}

      </div>

      {/* Scrollable Apple Cards Body — Uniform Liquid Glass Surface */}
      <div ref={bodyScrollRef} className="flex-1 min-h-0 overflow-y-auto drawer-scroll">
        {/* Clean Liquid Glass Segmented Mode Well (no noisy counts or borders) */}
        {planData && availableModes.length > 2 && !detailOption && (
          <div className="px-3.5 pt-2.5 pb-0.5 sm:px-4">
            <div
              role="tablist"
              aria-label="Filtra modalità"
              className="liquid-glass-well flex items-center gap-0.5 overflow-x-auto no-scrollbar rounded-full p-0.5"
            >
              {availableModes.map((m) => {
                const active = modeFilter === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleChangeModeFilter(m.id)}
                    className={`flex-1 shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[12px] transition cursor-pointer ${
                      active
                        ? 'liquid-glass-active-seg font-semibold text-[#1D1D1F]'
                        : 'font-medium text-[#636366] hover:text-[#1D1D1F]'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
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
          <TripJourneyView
            option={detailOption}
            allOptions={filteredAndSortedOptions}
            scrollContainerRef={bodyScrollRef}
            onBack={() => setDetailOptionId(null)}
            onSelectOption={(opt) => {
              onSelectOption(opt);
              setDetailOptionId(opt.id);
              setExpandedStopLeg(null);
            }}
            onInspectLegVehicle={onInspectLegVehicle}
            onAddReminder={_onAddReminder}
          />
        ) : (
          <div className="px-3.5 pt-2.5 pb-5 sm:px-4 space-y-2.5">
            {scheduledOptions.length > 0 && onLoadMorePlan && (
              <div className="flex items-center justify-center">
                <button
                  type="button"
                  disabled={loadingMoreDir !== null}
                  onClick={() => void handleLoadEarlier()}
                  className="inline-flex items-center gap-1 py-0.5 text-[12px] font-medium text-[#636366] transition hover:text-[#1D1D1F] disabled:opacity-50 cursor-pointer"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  {loadingMoreDir === 'earlier' ? 'Caricamento…' : 'Partenze precedenti'}
                </button>
              </div>
            )}

            {displayedOptions.map((opt, optIdx) => {
              const isSelected = activeOption?.id === opt.id;
              const isScheduledOpt = isScheduledMode(opt.modeSummary);
              const prevOpt = optIdx > 0 ? displayedOptions[optIdx - 1] : null;
              const showPrivateDivider =
                modeFilter === 'all' &&
                !isScheduledOpt &&
                (!prevOpt || isScheduledMode(prevOpt.modeSummary)) &&
                displayedScheduledOptions.length > 0;
              const isIntercityTrip = (planData?.straightDistanceMeters ?? 0) >= 15_000;
              const walkMins =
                opt.walkMinutes ??
                (opt.walkingDistanceMeters && opt.walkingDistanceMeters >= 180
                  ? Math.max(1, Math.round(opt.walkingDistanceMeters / 72))
                  : 0);
              const rawStopHint =
                opt.originStopHint || opt.subtitle.split(' → ')[0]?.trim() || opt.subtitle;
              const cleanStopHint = rawStopHint
                .replace(/^Fermata\s+\d+\s*[-–:]\s*/i, '')
                .replace(/\s*\([^)]*bus station[^)]*\)/i, '');
              const categoryLabel = resolveOptionCategoryLabel(opt);
              const isRecommended = Boolean(opt.recommendationLabel);
              const showAlert =
                opt.coincidenceSummary &&
                (opt.coincidenceSummary.status === 'at_risk' ||
                  opt.coincidenceSummary.status === 'missed' ||
                  opt.coincidenceSummary.status === 'tight' ||
                  opt.coincidenceSummary.status === 'rescued');
              const showPrice =
                typeof opt.estimatedCostEur === 'number' &&
                (isIntercityTrip || sortBy === 'cheapest' || opt.modeSummary === 'car' || opt.modeSummary === 'car_park');
              const priceLabel = showPrice
                ? opt.estimatedCostEur === 0
                  ? 'Gratis'
                  : `~${opt.estimatedCostEur!.toFixed(opt.estimatedCostEur! >= 10 ? 0 : 2).replace('.', ',')} €`
                : null;
              const dayTag = formatDayTagIfDifferent(opt.departureMs);
              const footerSummary = isScheduledOpt
                ? [
                    cleanStopHint ? `da ${cleanStopHint}` : null,
                    walkMins >= 3 ? `${walkMins} min a piedi` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : opt.modeSummary === 'car_park' && opt.selectedParking
                  ? `${opt.selectedParking.name} · ${opt.selectedParking.freeSpots} posti liberi`
                  : `${formatDistanceCompact(opt.totalDistanceMeters)}${opt.modeSummary === 'bike' || opt.modeSummary === 'walk' ? ' · Zero emissioni' : ''}`;

              return (
                <div key={opt.id} className="space-y-2.5">
                  {showPrivateDivider && (
                    <div className="flex items-center gap-2 pt-2 px-1">
                      <span className="text-[11.5px] font-semibold text-[#636366]">
                        In autonomia
                      </span>
                      <span className="h-px flex-1 bg-black/[0.07]" aria-hidden="true" />
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onSelectOption(opt);
                      setDetailOptionId(opt.id);
                      setExpandedStopLeg(null);
                    }}
                    className={`relative w-full overflow-hidden rounded-[20px] border p-3.5 text-left transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
                      isSelected
                        ? 'border-[#007AFF]/50 bg-white/95 shadow-[0_6px_22px_rgba(0,122,255,0.11)]'
                        : 'liquid-glass-card bg-white/75 hover:bg-white/95'
                    }`}
                  >
                    {isRecommended && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-3 left-0 w-[3px] rounded-r-full bg-[#007AFF]"
                      />
                    )}

                    {/* Level 1: Category kicker + live dot (quiet) | Bold duration */}
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2 text-[11.5px] font-semibold">
                        <span className="truncate text-[#636366]">{categoryLabel}</span>
                        {isRecommended && (
                          <span className="shrink-0 text-[#007AFF]">Consigliato</span>
                        )}
                        {isScheduledOpt && opt.hasLiveData && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[#15803D]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#15803D]" />
                            Live
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 tnum text-[18px] font-bold leading-none tracking-[-0.025em] text-[#111315]">
                        {formatDurationCompact(opt.totalDurationSec)}
                      </span>
                    </div>

                    {/* Level 2: Prominent Vehicle Chain | Clock window */}
                    <div className="mt-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">{renderJourneyChain(opt)}</div>
                      <span className="shrink-0 tnum text-[12.5px] font-medium text-[#5C6573]">
                        {dayTag ? `${dayTag} · ` : ''}
                        {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)}
                      </span>
                    </div>

                    {/* Level 3: Clean single-line footer + price */}
                    <div className="mt-2.5 flex items-center justify-between gap-2 text-[12px] text-[#636366]">
                      <span className="truncate">{footerSummary}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {priceLabel && (
                          <span className="tnum font-semibold text-[#1D1D1F]">{priceLabel}</span>
                        )}
                        <ChevronRight className="h-3.5 w-3.5 text-neutral-400" />
                      </div>
                    </div>

                    {showAlert && opt.coincidenceSummary && (
                      <div
                        className={`mt-2 flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[11.5px] font-medium leading-snug ${
                          COINCIDENCE_PANEL_CLS[opt.coincidenceSummary.status]
                        }`}
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span className="leading-snug">{opt.coincidenceSummary.headline}</span>
                      </div>
                    )}
                  </button>
                </div>
              );
            })}

            {scheduledOptions.length > 0 && (onLoadMorePlan || visibleScheduledCount < scheduledOptions.length) && (
              <div className="flex items-center justify-center gap-4 pt-1">
                <button
                  type="button"
                  disabled={loadingMoreDir !== null}
                  onClick={() => void handleLoadLater()}
                  className="inline-flex items-center gap-1 py-1 text-[12px] font-semibold text-[#007AFF] transition hover:underline disabled:opacity-50 cursor-pointer"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                  {loadingMoreDir === 'later' ? 'Caricamento…' : 'Partenze successive'}
                </button>
                {visibleScheduledCount > PLAN_SCHEDULED_CHUNK && (
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleScheduledCount((c) => Math.max(PLAN_SCHEDULED_CHUNK, c - PLAN_SCHEDULED_CHUNK))
                    }
                    className="inline-flex items-center gap-1 py-1 text-[12px] font-medium text-[#636366] transition hover:text-[#1D1D1F] cursor-pointer"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                    Riduci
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
