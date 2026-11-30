import {
  Activity,
  AlertTriangle,
  Clock,
  Droplets,
  ExternalLink,
  HeartPulse,
  MapPin,
  Navigation,
  Package,
  Phone,
  PlusSquare,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import type { EverydayPoiCategory, EverydayPoiRecord } from '../types';
import { ResponsiveSheet } from './ResponsiveSheet';

interface EverydayPoiCardProps {
  poi: EverydayPoiRecord;
  onPlanTo?: (poi: EverydayPoiRecord) => void;
  onClose: () => void;
}

const CATEGORY_META: Record<
  EverydayPoiCategory,
  { label: string; badgeCls: string; icon: typeof Zap }
> = {
  ev: { label: 'Ricarica EV', badgeCls: 'border-emerald-200 bg-emerald-50 text-emerald-700', icon: Zap },
  air: { label: 'Qualità Aria IoT', badgeCls: 'border-sky-200 bg-sky-50 text-sky-700', icon: Wind },
  traffic: { label: 'Sensore Traffico', badgeCls: 'border-amber-200 bg-amber-50 text-amber-800', icon: Activity },
  locker: { label: 'Locker / Pacchi', badgeCls: 'border-yellow-200 bg-yellow-50 text-yellow-800', icon: Package },
  alert: { label: 'Allerta / Sisma', badgeCls: 'border-red-200 bg-red-50 text-red-700', icon: AlertTriangle },
  pharmacy: { label: 'Farmacia', badgeCls: 'border-green-200 bg-green-50 text-green-700', icon: PlusSquare },
  aed: { label: 'Defibrillatore DAE', badgeCls: 'border-rose-200 bg-rose-50 text-rose-700', icon: HeartPulse },
  water: { label: 'Acqua Potabile', badgeCls: 'border-cyan-200 bg-cyan-50 text-cyan-700', icon: Droplets },
};

const METRIC_LABELS: Record<string, string> = {
  capacity: 'Prese / Capacità',
  power: 'Potenza',
  provider: 'Gestore',
  operator: 'Operatore',
  pm25: 'PM2.5 (µg/m³)',
  pm10: 'PM10 (µg/m³)',
  temperatureC: 'Temperatura (°C)',
  humidityPct: 'Umidità (%)',
  speedKmh: 'Velocità media (km/h)',
  flowVehPerHour: 'Flusso (veic/h)',
  magnitude: 'Magnitudo',
  depthKm: 'Profondità (km)',
  h24: 'Aperto 24/7',
  indoor: 'Interno edificio',
  fee: 'Tariffa',
};

export function EverydayPoiCard({ poi, onPlanTo, onClose }: EverydayPoiCardProps) {
  const meta = CATEGORY_META[poi.category] ?? CATEGORY_META.ev;
  const Icon = meta.icon;
  const metricEntries = Object.entries(poi.metrics ?? {}).filter(
    ([, val]) => val !== null && val !== undefined && val !== '',
  );

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" ariaLabel={poi.title}>
      <div
        data-sheet-header
        className="border-b border-neutral-100 px-3.5 py-2.5 sm:px-5 sm:py-4 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${meta.badgeCls}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {meta.label}
              </span>
              {poi.badge && (
                <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1D1D1F]">
                  {poi.badge}
                </span>
              )}
            </div>

            <h2 className="mt-2.5 text-[18px] font-semibold tracking-tight text-[#1D1D1F] break-words">
              {poi.title}
            </h2>
            {poi.subtitle && (
              <p className="mt-0.5 text-[13px] text-[#6E6E73] break-words">{poi.subtitle}</p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi scheda"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {onPlanTo && (
          <button
            type="button"
            onClick={() => onPlanTo(poi)}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#007AFF] px-4 py-3 text-[13.5px] font-semibold text-white shadow-xs transition hover:bg-[#0066D6] cursor-pointer"
          >
            <Navigation className="h-4 w-4" />
            Calcola percorso fino a qui
          </button>
        )}

        <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/70 p-3.5 space-y-2.5 text-[12.5px]">
          {poi.address && (
            <div className="flex items-start gap-2 text-[#1D1D1F]">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#6E6E73]" />
              <span>{poi.address}</span>
            </div>
          )}
          {poi.openingHours && (
            <div className="flex items-start gap-2 text-[#1D1D1F]">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[#6E6E73]" />
              <span>{poi.openingHours}</span>
            </div>
          )}
          {poi.phone && (
            <div className="flex items-center gap-2 text-[#1D1D1F]">
              <Phone className="h-4 w-4 shrink-0 text-[#6E6E73]" />
              <span>{poi.phone}</span>
            </div>
          )}
          <div className="text-[11.5px] text-[#6E6E73] tabular-nums">
            {poi.lat.toFixed(5)}, {poi.lon.toFixed(5)} · Fonte: {poi.source}
          </div>
        </div>

        {metricEntries.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {metricEntries.map(([key, val]) => {
              const label = METRIC_LABELS[key] ?? key;
              const formatted =
                typeof val === 'boolean' ? (val ? 'Sì' : 'No') : String(val);
              return (
                <div
                  key={key}
                  className="rounded-xl border border-neutral-200/80 bg-white px-3 py-2"
                >
                  <div className="text-[10.5px] font-medium text-[#6E6E73]">{label}</div>
                  <div className="mt-0.5 truncate text-[13px] font-semibold text-[#1D1D1F] tabular-nums">
                    {formatted}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {poi.url && (
          <a
            href={poi.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#007AFF] hover:underline"
          >
            Apri dettaglio fonte ufficiale
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </ResponsiveSheet>
  );
}
