import { useRef, useState } from 'react';
import { Clock, ExternalLink, MapPin, Navigation, RefreshCw, SquareParking, X } from 'lucide-react';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { ParkingRecord } from '../types';
import {
  FloatingGlassToolbar,
  FloatingUtilityButtons,
  useScrollCompact,
} from './FloatingGlassToolbar';
import { ResponsiveSheet } from './ResponsiveSheet';

interface ParkingCardProps {
  parking: ParkingRecord;
  onUpdateParking?: (updated: ParkingRecord) => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onClose: () => void;
}

function formatUpdatedAt(raw?: string): string | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toLocaleString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return raw;
}

export function ParkingCard({
  parking,
  onUpdateParking,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onClose,
}: ParkingCardProps) {
  const [refreshing, setRefreshing] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const compactActions = useScrollCompact(scrollRef);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const res = await fetch(`${API_HTTP_BASE}/api/parkings/${encodeURIComponent(parking.id)}`);
      if (res.ok) {
        const data = (await res.json()) as { parking?: ParkingRecord };
        if (data.parking) onUpdateParking?.(data.parking);
      }
    } catch {
      // ignore transient error
    } finally {
      setRefreshing(false);
    }
  };

  const statusMeta =
    parking.availability === 'full'
      ? {
          label: 'Completo',
          pillClass: 'border-red-300 bg-red-50 text-red-800',
          barClass: 'bg-red-500',
          freeClass: 'text-red-600',
        }
      : parking.availability === 'low'
        ? {
            label: 'Pochi posti',
            pillClass: 'border-amber-300 bg-amber-50 text-amber-800',
            barClass: 'bg-amber-500',
            freeClass: 'text-amber-600',
          }
        : {
            label: 'Disponibile',
            pillClass: 'border-emerald-300 bg-emerald-50 text-emerald-800',
            barClass: 'bg-emerald-500',
            freeClass: 'text-emerald-600',
          };

  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${parking.lat},${parking.lon}`;
  const updatedText = formatUpdatedAt(parking.updatedAt);

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" fitContent ariaLabel="Dettagli parcheggio">
      {/* Header */}
      <div
        data-sheet-header
        className="border-b border-black/[0.06] px-3.5 py-2.5 sm:px-5 sm:py-4 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-900">
                <SquareParking className="h-3 w-3 text-[#007AFF]" />
                Parcheggio
              </span>
              <span className={`rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${statusMeta.pillClass}`}>
                {statusMeta.label}
              </span>
            </div>
            <h3 className="mt-2 truncate text-[16px] font-semibold tracking-tight text-[#1D1D1F]">{parking.name}</h3>
            <p className="mt-0.5 flex items-center gap-1 text-[12.5px] text-[#6E6E73]">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span className="truncate">
                {[parking.city, parking.address].filter(Boolean).join(' · ')}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi parcheggio"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="relative flex flex-1 min-h-0 flex-col">
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pt-3.5 pb-20 sm:px-5 space-y-3.5">
        {/* Live spot counters */}
        <div className="rounded-2xl border border-neutral-200/80 bg-neutral-50/80 p-3.5">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div>
              <div className="text-[11.5px] font-medium text-[#6E6E73]">
                Liberi
              </div>
              <div className={`tabular-nums text-[22px] font-bold ${statusMeta.freeClass}`}>
                {parking.freeSpots !== null ? parking.freeSpots.toLocaleString('it-IT') : 'N/D'}
              </div>
            </div>
            <div className="border-x border-neutral-200">
              <div className="text-[11.5px] font-medium text-[#6E6E73]">
                Occupati
              </div>
              <div className="tabular-nums text-[22px] font-bold text-[#1D1D1F]">
                {parking.occupiedSpots !== null
                  ? parking.occupiedSpots.toLocaleString('it-IT')
                  : 'N/D'}
              </div>
            </div>
            <div>
              <div className="text-[11.5px] font-medium text-[#6E6E73]">
                Totali
              </div>
              <div className="tabular-nums text-[22px] font-bold text-[#6E6E73]">
                {parking.totalSpots !== null ? parking.totalSpots.toLocaleString('it-IT') : 'N/D'}
              </div>
            </div>
          </div>

          {parking.occupancyPct !== null && (
            <div className="mt-3">
              <div className="mb-1 flex items-center justify-between text-[12px] text-[#6E6E73]">
                <span>Occupazione attuale</span>
                <span className="tabular-nums font-semibold text-[#1D1D1F]">
                  {parking.occupancyPct}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-neutral-200">
                <div
                  className={`h-full rounded-full transition-all ${statusMeta.barClass}`}
                  style={{ width: `${Math.min(100, Math.max(2, parking.occupancyPct))}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Details */}
        <div className="space-y-2 text-[12.5px] text-[#6E6E73]">
          {parking.operator && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-neutral-400">Gestore</span>
              <span className="font-medium text-[#1D1D1F] text-right">{parking.operator}</span>
            </div>
          )}
          {parking.schedule && (
            <div className="flex items-start justify-between gap-2">
              <span className="text-neutral-400 shrink-0">Orario</span>
              <span className="font-medium text-[#1D1D1F] text-right">{parking.schedule}</span>
            </div>
          )}
          {parking.tariffs && (
            <div className="flex items-start justify-between gap-2">
              <span className="text-neutral-400 shrink-0">Tariffe</span>
              <span className="font-medium text-[#1D1D1F] text-right">{parking.tariffs}</span>
            </div>
          )}
          {updatedText && (
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-neutral-400">
                <Clock className="h-3.5 w-3.5" />
                Aggiornato
              </span>
              <span className="tabular-nums text-[12px] text-[#6E6E73]">{updatedText}</span>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2 text-[12.5px] font-medium text-[#1D1D1F] transition hover:bg-neutral-100 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Aggiorna</span>
          </button>
          <a
            href={mapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#007AFF] px-3.5 py-2 text-[12.5px] font-medium text-white transition hover:bg-[#0066D6]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Naviga</span>
          </a>
        </div>
        </div>

        <FloatingGlassToolbar
          compact={compactActions}
          leading={
            onPlanTo ? (
              <button
                type="button"
                onClick={onPlanTo}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[#007AFF] px-4 text-[13.5px] font-semibold text-white shadow-[0_10px_24px_rgba(0,122,255,0.34)] transition hover:bg-[#0066D6] active:scale-95 cursor-pointer md:h-10 md:text-[13px]"
              >
                <Navigation className="h-4 w-4 shrink-0" />
                <span
                  className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    compactActions ? 'max-w-0 opacity-0 -ml-1.5' : 'max-w-[90px] opacity-100'
                  }`}
                >
                  Vai
                </span>
              </button>
            ) : undefined
          }
          trailing={
            <FloatingUtilityButtons
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onShare={onShare}
              coords={{ lat: parking.lat, lon: parking.lon }}
            />
          }
        />
      </div>
    </ResponsiveSheet>
  );
}
