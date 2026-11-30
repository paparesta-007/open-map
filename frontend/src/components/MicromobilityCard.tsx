import { BatteryCharging, Bike, ExternalLink, MapPin, Navigation, X, Zap } from 'lucide-react';
import type { MicromobilityRecord } from '../types';
import { getMicromobilityBrandAccent } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';
import { ResponsiveSheet } from './ResponsiveSheet';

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
  car: 'Auto in sharing',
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
    <ResponsiveSheet onClose={onClose} initialSnap="half" fitContent ariaLabel="Dettagli micromobilità">
      {/* Header */}
      <div
        data-sheet-header
        className="border-b border-neutral-100 px-3.5 py-2.5 sm:px-5 sm:py-4 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-bold shadow-2xs"
                style={{
                  backgroundColor: accent.bg,
                  color: accent.fg,
                  border: `1.5px solid ${accent.border}`,
                }}
              >
                <Zap className="h-3 w-3" />
                {item.operator}
              </span>
              <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-medium text-[#6E6E73]">
                {item.city}
              </span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700">
                Live
              </span>
            </div>
            <h2 className="mt-2 truncate text-[16px] font-semibold tracking-tight text-[#1D1D1F]">
              {item.name || CATEGORY_LABELS[item.category]}
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[#6E6E73]">
              {CATEGORY_LABELS[item.category]}
            </p>
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
              coords={{ lat: item.lat, lon: item.lon }}
            />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
            title="Chiudi scheda micromobilità"
            aria-label="Chiudi scheda micromobilità"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live telemetry */}
      <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-[13px]">
        {item.category === 'station' ? (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-3 text-center">
              <div className="text-[11.5px] font-medium text-emerald-800">
                Bici libere
              </div>
              <div className="mt-1 tabular-nums text-[22px] font-bold text-emerald-700">
                {item.freeBikes ?? '—'}
              </div>
            </div>
            <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/80 p-3 text-center">
              <div className="text-[11.5px] font-medium text-[#6E6E73]">
                Stalli liberi
              </div>
              <div className="mt-1 tabular-nums text-[22px] font-bold text-[#1D1D1F]">
                {item.freeDocks ?? '—'}
              </div>
            </div>
            <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/80 p-3 text-center">
              <div className="text-[11.5px] font-medium text-[#6E6E73]">
                Capienza
              </div>
              <div className="mt-1 tabular-nums text-[22px] font-bold text-[#6E6E73]">
                {item.capacity ?? '—'}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/80 p-3.5">
            <div className="flex items-center justify-between text-[13px] font-medium text-[#1D1D1F]">
              <span className="inline-flex items-center gap-1.5">
                <BatteryCharging className="h-4 w-4 text-emerald-600" />
                Batteria e autonomia
              </span>
              <span className="tabular-nums font-semibold text-[#1D1D1F]">
                {item.batteryPct !== null ? `${item.batteryPct}%` : 'n/d'}
                {rangeKm ? ` · ~${rangeKm}` : ''}
              </span>
            </div>
            {item.batteryPct !== null && (
              <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-neutral-200">
                <div
                  className={`h-full rounded-full transition-all ${batteryColorClass(item.batteryPct)}`}
                  style={{ width: `${Math.max(4, Math.min(100, item.batteryPct))}%` }}
                />
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between text-[12px] text-[#6E6E73]">
          <span className="inline-flex items-center gap-1 tabular-nums">
            <MapPin className="h-3.5 w-3.5" />
            {item.lat.toFixed(5)}, {item.lon.toFixed(5)}
          </span>
          {updatedStr && <span>Agg. {updatedStr}</span>}
        </div>

        <div className="flex flex-wrap gap-2">
          {item.rentalUrl && (
            <a
              href={item.rentalUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#15803D] px-3.5 py-2 text-[12.5px] font-semibold text-white transition hover:bg-emerald-800"
            >
              <Bike className="h-4 w-4" />
              Sblocca con {item.operator}
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${item.lat},${item.lon}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2 text-[12.5px] font-medium text-[#1D1D1F] transition hover:bg-neutral-100"
          >
            <Navigation className="h-3.5 w-3.5" />
            Indicazioni
          </a>
        </div>
      </div>
    </ResponsiveSheet>
  );
}
