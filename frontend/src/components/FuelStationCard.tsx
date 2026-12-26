import { Fuel, MapPin, X } from 'lucide-react';
import type { FuelPriceEntry, FuelStationRecord } from '../types';
import { getFuelBrandBadgeStyle, getFuelBrandLogoPath } from '../utils/vehicleIcons';
import { CardActionBar } from './CardActionBar';
import { ResponsiveSheet } from './ResponsiveSheet';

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
      <div className={`rounded-xl sm:rounded-2xl border px-2.5 py-2 sm:px-3.5 sm:py-3 ${boxCls}`}>
        <div className="flex items-center justify-between gap-1">
          <span className="truncate text-[12px] sm:text-[13px] font-semibold tracking-tight">{label}</span>
          {main && (
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] sm:px-2 sm:text-[10.5px] font-semibold ${tagCls}`}>
              {isMainSelf ? 'Self' : 'Serv.'}
            </span>
          )}
        </div>
        {main ? (
          <>
            <div className="mt-1 tabular-nums text-[17px] sm:text-[20px] font-bold leading-none text-[#1D1D1F]">
              {main.price.toFixed(3)}{' '}
              <span className="text-[11px] sm:text-[12px] font-medium text-[#6E6E73]">{item?.unit}</span>
            </div>
            {item?.self && item?.servito ? (
              <div className={`mt-1 text-[11px] sm:text-[12px] font-medium ${subCls}`}>
                Serv.: <span className="tabular-nums font-semibold">{item.servito.price.toFixed(3)}</span>
              </div>
            ) : (
              <div className={`mt-1 text-[10.5px] sm:text-[11.5px] ${subCls}`}>
                {main.updatedAt ? `Agg. ${main.updatedAt.split(' ')[0].replace(/\/\d{4}$/, '')}` : '—'}
              </div>
            )}
          </>
        ) : (
          <div className="mt-1.5 tabular-nums text-[14px] sm:text-[15px] font-semibold text-neutral-400">—</div>
        )}
      </div>
    );
  };

  return (
    <ResponsiveSheet onClose={onClose} initialSnap="half" fitContent ariaLabel="Dettagli distributore">
      {/* Header */}
      <div
        data-sheet-header
        className="border-b border-black/[0.06] px-3.5 py-2.5 sm:px-5 sm:py-4 cursor-grab active:cursor-grabbing md:cursor-default"
      >
        <div className="flex items-start justify-between gap-3">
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
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-amber-950">
                <Fuel className="h-3 w-3 text-amber-700" />
                {station.brand || 'Distributore'}
              </span>
              {station.stationType && (
                <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11.5px] font-medium text-[#6E6E73]">
                  {station.stationType}
                </span>
              )}
            </div>
            <h3 className="mt-2 truncate text-[16px] font-semibold tracking-tight text-[#1D1D1F]">
              {station.name || station.brand}
            </h3>
            <p className="mt-0.5 flex items-center gap-1 truncate text-[12.5px] text-[#6E6E73]">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span className="truncate">
                {[station.address, station.city && station.province ? `${station.city} (${station.province})` : station.city]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </p>
            {station.operator && (
              <p className="mt-0.5 truncate text-[11.5px] text-[#6E6E73]">{station.operator}</p>
            )}
            <CardActionBar
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              onPlanFrom={onPlanFrom}
              onPlanTo={onPlanTo}
              onShare={onShare}
              coords={{ lat: station.lat, lon: station.lon }}
            />
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] transition hover:bg-black/[0.11] hover:text-[#1D1D1F] cursor-pointer"
            aria-label="Chiudi distributore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Fuel prices grid */}
      <div className="flex-1 overflow-y-auto px-4 py-3 sm:px-5 sm:py-4 space-y-2">
        {station.prices.length === 0 ? (
          <div className="py-4 text-center text-[13px] text-[#6E6E73]">
            Nessun prezzo comunicato di recente.
          </div>
        ) : (
          <>
            {/* Row 1: Benzina (Yellow) & Gasolio (Green) — 3-col compact if 1 extra fuel */}
            {(benzina || gasolio) && (
              <div
                className={`grid gap-2 ${
                  others.length === 1 && benzina && gasolio ? 'grid-cols-3' : 'grid-cols-2'
                }`}
              >
                {renderPrimaryTile('Benzina', benzina, 'yellow')}
                {renderPrimaryTile('Gasolio', gasolio, 'green')}
                {others.length === 1 && benzina && gasolio && (() => {
                  const item = others[0];
                  const main = item.self ?? item.servito;
                  if (!main) return null;
                  return (
                    <div
                      key={item.fuel}
                      className="rounded-xl sm:rounded-2xl border border-neutral-200/80 bg-neutral-50/80 px-2.5 py-2 sm:px-3.5 sm:py-3"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[12px] sm:text-[13px] font-semibold text-[#1D1D1F]">
                          {item.fuel}
                        </span>
                        <span className="shrink-0 text-[10px] font-medium text-[#6E6E73]">
                          {item.self ? 'Self' : 'Serv.'}
                        </span>
                      </div>
                      <div className="mt-1 tabular-nums text-[17px] sm:text-[20px] font-bold leading-none text-[#1D1D1F]">
                        {main.price.toFixed(3)}{' '}
                        <span className="text-[11px] font-medium text-[#6E6E73]">{item.unit}</span>
                      </div>
                      <div className="mt-1 text-[10.5px] sm:text-[11.5px] text-[#6E6E73]">
                        {item.self && item.servito
                          ? `Serv.: ${item.servito.price.toFixed(3)}`
                          : main.updatedAt
                            ? `Agg. ${main.updatedAt.split(' ')[0].replace(/\/\d{4}$/, '')}`
                            : '—'}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Row 2+: AdBlue, HVO, GPL, Metano & special fuels */}
            {(others.length > 1 || (!benzina && !gasolio && others.length > 0)) && (
              <div className="grid grid-cols-2 gap-2">
                {others.map((item) => {
                  const main = item.self ?? item.servito;
                  if (!main) return null;
                  const isHvo = /hvo/i.test(item.fuel);
                  const isAdBlue = /adblue/i.test(item.fuel);
                  return (
                    <div
                      key={item.fuel}
                      className={`rounded-xl sm:rounded-2xl border px-2.5 py-2 sm:px-3 sm:py-2.5 ${
                        isAdBlue
                          ? 'border-sky-200 bg-sky-50/70'
                          : isHvo
                            ? 'border-lime-200 bg-lime-50/70'
                            : 'border-neutral-200/80 bg-neutral-50/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[12px] sm:text-[12.5px] font-semibold text-[#1D1D1F]">
                          {item.fuel}
                        </span>
                        <span className="shrink-0 text-[10.5px] font-medium text-[#6E6E73]">
                          {item.self ? 'Self' : 'Serv.'}
                        </span>
                      </div>
                      <div className="mt-1 tabular-nums text-[16px] font-bold text-[#1D1D1F]">
                        {main.price.toFixed(3)}{' '}
                        <span className="text-[11px] font-normal text-[#6E6E73]">{item.unit}</span>
                      </div>
                      {item.self && item.servito && (
                        <div className="mt-0.5 text-[11px] text-[#6E6E73]">
                          Serv.: <span className="tabular-nums font-medium">{item.servito.price.toFixed(3)}</span>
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
      <div className="border-t border-black/[0.06] px-4 py-2 sm:px-5 sm:py-2.5 text-[11px] text-[#6E6E73] flex items-center justify-between gap-2">
        <span>Fonte MIMIT</span>
        {extractedAt && <span className="tabular-nums">{extractedAt}</span>}
      </div>
    </ResponsiveSheet>
  );
}
