import { Bike, Camera, Fuel, MapPin, Plane, SquareParking } from 'lucide-react';
import { CATEGORY_THEMES } from '../config/theme';
import type { HoveredItemInfo } from '../types';
import { OperatorBadge, resolveOperatorLogo } from '../utils/operatorLogos';
import { VehicleGlyph } from '../utils/vehicleIcons';

export function HoverTooltip({ info }: { info: HoveredItemInfo | null }) {
  if (!info) return null;
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    !window.matchMedia('(hover: hover)').matches
  ) {
    return null;
  }

  const left = `${Math.min(window.innerWidth - 230, info.x + 14)}px`;
  const top = `${Math.max(12, info.y - 16)}px`;

  if (info.kind === 'airport') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <Plane className="h-3.5 w-3.5 shrink-0 text-[#E11D48]" />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-neutral-900">{info.name}</div>
          <div className="font-mono text-[10.5px] text-neutral-600">
            {info.iata}
            {info.city ? ` · ${info.city}` : ''} · Tabellone live
          </div>
        </div>
      </div>
    );
  }

  if (info.kind === 'stop') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <MapPin className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-neutral-900">{info.stopName}</div>
          {info.etaLabel && (
            <div className="text-[10.5px] text-neutral-600">{info.etaLabel}</div>
          )}
        </div>
      </div>
    );
  }

  if (info.kind === 'fuel') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <Fuel className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-neutral-900">{info.brand}</div>
          <div className="truncate font-mono text-[10.5px] text-neutral-600">
            {info.priceLabel ? `${info.priceLabel} · ` : ''}
            {info.name}
          </div>
        </div>
      </div>
    );
  }

  if (info.kind === 'webcam') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <Camera className="h-3.5 w-3.5 shrink-0 text-sky-600" />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-neutral-900">{info.title}</div>
          <div className="truncate text-[10.5px] text-neutral-600">
            {info.city ? `${info.city} · ` : ''}Webcam live
          </div>
        </div>
      </div>
    );
  }

  if (info.kind === 'parking') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <SquareParking className="h-3.5 w-3.5 shrink-0 text-blue-600" />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-neutral-900">{info.name}</div>
          <div className="truncate text-[10.5px] text-neutral-600">
            {[info.city, info.freeLabel || 'Parcheggio live'].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
    );
  }

  if (info.kind === 'micromobility') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <Bike className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-neutral-900">{info.title}</div>
          <div className="truncate text-[10.5px] text-neutral-600">
            {[info.operator, info.subtitle].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
    );
  }

  if (info.kind === 'everyday') {
    return (
      <div
        className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
        style={{ left, top }}
      >
        <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-600" />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-neutral-900">{info.title}</div>
          <div className="truncate text-[10.5px] text-neutral-600">
            {[info.badge, info.subtitle].filter(Boolean).join(' · ') || 'Clicca per dettagli'}
          </div>
        </div>
      </div>
    );
  }

  const { vehicle } = info;
  const theme = CATEGORY_THEMES[vehicle.type];
  const opLogo = resolveOperatorLogo({
    vehicleType: vehicle.type,
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: vehicle.meta?.routeId,
    routeId: vehicle.meta?.rawRouteId,
    source: vehicle.meta?.source,
  });
  const speedText =
    vehicle.type === 'aircraft' || vehicle.type === 'ship'
      ? `${Math.round(vehicle.speed * 1.94384)} kts`
      : `${Math.round(vehicle.speed * 3.6)} km/h`;

  return (
    <div
      className="pointer-events-none fixed z-30 flex items-center gap-2.5 liquid-glass-pill rounded-2xl px-3 py-2 text-neutral-900"
      style={{ left, top }}
    >
      {opLogo?.iconUrl ? (
        <OperatorBadge info={opLogo} size="sm" />
      ) : (
        <VehicleGlyph
          type={vehicle.type}
          isHelicopter={vehicle.meta?.isHelicopter}
          className="h-4 w-4 shrink-0"
        />
      )}
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-neutral-900">
            {vehicle.callsign}
          </span>
          {vehicle.speed > 0.5 && (
            <span className="font-mono text-[10.5px] text-neutral-500">{speedText}</span>
          )}
        </div>
        <div className="truncate text-[10.5px] text-neutral-600">
          {vehicle.meta?.operator || theme.singularLabel}
          {vehicle.meta?.city ? ` · ${vehicle.meta.city}` : ''}
        </div>
      </div>
    </div>
  );
}
