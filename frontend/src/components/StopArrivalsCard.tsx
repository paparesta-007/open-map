import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bell, CalendarClock, MapPin, X } from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type { StopArrivalsResponse, StopSelection } from '../types';
import { formatClockTime, formatDelayStatus, formatEtaLabel } from '../utils/routeFormatting';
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

  return (
    <div className="pointer-events-auto fixed bottom-14 left-4 z-20 w-[372px] max-w-[calc(100vw-2rem)] max-h-[58vh] flex flex-col rounded-2xl border border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-lg shadow-black/5">
      {/* Header */}
      <div className="border-b border-neutral-200 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-700">
                <MapPin className="h-3 w-3 text-neutral-500" />
                #{cleanCode}
              </span>
              {data?.directionLabel && (
                <span className="inline-flex items-center rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600">
                  {data.directionLabel}
                </span>
              )}
            </div>
            <h3 className="mt-1 truncate text-sm font-semibold text-neutral-900">{title}</h3>
            {data?.desc && (
              <p className="truncate text-[10px] text-neutral-500">{data.desc}</p>
            )}
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
            />
            {onSelectStop && (data?.siblingStops?.length ?? 0) > 0 && (
              <div className="mt-1.5 flex items-center gap-1 overflow-x-auto pb-0.5">
                <span className="shrink-0 text-[10px] text-neutral-400">Vicine:</span>
                {data!.siblingStops.slice(0, 4).map((sib) => (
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
                    className="shrink-0 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition hover:border-neutral-400 hover:bg-white hover:text-neutral-900 cursor-pointer"
                  >
                    #{sib.stopCode || sib.stopId}
                    {sib.directionLabel ? ` · ${sib.directionLabel.replace(/^Dir\.\s*/i, '')}` : ''}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            aria-label="Chiudi fermata"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Google Maps-style Line Filter Chips */}
        {lines.length > 0 && (
          <div className="mt-2.5 flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => onSelectLine(null, data?.feedId || stop.feedId)}
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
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
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold transition cursor-pointer ${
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
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100 cursor-pointer"
                title="Apri tabella oraria completa della linea"
              >
                <CalendarClock className="h-3 w-3" />
                Orari {selectedLine || lines[0]}
              </button>
            )}
          </div>
        )}

        {/* Schedule scope pills: upcoming rest-of-day vs complete 00:00-24:00 timetable */}
        {lineFiltered.length > 0 && (
          <div className="mt-2 flex items-center justify-between gap-2 text-[10px]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowFullDay(false)}
                className={`rounded-full border px-2 py-0.5 font-semibold transition cursor-pointer ${
                  !showFullDay && upcomingArrivals.length > 0
                    ? 'border-neutral-900 bg-neutral-900 text-white'
                    : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                }`}
              >
                Da adesso ({upcomingArrivals.length})
              </button>
              {passedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowFullDay(true)}
                  className={`rounded-full border px-2 py-0.5 font-semibold transition cursor-pointer ${
                    showFullDay || upcomingArrivals.length === 0
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                  }`}
                >
                  Tutta la giornata ({lineFiltered.length})
                </button>
              )}
            </div>
            <span className="text-neutral-400">
              {showFullDay ? '00:00 → fine servizio' : 'Fino a fine giornata'}
            </span>
          </div>
        )}
      </div>

      {/* Arrivals list */}
      <div className="overflow-y-auto px-3 py-2.5 space-y-1.5">
        {loading && arrivals.length === 0 ? (
          <div className="py-4 text-center text-xs text-neutral-500 animate-pulse">
            Caricamento mezzi in arrivo...
          </div>
        ) : arrivals.length === 0 ? (
          <div className="py-4 text-center text-xs text-neutral-600">
            {selectedLine
              ? `Nessun passaggio imminente per la linea ${selectedLine}.`
              : 'Nessun passaggio live rilevato per questa fermata al momento.'}
          </div>
        ) : (
          arrivals.map((arr, idx) => {
            const theme = CATEGORY_THEMES[arr.vehicleType];
            const rta = formatClockTime(arr.realTimeMs);
            const eta = formatClockTime(arr.scheduledTimeMs);
            const countdown = formatEtaLabel(arr.realTimeMs ?? arr.scheduledTimeMs);
            const delay = formatDelayStatus(arr.delaySec, arr.isCancelled);
            const isDelayedRta =
              delay.tone === 'late' ||
              delay.tone === 'cancelled' ||
              (arr.realTimeMs != null &&
                arr.scheduledTimeMs != null &&
                arr.realTimeMs - arr.scheduledTimeMs > 45_000);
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
                className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                  clickable
                    ? 'border-neutral-200 bg-neutral-50/75 hover:border-neutral-300 hover:bg-white cursor-pointer'
                    : 'border-neutral-100 bg-neutral-50/40 opacity-85 cursor-default'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {opLogo && <OperatorBadge info={opLogo} size="xs" />}
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${theme.badgeClass}`}
                      title={isGenericTrain ? 'Treno' : arr.line}
                    >
                      <VehicleGlyph type={arr.vehicleType} inverted className="h-3.5 w-4" />
                      {!isGenericTrain && <span>{arr.line}</span>}
                    </span>
                    <span className="flex min-w-0 items-center gap-1 truncate text-xs font-medium text-neutral-900">
                      <ArrowRight className="h-3 w-3 shrink-0 text-neutral-400" />
                      <span className="truncate">{arr.destination || 'In servizio'}</span>
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {arr.isLive && (
                      <span
                        className="h-2 w-2 rounded-full bg-[#15803D] animate-pulse"
                        title="Posizione in tempo reale"
                      />
                    )}
                    {countdown && (
                      <span className="font-mono text-xs font-semibold text-neutral-900">
                        {countdown}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-neutral-600">
                  <div className="flex items-center gap-2">
                    <span>ETA {eta ?? '--:--'}</span>
                    <span>
                      RTA{' '}
                      <span
                        className={
                          isDelayedRta
                            ? 'font-bold text-[#DC2626]'
                            : 'font-normal text-neutral-900'
                        }
                      >
                        {rta ?? eta ?? '--:--'}
                      </span>
                    </span>
                    {arr.platformLabel && (
                      <span className="rounded bg-neutral-200/70 px-1 py-0.2 text-[9px] font-semibold text-neutral-700">
                        {arr.platformLabel}
                      </span>
                    )}
                    {arr.isPassed && <span className="text-neutral-400">Passato</span>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canRemind && targetMs && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddReminder?.(arr.line, title, targetMs);
                        }}
                        className="inline-flex items-center gap-0.5 rounded-full border border-neutral-200 bg-white px-1.5 py-0.5 font-sans text-[9px] font-medium text-neutral-600 hover:border-neutral-400 hover:text-neutral-900 cursor-pointer"
                        title="Avvisami 3 minuti prima della partenza"
                      >
                        <Bell className="h-2.5 w-2.5" />
                        Avvisa
                      </button>
                    )}
                    <span
                      className={`font-sans font-semibold ${
                        delay.tone === 'cancelled' || delay.tone === 'late'
                          ? 'text-[#DC2626]'
                          : delay.tone === 'early'
                            ? 'text-[#7C3AED]'
                            : 'text-[#15803D]'
                      }`}
                    >
                      {delay.label}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
