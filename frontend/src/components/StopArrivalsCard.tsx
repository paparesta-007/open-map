import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bell, CalendarClock, MapPin, X } from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type { StopArrivalsResponse, StopSelection } from '../types';
import { formatClockTime, formatCompactMinutes, formatDelayStatus } from '../utils/routeFormatting';
import { OperatorBadge, resolveOperatorLogo } from '../utils/operatorLogos';
import { VehicleGlyph } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';

interface StopArrivalsCardProps {
  stop: StopSelection;
  data: StopArrivalsResponse | null;
  loading: boolean;
  selectedLine: string | null;
  onSelectLine: (line: string | null, feedId?: string) => void;
  onSelectStop?: (stop: StopSelection) => void;
  onSelectVehicle: (vehicleId: string) => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onAddReminder?: (line: string, stopName: string, targetTimeMs: number) => void;
  onOpenLineTimetable?: (feedId: string, line: string) => void;
  onClose: () => void;
}

export function StopArrivalsCard({
  stop,
  data,
  loading,
  selectedLine,
  onSelectLine,
  onSelectStop,
  onSelectVehicle,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onAddReminder,
  onOpenLineTimetable,
  onClose,
}: StopArrivalsCardProps) {
  const [showFullDay, setShowFullDay] = useState(false);

  useEffect(() => {
    setShowFullDay(false);
  }, [stop.stopId]);

  const allArrivals = data?.arrivals ?? [];
  const lineFiltered = useMemo(
    () =>
      selectedLine
        ? allArrivals.filter((a) => a.line.toUpperCase() === selectedLine.toUpperCase())
        : allArrivals,
    [allArrivals, selectedLine],
  );
  const upcomingArrivals = useMemo(
    () => lineFiltered.filter((a) => !a.isPassed),
    [lineFiltered],
  );
  const passedCount = lineFiltered.length - upcomingArrivals.length;
  const fullDaySorted = useMemo(() => {
    return [...lineFiltered].sort(
      (a, b) =>
        (a.scheduledTimeMs ?? a.realTimeMs ?? Number.MAX_SAFE_INTEGER) -
        (b.scheduledTimeMs ?? b.realTimeMs ?? Number.MAX_SAFE_INTEGER),
    );
  }, [lineFiltered]);

  const arrivals =
    showFullDay || upcomingArrivals.length === 0 ? fullDaySorted : upcomingArrivals;

  const title = data?.stopName || stop.stopName;
  const rawCode = data?.stopCode || stop.stopCode || stop.stopId;
  const cleanCode =
    rawCode
      .replace(/^(?:StopArea|StopPoint):OCE(?:[^-]+-)?/i, '')
      .replace(/:(?:station|platform:.*|p:.*)$/i, '')
      .trim() || rawCode;
  const lines = data?.lines ?? [];

  const visibleSiblings = useMemo(
    () =>
      (data?.siblingStops ?? [])
        .filter((s) => Boolean(s.directionLabel) || !/:platform:/i.test(s.stopCode || s.stopId))
        .slice(0, 3),
    [data?.siblingStops],
  );

  return (
    <aside className="pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-screen w-[416px] max-w-[100vw] flex-col border-l border-neutral-200/80 bg-white/95 text-[#1D1D1F] shadow-xl backdrop-blur-md">
      {/* Header */}
      <div className="border-b border-neutral-200/80 px-5 py-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
              <span className="inline-flex items-center gap-1 font-medium text-neutral-700">
                <MapPin className="h-3.5 w-3.5 text-neutral-400" />
                #{cleanCode}
              </span>
              {data?.directionLabel && (
                <span>· {data.directionLabel.replace(/^Dir\.\s*/i, '')}</span>
              )}
            </div>
            <h3 className="mt-0.5 truncate text-base font-semibold text-neutral-900">{title}</h3>
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
            />
            {onSelectStop && visibleSiblings.length > 0 && (
              <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {visibleSiblings.map((sib) => {
                  const sibCode = (sib.stopCode || sib.stopId).replace(/:platform:.*$/i, '');
                  const label = sib.directionLabel
                    ? sib.directionLabel.replace(/^Dir\.\s*/i, '')
                    : `#${sibCode}`;
                  return (
                    <button
                      key={`${sib.feedId}:${sib.stopId}`}
                      type="button"
                      onClick={() =>
                        onSelectStop({
                          stopId: sib.stopId,
                          stopName: sib.stopName,
                          stopCode: sib.stopCode,
                          feedId: sib.feedId,
                          lat: sib.lat,
                          lon: sib.lon,
                        })
                      }
                      title={`${sib.stopName}${sib.lines.length ? ` (${sib.lines.slice(0, 4).join(', ')})` : ''}`}
                      className="shrink-0 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-xs font-medium text-neutral-600 transition hover:text-neutral-900 cursor-pointer"
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1.5 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            aria-label="Chiudi fermata"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Line Filter Chips */}
        {lines.length > 0 && (
          <div className="mt-3 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => onSelectLine(null, data?.feedId || stop.feedId)}
              className={`shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                selectedLine === null
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'
              }`}
            >
              Tutte ({allArrivals.length})
            </button>
            {lines.map((line) => {
              const active = selectedLine?.toUpperCase() === line.toUpperCase();
              return (
                <button
                  key={line}
                  type="button"
                  onClick={() =>
                    onSelectLine(active ? null : line, data?.feedId || stop.feedId)
                  }
                  className={`shrink-0 rounded-full border px-3 py-1 text-xs font-bold transition cursor-pointer ${
                    active
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-neutral-200 bg-neutral-50 text-neutral-800 hover:border-neutral-300 hover:bg-white'
                  }`}
                >
                  {line}
                </button>
              );
            })}
            {onOpenLineTimetable && (data?.feedId || stop.feedId) && (selectedLine || lines[0]) && (
              <button
                type="button"
                onClick={() =>
                  onOpenLineTimetable(
                    (data?.feedId || stop.feedId)!,
                    selectedLine || lines[0],
                  )
                }
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 cursor-pointer"
                title="Apri tabella oraria completa della linea"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                Orari {selectedLine || lines[0]}
              </button>
            )}
          </div>
        )}

        {/* Schedule scope pills */}
        {lineFiltered.length > 0 && passedCount > 0 && (
          <div className="mt-2.5 flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setShowFullDay(false)}
              className={`rounded-full border px-3 py-1 font-medium transition cursor-pointer ${
                !showFullDay && upcomingArrivals.length > 0
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              Adesso ({upcomingArrivals.length})
            </button>
            <button
              type="button"
              onClick={() => setShowFullDay(true)}
              className={`rounded-full border px-3 py-1 font-medium transition cursor-pointer ${
                showFullDay || upcomingArrivals.length === 0
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              Tutti ({lineFiltered.length})
            </button>
          </div>
        )}
      </div>

      {/* Arrivals list */}
      <div className="flex-1 overflow-y-auto divide-y divide-neutral-100">
        {loading && arrivals.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-500 animate-pulse">
            Caricamento mezzi in arrivo...
          </div>
        ) : arrivals.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-500">
            {selectedLine
              ? `Nessun passaggio imminente per la linea ${selectedLine}.`
              : 'Nessun passaggio live rilevato per questa fermata al momento.'}
          </div>
        ) : (
          arrivals.map((arr, idx) => {
            const theme = CATEGORY_THEMES[arr.vehicleType];
            const rta = formatClockTime(arr.realTimeMs);
            const eta = formatClockTime(arr.scheduledTimeMs);
            const countdown = formatCompactMinutes(arr.realTimeMs ?? arr.scheduledTimeMs);
            const delay = formatDelayStatus(arr.delaySec, arr.isCancelled);
            const isDelayedRta =
              delay.tone === 'late' ||
              delay.tone === 'cancelled' ||
              (arr.realTimeMs != null &&
                arr.scheduledTimeMs != null &&
                arr.realTimeMs - arr.scheduledTimeMs > 45_000);
            const isEarlyRta =
              !isDelayedRta &&
              (delay.tone === 'early' ||
                (arr.realTimeMs != null &&
                  arr.scheduledTimeMs != null &&
                  arr.scheduledTimeMs - arr.realTimeMs > 45_000));
            const hasClockShift = Boolean(eta && rta && eta !== rta && (isDelayedRta || isEarlyRta));
            const isGenericTrain =
              arr.vehicleType === 'train' && arr.line.trim().toLowerCase() === 'treno';
            const opLogo =
              arr.vehicleType === 'train'
                ? resolveOperatorLogo({
                    vehicleType: arr.vehicleType,
                    operator: arr.operator,
                    line: arr.line,
                    feedId: data?.feedId || stop.feedId,
                    source: arr.source || arr.vehicleId?.split(':')[0],
                  })
                : null;
            const clickable = Boolean(arr.vehicleId);

            const targetMs = arr.realTimeMs ?? arr.scheduledTimeMs;
            const canRemind =
              Boolean(onAddReminder) &&
              !arr.isPassed &&
              typeof targetMs === 'number' &&
              targetMs > Date.now() + 60_000;

            return (
              <div
                key={`${arr.tripId || arr.line}-${arr.stopId || idx}-${idx}`}
                role={clickable ? 'button' : undefined}
                tabIndex={clickable ? 0 : undefined}
                onClick={() => clickable && arr.vehicleId && onSelectVehicle(arr.vehicleId)}
                onKeyDown={(e) => {
                  if (clickable && arr.vehicleId && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onSelectVehicle(arr.vehicleId);
                  }
                }}
                className={`w-full px-4 py-3 text-left transition ${
                  clickable
                    ? 'bg-white hover:bg-neutral-50 cursor-pointer'
                    : 'bg-neutral-50/40 opacity-85 cursor-default'
                }`}
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    {opLogo && <OperatorBadge info={opLogo} size="xs" />}
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-bold ${theme.badgeClass}`}
                      title={isGenericTrain ? 'Treno' : arr.line}
                    >
                      <VehicleGlyph type={arr.vehicleType} inverted className="h-3.5 w-3.5" />
                      {!isGenericTrain && <span>{arr.line}</span>}
                    </span>
                    <span className="min-w-0 truncate text-[14px] font-medium text-neutral-900">
                      {arr.destination || 'In servizio'}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {arr.isLive && (
                      <span
                        className="h-2 w-2 rounded-full bg-[#15803D]"
                        title="Posizione in tempo reale"
                      />
                    )}
                    {countdown && (
                      <span
                        className={`tnum text-[15px] font-semibold ${
                          isDelayedRta ? 'text-[#DC2626]' : 'text-neutral-900'
                        }`}
                      >
                        {countdown}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2 text-[13px] text-neutral-500">
                  <div className="flex items-center gap-2 tnum">
                    {hasClockShift ? (
                      <>
                        <span className="line-through text-neutral-400">{eta}</span>
                        <span
                          className={`font-semibold ${
                            isDelayedRta ? 'text-[#DC2626]' : 'text-[#7C3AED]'
                          }`}
                        >
                          {rta}
                        </span>
                      </>
                    ) : (
                      <span className={isDelayedRta ? 'font-semibold text-[#DC2626]' : 'text-neutral-700'}>
                        {rta ?? eta ?? '--:--'}
                      </span>
                    )}
                    {arr.platformLabel && (
                      <span className="rounded-md border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-xs font-medium text-neutral-700">
                        {arr.platformLabel}
                      </span>
                    )}
                    {arr.isPassed && <span className="text-xs text-neutral-400">Passato</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    {delay.tone !== 'ontime' && (
                      <span
                        className={`text-xs font-semibold ${
                          delay.tone === 'cancelled' || delay.tone === 'late'
                            ? 'text-[#DC2626]'
                            : 'text-[#7C3AED]'
                        }`}
                      >
                        {delay.label}
                      </span>
                    )}
                    {canRemind && targetMs && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddReminder?.(arr.line, title, targetMs);
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
                        title="Avvisami 3 minuti prima della partenza"
                      >
                        <Bell className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
