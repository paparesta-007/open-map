import { ArrowRight, MapPin, X } from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type { StopArrivalsResponse, StopSelection } from '../types';
import { formatClockTime, formatDelayStatus, formatEtaLabel } from '../utils/routeFormatting';
import { VehicleGlyph } from '../utils/vehicleIcons';

interface StopArrivalsCardProps {
  stop: StopSelection;
  data: StopArrivalsResponse | null;
  loading: boolean;
  onSelectVehicle: (vehicleId: string) => void;
  onClose: () => void;
}

export function StopArrivalsCard({
  stop,
  data,
  loading,
  onSelectVehicle,
  onClose,
}: StopArrivalsCardProps) {
  const arrivals = data?.arrivals ?? [];
  const title = data?.stopName || stop.stopName;

  return (
    <div className="pointer-events-auto fixed bottom-4 left-4 z-20 w-[356px] max-w-[calc(100vw-2rem)] max-h-[52vh] flex flex-col rounded-2xl border border-slate-200/90 bg-white/95 shadow-lg shadow-slate-900/5 backdrop-blur-md">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
            <MapPin className="h-3 w-3 text-slate-500" />
            Fermata · {stop.stopId}
          </div>
          <h3 className="mt-1 truncate text-sm font-semibold text-slate-900">{title}</h3>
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

      {/* Arrivals list */}
      <div className="overflow-y-auto px-3 py-2.5 space-y-1.5">
        {loading && arrivals.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400 animate-pulse">
            Caricamento mezzi in arrivo...
          </div>
        ) : arrivals.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-500">
            Nessun passaggio live rilevato per questa fermata al momento.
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
                key={`${arr.tripId || arr.line}-${idx}`}
                type="button"
                disabled={!clickable}
                onClick={() => arr.vehicleId && onSelectVehicle(arr.vehicleId)}
                className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                  clickable
                    ? 'border-slate-100 bg-slate-50/75 hover:border-slate-300 hover:bg-white cursor-pointer'
                    : 'border-slate-100/70 bg-slate-50/40 opacity-80 cursor-default'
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

                  {countdown && (
                    <span className="shrink-0 font-mono text-xs font-semibold text-slate-900">
                      {countdown}
                    </span>
                  )}
                </div>

                <div className="mt-1 flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                  <div className="flex items-center gap-2">
                    {eta && <span>ETA {eta}</span>}
                    {rta && (
                      <span>
                        RTA <strong className="text-slate-600">{rta}</strong>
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
