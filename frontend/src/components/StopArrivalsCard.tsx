import { ArrowRight, Compass, ArrowLeftRight, MapPin, X } from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type { SiblingStopInfo, StopArrivalsResponse, StopSelection } from '../types';
import { formatClockTime, formatDelayStatus, formatEtaLabel } from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';

interface StopArrivalsCardProps {
  stop: StopSelection;
  data: StopArrivalsResponse | null;
  loading: boolean;
  selectedLine: string | null;
  includeSiblings: boolean;
  onToggleIncludeSiblings: () => void;
  onSelectLine: (line: string | null, feedId?: string) => void;
  onSwitchSiblingStop: (sib: SiblingStopInfo) => void;
  onSelectVehicle: (vehicleId: string) => void;
  onClose: () => void;
}

export function StopArrivalsCard({
  stop,
  data,
  loading,
  selectedLine,
  includeSiblings,
  onToggleIncludeSiblings,
  onSelectLine,
  onSwitchSiblingStop,
  onSelectVehicle,
  onClose,
}: StopArrivalsCardProps) {
  const allArrivals = data?.arrivals ?? [];
  const arrivals = selectedLine
    ? allArrivals.filter((a) => a.line.toUpperCase() === selectedLine.toUpperCase())
    : allArrivals;

  const title = data?.stopName || stop.stopName;
  const code = data?.stopCode || stop.stopCode || stop.stopId;
  const lines = data?.lines ?? [];
  const siblings = data?.siblingStops ?? [];

  return (
    <div className="pointer-events-auto fixed bottom-14 left-4 z-20 w-[372px] max-w-[calc(100vw-2rem)] max-h-[58vh] flex flex-col rounded-2xl border border-slate-200/90 bg-white/95 shadow-lg shadow-slate-900/5 backdrop-blur-md">
      {/* Header */}
      <div className="border-b border-slate-100 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                <MapPin className="h-3 w-3 text-slate-500" />
                Fermata #{code}
              </span>
              {data?.directionLabel && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700 border border-sky-200/70">
                  <Compass className="h-3 w-3" />
                  {data.directionLabel}
                </span>
              )}
            </div>
            <h3 className="mt-1 truncate text-sm font-semibold text-slate-900">{title}</h3>
            {data?.desc && (
              <p className="truncate text-[10px] text-slate-400">{data.desc}</p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="Chiudi fermata"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Twin / Opposite-direction platform switcher (20m-80m apart) */}
        {siblings.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleIncludeSiblings}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                includeSiblings
                  ? 'border-slate-800 bg-slate-800 text-white'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
              }`}
              title="Mostra insieme i mezzi di entrambe le direzioni"
            >
              <ArrowLeftRight className="h-2.5 w-2.5" />
              {includeSiblings ? 'Tutte le direzioni' : 'Solo questa banchina'}
            </button>

            {!includeSiblings &&
              siblings.slice(0, 2).map((sib) => (
                <button
                  key={sib.stopId}
                  type="button"
                  onClick={() => onSwitchSiblingStop(sib)}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-slate-300 hover:bg-slate-50 cursor-pointer"
                  title={
                    sib.headsigns.length > 0
                      ? `Direzione: ${sib.headsigns.join(', ')}`
                      : 'Passa alla fermata sul lato opposto'
                  }
                >
                  <span>
                    #{sib.stopCode || sib.stopId}
                    {sib.directionLabel ? ` · ${sib.directionLabel}` : ` (${sib.distanceMeters}m)`}
                  </span>
                </button>
              ))}
          </div>
        )}

        {/* Google Maps-style Line Filter Chips */}
        {lines.length > 0 && (
          <div className="mt-2.5 flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => onSelectLine(null, data?.feedId || stop.feedId)}
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                selectedLine === null
                  ? 'border-slate-800 bg-slate-800 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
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
                      ? 'border-slate-800 bg-slate-800 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  {line}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Arrivals list */}
      <div className="overflow-y-auto px-3 py-2.5 space-y-1.5">
        {loading && arrivals.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400 animate-pulse">
            Caricamento mezzi in arrivo...
          </div>
        ) : arrivals.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-500">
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
            const delay = formatDelayStatus(arr.delaySec);
            const clickable = Boolean(arr.vehicleId);

            return (
              <button
                key={`${arr.tripId || arr.line}-${arr.stopId || idx}-${idx}`}
                type="button"
                disabled={!clickable}
                onClick={() => arr.vehicleId && onSelectVehicle(arr.vehicleId)}
                className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                  clickable
                    ? 'border-slate-100 bg-slate-50/75 hover:border-slate-300 hover:bg-white cursor-pointer'
                    : 'border-slate-100/70 bg-slate-50/40 opacity-85 cursor-default'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${theme.badgeClass}`}
                    >
                      <VehicleGlyph type={arr.vehicleType} className="h-3 w-3" />
                      {arr.line}
                    </span>
                    <span className="flex min-w-0 items-center gap-1 truncate text-xs font-medium text-slate-800">
                      <ArrowRight className="h-3 w-3 shrink-0 text-slate-400" />
                      <span className="truncate">{arr.destination || 'In servizio'}</span>
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {arr.isLive && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse"
                        title="Posizione in tempo reale"
                      />
                    )}
                    {countdown && (
                      <span className="font-mono text-xs font-semibold text-slate-900">
                        {countdown}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                  <div className="flex items-center gap-2">
                    {eta && <span>ETA {eta}</span>}
                    {rta && (
                      <span>
                        RTA <strong className="text-slate-600">{rta}</strong>
                      </span>
                    )}
                    {arr.platformLabel && (
                      <span className="rounded bg-slate-200/70 px-1 py-0.2 font-sans text-[9px] text-slate-600">
                        {arr.platformLabel}
                      </span>
                    )}
                    {arr.isPassed && <span className="text-slate-400">Passato</span>}
                  </div>
                  {delay.tone !== 'unknown' && (
                    <span
                      className={
                        delay.tone === 'ontime'
                          ? 'text-emerald-600'
                          : delay.tone === 'late'
                            ? 'text-amber-600'
                            : 'text-sky-600'
                      }
                    >
                      {delay.label}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
