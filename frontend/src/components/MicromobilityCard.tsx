import { BatteryCharging, Bike, ExternalLink, MapPin, Navigation, X, Zap } from 'lucide-react';
import type { MicromobilityRecord } from '../types';
import { getMicromobilityBrandAccent } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';

interface MicromobilityCardProps {
  item: MicromobilityRecord;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onClose: () => void;
}

const CATEGORY_LABELS: Record<MicromobilityRecord['category'], string> = {
  scooter: 'Monopattino elettrico',
  ebike: 'Bicicletta elettrica',
  bike: 'Bicicletta',
  moped: 'Scooter elettrico',
  station: 'Stazione bike sharing',
};

function batteryColorClass(pct: number | null): string {
  if (pct === null) return 'bg-neutral-300';
  if (pct >= 55) return 'bg-emerald-500';
  if (pct >= 25) return 'bg-amber-500';
  return 'bg-red-500';
}

export function MicromobilityCard({
  item,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onClose,
}: MicromobilityCardProps) {
  const accent = getMicromobilityBrandAccent(item.brandKey);
  const updatedStr = item.updatedAt
    ? new Date(item.updatedAt).toLocaleTimeString('it-IT', {
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;
  const rangeKm =
    item.rangeMeters !== null && item.rangeMeters > 0
      ? `${(item.rangeMeters / 1000).toFixed(1)} km`
      : null;

  return (
    <aside className="pointer-events-auto fixed bottom-14 left-4 z-20 flex max-h-[58vh] w-[356px] max-w-[calc(100vw-2rem)] flex-col rounded-2xl border border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-lg shadow-black/5">
      {/* Header */}
      <div className="border-b border-neutral-200 px-3.5 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold shadow-2xs"
                style={{
                  backgroundColor: accent.bg,
                  color: accent.fg,
                  border: `1.5px solid ${accent.border}`,
                }}
              >
                <Zap className="h-3 w-3" />
                {item.operator}
              </span>
              <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-700">
                {item.city}
              </span>
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                GBFS Live
              </span>
            </div>
            <h2 className="mt-1.5 truncate text-sm font-bold text-neutral-900">
              {item.name || CATEGORY_LABELS[item.category]}
            </h2>
            <p className="mt-0.5 text-[11px] text-neutral-500">
              {CATEGORY_LABELS[item.category]}
            </p>
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
            />
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700"
            title="Chiudi scheda micromobilità"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live telemetry */}
      <div className="space-y-3 overflow-y-auto px-3.5 py-3 text-xs">
        {item.category === 'station' ? (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 text-center">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
                Bici libere
              </div>
              <div className="mt-1 font-mono text-xl font-bold text-emerald-800">
                {item.freeBikes ?? '—'}
              </div>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-2.5 text-center">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Stalli liberi
              </div>
              <div className="mt-1 font-mono text-xl font-bold text-neutral-800">
                {item.freeDocks ?? '—'}
              </div>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-2.5 text-center">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Capienza
              </div>
              <div className="mt-1 font-mono text-xl font-bold text-neutral-700">
                {item.capacity ?? '—'}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-neutral-200 bg-neutral-50/80 p-3">
            <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-700">
              <span className="inline-flex items-center gap-1.5">
                <BatteryCharging className="h-3.5 w-3.5 text-emerald-600" />
                Batteria & Autonomia
              </span>
              <span className="font-mono text-neutral-900">
                {item.batteryPct !== null ? `${item.batteryPct}%` : 'n/d'}
                {rangeKm ? ` · ~${rangeKm}` : ''}
              </span>
            </div>
            {item.batteryPct !== null && (
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-neutral-200">
                <div
                  className={`h-full rounded-full transition-all ${batteryColorClass(item.batteryPct)}`}
                  style={{ width: `${Math.max(4, Math.min(100, item.batteryPct))}%` }}
                />
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] text-neutral-500">
          <span className="inline-flex items-center gap-1 font-mono">
            <MapPin className="h-3 w-3" />
            {item.lat.toFixed(5)}, {item.lon.toFixed(5)}
          </span>
          {updatedStr && <span>Aggiornato {updatedStr}</span>}
        </div>

        <div className="flex flex-wrap gap-2">
          {item.rentalUrl && (
            <a
              href={item.rentalUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-[11px] font-semibold text-white transition hover:bg-emerald-700"
            >
              <Bike className="h-3.5 w-3.5" />
              Sblocca con {item.operator}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${item.lat},${item.lon}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11px] font-semibold text-neutral-700 transition hover:bg-neutral-100"
          >
            <Navigation className="h-3 w-3" />
            Indicazioni
          </a>
        </div>
      </div>
    </aside>
  );
}
