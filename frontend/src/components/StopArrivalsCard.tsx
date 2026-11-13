import { ArrowLeftRight, ArrowRight, Compass, MapPin, X } from 'lucide-react';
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
    <div className="pointer-events-auto fixed bottom-14 left-4 z-20 w-[372px] max-w-[calc(100vw-2rem)] max-h-[58vh] flex flex-col rounded-2xl border border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-lg shadow-black/5">
      {/* Header */}
      <div className="border-b border-neutral-200 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-700">
                <MapPin className="h-3 w-3 text-neutral-500" />
                Fermata #{code}
              </span>
              {data?.directionLabel && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-800 border border-emerald-200">
                  <Compass className="h-3 w-3" />
                  {data.directionLabel}
                </span>
              )}
            </div>
            <h3 className="mt-1 truncate text-sm font-semibold text-neutral-900">{title}</h3>
            {data?.desc && (
              <p className="truncate text-[10px] text-neutral-500">{data.desc}</p>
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

        {/* Twin / Opposite-direction platform switcher (20m-80m apart) */}
        {siblings.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleIncludeSiblings}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                includeSiblings
                  ? 'border-neutral-900 bg-neutral-900 text-white'
                  : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100'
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
                  className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50 cursor-pointer"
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
                    ? 'border-neutral-200 bg-neutral-50/75 hover:border-neutral-300 hover:bg-white cursor-pointer'
                    : 'border-neutral-100 bg-neutral-50/40 opacity-85 cursor-default'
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
                    <span className="flex min-w-0 items-center gap-1 truncate text-xs font-medium text-neutral-900">
                      <ArrowRight className="h-3 w-3 shrink-0 text-neutral-400" />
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
                      <span className="font-mono text-xs font-semibold text-neutral-900">
                        {countdown}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-neutral-500">
                  <div className="flex items-center gap-2">
                    {eta && <span>ETA {eta}</span>}
                    {rta && (
                      <span>
                        RTA <strong className="text-neutral-700">{rta}</strong>
                      </span>
                    )}
                    {arr.platformLabel && (
                      <span className="rounded bg-neutral-200/70 px-1 py-0.2 font-sans text-[9px] text-neutral-700">
                        {arr.platformLabel}
                      </span>
                    )}
                    {arr.isPassed && <span className="text-neutral-400">Passato</span>}
                  </div>
                  {delay.tone !== 'unknown' && (
                    <span
                      className={
                        delay.tone === 'ontime'
                          ? 'text-emerald-700'
                          : delay.tone === 'late'
                            ? 'text-orange-700'
                            : 'text-purple-700'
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
