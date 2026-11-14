import { Fuel, MapPin, X } from 'lucide-react';
import type { FuelPriceEntry, FuelStationRecord } from '../types';
import { getFuelBrandBadgeStyle, getFuelBrandLogoPath } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';

interface FuelStationCardProps {
  station: FuelStationRecord;
  extractedAt?: string;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onPlanFrom?: () => void;
  onPlanTo?: () => void;
  onShare?: () => void;
  onClose: () => void;
}

interface GroupedFuel {
  fuel: string;
  self?: FuelPriceEntry;
  servito?: FuelPriceEntry;
  unit: string;
}

function groupFuelPrices(prices: FuelPriceEntry[]): GroupedFuel[] {
  const byName = new Map<string, GroupedFuel>();
  for (const p of prices) {
    const key = p.fuel.trim().toLowerCase();
    const isMetano = /metano|cng|gnl|lng/i.test(p.fuel);
    const unit = isMetano ? '€/kg' : '€/L';
    let entry = byName.get(key);
    if (!entry) {
      entry = { fuel: p.fuel.trim(), unit };
      byName.set(key, entry);
    }
    if (p.isSelf) {
      if (!entry.self || p.price < entry.self.price) entry.self = p;
    } else {
      if (!entry.servito || p.price < entry.servito.price) entry.servito = p;
    }
  }
  return Array.from(byName.values());
}

export function FuelStationCard({
  station,
  extractedAt,
  isFavorite,
  onToggleFavorite,
  onPlanFrom,
  onPlanTo,
  onShare,
  onClose,
}: FuelStationCardProps) {
  const brandBadge = getFuelBrandBadgeStyle(station.brand);
  const grouped = groupFuelPrices(station.prices);
  const benzina = grouped.find((g) => /^benzina$/i.test(g.fuel));
  const gasolio = grouped.find((g) => /^gasolio$/i.test(g.fuel));
  const others = grouped.filter((g) => g !== benzina && g !== gasolio);

  const renderPrimaryTile = (
    label: string,
    item: GroupedFuel | undefined,
    palette: 'yellow' | 'green',
  ) => {
    const isYellow = palette === 'yellow';
    const boxCls = isYellow
      ? 'border-yellow-300 bg-yellow-50/95 text-yellow-950'
      : 'border-emerald-300 bg-emerald-50/95 text-emerald-950';
    const tagCls = isYellow
      ? 'bg-yellow-300/80 text-yellow-950'
      : 'bg-emerald-200/80 text-emerald-950';
    const subCls = isYellow ? 'text-yellow-900/75' : 'text-emerald-900/75';
    const main = item?.self ?? item?.servito;
    const isMainSelf = Boolean(item?.self);

    return (
      <div className={`rounded-xl border px-3 py-2.5 ${boxCls}`}>
        <div className="flex items-center justify-between gap-1">
          <span className="text-xs font-bold tracking-tight">{label}</span>
          {main && (
            <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${tagCls}`}>
              {isMainSelf ? 'Self' : 'Servito'}
            </span>
          )}
        </div>
        {main ? (
          <>
            <div className="mt-1 font-mono text-lg font-extrabold leading-none text-neutral-950">
              {main.price.toFixed(3)}{' '}
              <span className="text-[10px] font-medium text-neutral-600">{item?.unit}</span>
            </div>
            {item?.self && item?.servito ? (
              <div className={`mt-1 text-[10.5px] font-medium ${subCls}`}>
                Servito: <span className="font-mono font-semibold">{item.servito.price.toFixed(3)}</span>
              </div>
            ) : (
              <div className={`mt-1 text-[10px] ${subCls}`}>
                {main.updatedAt ? `Agg. ${main.updatedAt.split(' ')[0]}` : '—'}
              </div>
            )}
          </>
        ) : (
          <div className="mt-2 font-mono text-sm font-semibold text-neutral-400">—</div>
        )}
      </div>
    );
  };

  return (
    <aside className="pointer-events-auto fixed bottom-14 left-4 z-20 w-[364px] max-w-[calc(100vw-2rem)] max-h-[58vh] flex flex-col rounded-2xl border border-neutral-200 bg-[#ffffff] text-neutral-900 shadow-lg shadow-black/5">
      {/* Header */}
      <div className="border-b border-neutral-200 px-3.5 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {brandBadge ? (
                getFuelBrandLogoPath(brandBadge.key) ? (
                  <img
                    src={getFuelBrandLogoPath(brandBadge.key) ?? undefined}
                    alt={station.brand || brandBadge.text}
                    className="h-6 w-auto max-w-[46px] shrink-0 object-contain drop-shadow-2xs"
                  />
                ) : (
                  <span
                    className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-[11px] font-black tracking-tight shadow-2xs"
                    style={{
                      backgroundColor: brandBadge.bg,
                      color: brandBadge.textColor,
                      border: `1.5px solid ${brandBadge.border}`,
                    }}
                  >
                    {brandBadge.text}
                  </span>
                )
              ) : null}
              <span className="inline-flex items-center gap-1 rounded-full border border-yellow-400 bg-yellow-100 px-2 py-0.5 text-[10px] font-bold text-yellow-950">
                <Fuel className="h-3 w-3 text-yellow-700" />
                {station.brand || 'Distributore'}
              </span>
              {station.stationType && (
                <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600">
                  {station.stationType}
                </span>
              )}
            </div>
            <h3 className="mt-1 truncate text-sm font-semibold text-neutral-900">
              {station.name || station.brand}
            </h3>
            <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-neutral-600">
              <MapPin className="h-3 w-3 shrink-0 text-neutral-400" />
              <span className="truncate">
                {[station.address, station.city && station.province ? `${station.city} (${station.province})` : station.city]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </p>
            {station.operator && (
              <p className="truncate text-[10px] text-neutral-400">{station.operator}</p>
            )}
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
            />
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
            aria-label="Chiudi distributore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Fuel prices grid */}
      <div className="overflow-y-auto px-3 py-2.5 space-y-2">
        {station.prices.length === 0 ? (
          <div className="py-4 text-center text-xs text-neutral-500">
            Nessun prezzo comunicato di recente.
          </div>
        ) : (
          <>
            {/* Row 1: Benzina (Yellow) & Gasolio (Green) */}
            {(benzina || gasolio) && (
              <div className="grid grid-cols-2 gap-2">
                {renderPrimaryTile('Benzina', benzina, 'yellow')}
                {renderPrimaryTile('Gasolio', gasolio, 'green')}
              </div>
            )}

            {/* Row 2+: AdBlue, HVO, GPL, Metano & special fuels */}
            {others.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5">
                {others.map((item) => {
                  const main = item.self ?? item.servito;
                  if (!main) return null;
                  const isHvo = /hvo/i.test(item.fuel);
                  const isAdBlue = /adblue/i.test(item.fuel);
                  return (
                    <div
                      key={item.fuel}
                      className={`rounded-xl border px-2.5 py-2 ${
                        isAdBlue
                          ? 'border-sky-200 bg-sky-50/70'
                          : isHvo
                            ? 'border-lime-200 bg-lime-50/70'
                            : 'border-neutral-200 bg-neutral-50/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[11px] font-semibold text-neutral-900">
                          {item.fuel}
                        </span>
                        <span className="shrink-0 text-[9px] font-semibold uppercase text-neutral-500">
                          {item.self ? 'Self' : 'Serv.'}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-bold text-neutral-950">
                        {main.price.toFixed(3)}{' '}
                        <span className="text-[9.5px] font-normal text-neutral-500">{item.unit}</span>
                      </div>
                      {item.self && item.servito && (
                        <div className="text-[9.5px] text-neutral-500">
                          Servito: <span className="font-mono font-medium">{item.servito.price.toFixed(3)}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* MIMIT IODL 2.0 footer */}
      <div className="border-t border-neutral-200 px-3.5 py-2 text-[10px] text-neutral-500 flex items-center justify-between gap-2">
        <span>Fonte: MIMIT (IODL 2.0)</span>
        {extractedAt && <span className="font-mono">Estrazione {extractedAt}</span>}
      </div>
    </aside>
  );
}
