import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Car,
  Footprints,
  MapPin,
  Navigation,
  Radio,
  Sparkles,
} from 'lucide-react';
import type { DepartureReminder, TripLeg, TripOption } from '../types';
import { formatClockTime, formatDelayBadge } from '../utils/routeFormatting';

function formatDurationCompact(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '1 min';
  const totalMin = Math.max(1, Math.round(sec / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
import { VehicleGlyph } from '../utils/vehicleIcons';
import { PlatformBadge } from './PlatformBadge';

interface VehicleArt {
  src: string;
  label: string;
  accent: string;
  isJpgWhiteBg?: boolean;
}

/**
 * Maps any real TripLeg to a copyright-free editorial vehicle illustration
 * (matching the Movia landing page Journey style — colors only, zero brand text).
 */
export function resolveLegVehicleArt(leg: TripLeg): VehicleArt | null {
  if (leg.mode === 'walk' || leg.mode === 'bike' || leg.mode === 'car' || leg.mode === 'micromobility') {
    return null;
  }

  const lineUpper = `${leg.line || ''} ${leg.headsign || ''}`.toUpperCase();
  const opUpper = `${leg.operator || ''} ${leg.source || ''}`.toUpperCase();
  const vType = leg.vehicleType;

  // High-speed & intercity trains
  if (vType === 'train') {
    if (
      opUpper.includes('ITALO') ||
      opUpper.includes('NTV') ||
      /\bIT\s*\d/.test(lineUpper) ||
      /\bNTV\b/.test(lineUpper)
    ) {
      return {
        src: '/vehicles/italo.jpg',
        label: leg.line || 'Alta velocità',
        accent: '#A60F2D',
        isJpgWhiteBg: true,
      };
    }
    if (
      /\b(FR|FA|FB|FRECCIAROSSA|FRECCIARGENTO|FRECCIABIANCA|AV|TGV|EC|EN)\b/.test(lineUpper) ||
      lineUpper.startsWith('FR ') ||
      lineUpper.startsWith('FA ') ||
      lineUpper.startsWith('FB ')
    ) {
      return {
        src: '/frecciarossa.webp',
        label: leg.line || 'Alta velocità',
        accent: '#DC2626',
      };
    }
    return {
      src: '/vehicles/regional.jpg',
      label: leg.line || 'Treno',
      accent: '#1E3A8A',
      isJpgWhiteBg: true,
    };
  }

  if (vType === 'metro') {
    return {
      src: '/metro.webp',
      label: leg.line || 'Metro',
      accent: '#DB2777',
    };
  }

  if (vType === 'tram') {
    return {
      src: '/tram.webp',
      label: leg.line || 'Tram',
      accent: '#B85D43',
    };
  }

  if (vType === 'bus') {
    if (
      opUpper.includes('FLIX') ||
      opUpper.includes('BLABLA') ||
      opUpper.includes('ITABUS') ||
      /\b(N\d{3,4}|FLX)\b/.test(lineUpper)
    ) {
      return {
        src: '/vehicles/flixbus.jpg',
        label: leg.line || 'Pullman',
        accent: '#5FB800',
        isJpgWhiteBg: true,
      };
    }
    const isCoach =
      (leg.durationSec ?? 0) >= 45 * 60 ||
      opUpper.includes('MARINO') ||
      opUpper.includes('ARRIVA') ||
      opUpper.includes('SITA') ||
      opUpper.includes('COTRAL') ||
      opUpper.includes('AUTOGUIDOVIE');
    if (isCoach) {
      return {
        src: '/coach.webp',
        label: leg.line || 'Pullman',
        accent: '#1959EE',
      };
    }
    return {
      src: '/bus.webp',
      label: leg.line || 'Bus',
      accent: '#1959EE',
    };
  }

  return {
    src: '/coach.webp',
    label: leg.line || 'Mezzo',
    accent: '#1959EE',
  };
}

interface JourneyStopStep {
  id: string;
  title: string;
  timeMs?: number;
  actionLabel: string;
  description: string;
  badgeText: string;
  accent: string;
  art: VehicleArt | null;
  leg: TripLeg;
  isTransit: boolean;
  isArrival?: boolean;
  isTransfer?: boolean;
}

function buildJourneySteps(option: TripOption): JourneyStopStep[] {
  const steps: JourneyStopStep[] = [];
  const legs = option.legs;

  legs.forEach((leg, i) => {
    const art = resolveLegVehicleArt(leg);
    const isFirst = i === 0;
    const isLast = i === legs.length - 1;
    const prevLeg = i > 0 ? legs[i - 1] : null;
    const isTransfer = Boolean(prevLeg && prevLeg.mode === 'transit' && leg.mode === 'transit');
    const durStr = formatDurationCompact(leg.durationSec);

    if (leg.mode === 'walk') {
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || (isFirst ? 'Partenza' : 'Cambio'),
        timeMs: leg.departureMs,
        actionLabel: isFirst ? 'Partenza' : `${durStr} a piedi`,
        description: `Cammina fino a ${leg.toName || 'la prossima fermata'} (${Math.max(1, Math.round((leg.durationSec ?? 60) / 60))} min).`,
        badgeText: 'A piedi',
        accent: '#56585E',
        art:
          i + 1 < legs.length && legs[i + 1].mode === 'transit'
            ? resolveLegVehicleArt(legs[i + 1])
            : null,
        leg,
        isTransit: false,
      });
    } else if (leg.mode === 'car') {
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || 'Partenza in auto',
        timeMs: leg.departureMs,
        actionLabel: `Auto · ${durStr}`,
        description: `Guida verso ${leg.toName || 'destinazione'}${leg.distanceMeters ? ` (${(leg.distanceMeters / 1000).toFixed(1)} km)` : ''}.`,
        badgeText: 'Auto',
        accent: '#0F172A',
        art: null,
        leg,
        isTransit: false,
      });
    } else if (leg.mode === 'bike' || leg.mode === 'micromobility') {
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || 'Partenza',
        timeMs: leg.departureMs,
        actionLabel: `${durStr}`,
        description: `Prosegui verso ${leg.toName || 'destinazione'}.`,
        badgeText: leg.mode === 'bike' ? 'Bici' : 'Sharing',
        accent: '#15803D',
        art: null,
        leg,
        isTransit: false,
      });
    } else {
      const waitMin =
        prevLeg && prevLeg.arrivalMs && leg.departureMs
          ? Math.max(0, Math.round((leg.departureMs - prevLeg.arrivalMs) / 60_000))
          : null;
      const lineTitle = leg.line || (leg.vehicleType === 'train' ? 'Treno' : 'Mezzo');
      const stopsCount = leg.intermediateStops?.length ?? 0;
      const copyParts = [
        `Prendi ${lineTitle}${leg.headsign ? ` verso ${leg.headsign}` : ''}.`,
        `Arrivo a ${leg.toName}${leg.arrivalMs ? ` alle ${formatClockTime(leg.arrivalMs)}` : ''}`,
        stopsCount > 0 ? `(${stopsCount} fermate intermedie).` : '.',
      ];
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || lineTitle,
        timeMs: leg.departureMs,
        actionLabel: isFirst
          ? 'Partenza'
          : isTransfer && waitMin && waitMin > 0
            ? `${waitMin} min per il cambio`
            : durStr,
        description: copyParts.join(' '),
        badgeText: art?.label || lineTitle,
        accent: art?.accent || '#1959EE',
        art,
        leg,
        isTransit: true,
        isTransfer,
      });
    }

    if (isLast) {
      steps.push({
        id: `arr-${i}`,
        title: leg.toName || 'Arrivo',
        timeMs: leg.arrivalMs,
        actionLabel: 'Arrivo',
        description: `Sei arrivato a ${leg.toName || 'destinazione'}.`,
        badgeText: art?.label || (leg.mode === 'car' ? 'Auto' : 'Arrivo'),
        accent: art?.accent || '#1959EE',
        art,
        leg,
        isTransit: leg.mode === 'transit',
        isArrival: true,
      });
    }
  });

  return steps;
}

interface TripJourneyViewProps {
  option: TripOption;
  allOptions: TripOption[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onBack: () => void;
  onSelectOption: (opt: TripOption) => void;
  onInspectLegVehicle?: (leg: TripLeg) => void;
  onAddReminder?: (rem: DepartureReminder) => void;
}

export function TripJourneyView({
  option,
  allOptions,
  scrollContainerRef,
  onBack,
  onSelectOption,
  onInspectLegVehicle,
  onAddReminder,
}: TripJourneyViewProps) {
  const steps = useMemo(() => buildJourneySteps(option), [option]);
  const listRef = useRef<HTMLDivElement>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    setCurrentIdx(0);
    setProgress(0);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [option.id, scrollContainerRef]);

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    const listEl = listRef.current;
    if (!scroller || !listEl || steps.length <= 1) return;

    let raf = 0;
    const update = () => {
      raf = 0;
      const sRect = scroller.getBoundingClientRect();
      const lRect = listEl.getBoundingClientRect();
      const anchorY = sRect.top + Math.min(sRect.height * 0.62, 420);
      const raw = (anchorY - lRect.top) / Math.max(1, lRect.height);
      const clamped = Math.max(0, Math.min(1, raw));
      setProgress(clamped);
      const nextIdx = Math.round(clamped * (steps.length - 1));
      setCurrentIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    };

    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };

    update();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [scrollContainerRef, steps.length, option.id]);

  const activeStep = steps[currentIdx] ?? steps[0];
  const fallbackArt = useMemo(
    () => steps.find((s) => s.art !== null)?.art ?? null,
    [steps],
  );
  const shownArt = activeStep?.art ?? fallbackArt;
  const activeAccent = shownArt?.accent ?? activeStep?.accent ?? '#1959EE';

  const scrollToStep = (idx: number) => {
    const scroller = scrollContainerRef.current;
    const listEl = listRef.current;
    if (!scroller || !listEl) return;
    const targetNode = listEl.querySelector<HTMLElement>(`[data-step-idx="${idx}"]`);
    if (!targetNode) return;
    const targetTop = targetNode.offsetTop + listEl.offsetTop - 250;
    scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    setCurrentIdx(idx);
    setProgress(steps.length > 1 ? idx / (steps.length - 1) : 0);
  };

  return (
    <div className="pb-12">
      {/* Top Floating Liquid Glass Switcher Bar */}
      <div className="sticky top-0 z-20 px-3 pt-2 pb-1">
        <div className="liquid-glass-floating flex items-center gap-1.5 rounded-full p-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full bg-black/[0.06] px-2.5 py-1 text-xs font-semibold text-[#1D1D1F] hover:bg-black/[0.1] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Opzioni
          </button>
          <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
            {allOptions.slice(0, 6).map((opt) => {
              const active = opt.id === option.id;
              return (
                <button
                  key={`sw-${opt.id}`}
                  type="button"
                  onClick={() => onSelectOption(opt)}
                  className={`tnum min-h-[32px] shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                    active
                      ? 'bg-[#1959EE] text-white shadow-xs'
                      : 'bg-white/75 text-[#56585E] hover:bg-white hover:text-[#1D1D1F]'
                  }`}
                >
                  {formatDurationCompact(opt.totalDurationSec)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Exact Movia Window Scene × Liquid Glass (sticky as you scroll!) */}
      <div className="sticky top-[52px] z-10 mx-3 mt-1.5 overflow-hidden rounded-[26px] border border-white/80 bg-white/82 backdrop-blur-2xl shadow-[0_14px_34px_rgba(15,23,42,0.12)]">
        <div className="relative h-[182px] sm:h-[200px] w-full overflow-hidden flex flex-col items-center justify-end pb-3">
          {/* Horizontally Parallaxing Skyline from Landing Page */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-[-14%] top-0 bottom-7 opacity-40 transition-[background-position] duration-700 ease-out"
            style={{
              backgroundImage: 'url("/panorama.webp")',
              backgroundRepeat: 'no-repeat',
              backgroundSize: 'auto 100%',
              backgroundPosition: `${steps.length > 1 ? (currentIdx * 100) / (steps.length - 1) : 50}% center`,
              WebkitMaskImage: 'linear-gradient(90deg, transparent, black 16%, black 84%, transparent)',
              maskImage: 'linear-gradient(90deg, transparent, black 16%, black 84%, transparent)',
            }}
          />

          {/* Top Summary Pill */}
          <div className="absolute top-2.5 inset-x-3 flex items-center justify-between gap-2 text-[11.5px] font-semibold">
            <span className="liquid-glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[#1D1D1F] tnum">
              <Sparkles className="h-3 w-3 text-[#1959EE]" />
              {formatDurationCompact(option.totalDurationSec)}
            </span>
            <span className="liquid-glass-pill rounded-full px-2.5 py-1 text-[#56585E] tnum">
              {formatClockTime(option.departureMs)} – {formatClockTime(option.arrivalMs)}
            </span>
          </div>

          {/* Animated Sliding Vehicle Cutout */}
          {shownArt ? (
            <img
              key={shownArt.src}
              src={shownArt.src}
              alt={shownArt.label}
              className={`movia-ride relative z-[1] max-h-[108px] sm:max-h-[122px] w-[82%] object-contain object-bottom ${
                shownArt.isJpgWhiteBg ? 'mix-blend-multiply' : ''
              }`}
            />
          ) : (
            <div className="relative z-[1] mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#1959EE]/10 text-[#1959EE]">
              {activeStep?.leg.mode === 'car' ? (
                <Car className="h-8 w-8" />
              ) : (
                <Footprints className="h-8 w-8" />
              )}
            </div>
          )}

          {/* Movia Destination Pill */}
          <div className="relative z-[2] mt-1.5 flex max-w-[92%] items-center gap-2 rounded-full border border-white/90 bg-white/88 px-2.5 py-1 shadow-[0_6px_18px_rgba(15,23,42,0.10)] backdrop-blur-md">
            <span
              className="shrink-0 rounded-md px-2 py-0.5 text-[11.5px] font-bold text-white leading-tight"
              style={{ backgroundColor: activeAccent }}
            >
              {activeStep?.badgeText || shownArt?.label || 'Percorso'}
            </span>
            <span
              key={activeStep?.id}
              className="truncate text-[13px] font-semibold tracking-tight text-[#1D1D1F]"
            >
              {activeStep?.title}
            </span>
          </div>
        </div>
      </div>

      {/* Scroll-Synced Movia Rail & Interactive Step Cards */}
      <div
        ref={listRef}
        className="relative mx-4 mt-6 pl-10"
        style={{ ['--progress' as string]: String(progress) }}
      >
        {/* Rail Track Background + Animated Fill + Moving Pin */}
        <div
          aria-hidden="true"
          className="absolute left-[13px] top-3 bottom-3 w-[5px] -translate-x-1/2 rounded-full bg-[#D9E5FF]"
        >
          <span
            className="block w-full rounded-full transition-[height] duration-150"
            style={{
              height: `${Math.round(progress * 100)}%`,
              backgroundColor: activeAccent,
            }}
          />
          <i
            className="absolute left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-white shadow-[0_0_0_3px_white,0_4px_14px_rgba(25,89,238,0.45)] transition-[top,background-color] duration-150"
            style={{
              top: `${Math.round(progress * 100)}%`,
              backgroundColor: activeAccent,
            }}
          >
            <MapPin className="h-3.5 w-3.5" />
          </i>
        </div>

        <ol className="space-y-6 pb-20">
          {steps.map((step, i) => {
            const isCurrent = i === currentIdx;
            const delayInfo =
              step.isTransit && !step.isArrival
                ? formatDelayBadge(step.leg.boardingDeltaSec ?? step.leg.delaySec)
                : null;
            const canInspect = Boolean(
              step.isTransit &&
                !step.isArrival &&
                onInspectLegVehicle &&
                (step.leg.vehicleId || (step.leg.source && step.leg.tripId)),
            );

            return (
              <li
                key={step.id}
                data-step-idx={i}
                onClick={() => scrollToStep(i)}
                className={`relative rounded-2xl border p-3.5 transition-all duration-300 cursor-pointer ${
                  isCurrent
                    ? 'border-[#1959EE]/25 bg-white/92 shadow-[0_10px_28px_rgba(25,89,238,0.10)] backdrop-blur-xl'
                    : 'border-black/[0.06] bg-white/62 opacity-75 hover:opacity-100'
                }`}
              >
                {/* Node dot on rail */}
                <span
                  aria-hidden="true"
                  className="absolute -left-[27px] top-5 h-3.5 w-3.5 -translate-x-1/2 rounded-full border-[3px] bg-white transition-colors"
                  style={{ borderColor: isCurrent ? step.accent : '#1959EE' }}
                />

                <div className="flex flex-wrap items-center gap-2 text-[12px] font-semibold">
                  {step.timeMs && (
                    <time
                      className="tnum rounded-lg px-2 py-0.5 text-[13px] font-bold transition-colors"
                      style={{
                        backgroundColor: isCurrent ? step.accent : '#EDF3FF',
                        color: isCurrent ? '#FFFFFF' : '#1959EE',
                      }}
                    >
                      {formatClockTime(step.timeMs)}
                    </time>
                  )}
                  <span style={{ color: isCurrent ? step.accent : '#56585E' }}>
                    {step.actionLabel}
                  </span>
                  {delayInfo && (
                    <span
                      className={`text-[11px] font-semibold ${
                        delayInfo.tone === 'late' || delayInfo.tone === 'cancelled'
                          ? 'text-[#DC2626]'
                          : delayInfo.tone === 'early'
                            ? 'text-[#7C3AED]'
                            : 'text-[#15803D]'
                      }`}
                    >
                      {delayInfo.label}
                    </span>
                  )}
                  {step.isTransit &&
                    !step.isArrival &&
                    (step.leg.platformLabel || step.leg.confirmedPlatform || step.leg.scheduledPlatform) && (
                      <PlatformBadge
                        platformLabel={step.leg.platformLabel}
                        scheduledPlatform={step.leg.scheduledPlatform}
                        confirmedPlatform={step.leg.confirmedPlatform}
                        isPlatformConfirmed={step.leg.isPlatformConfirmed}
                        compact
                      />
                    )}
                </div>

                <h3
                  className="mt-1.5 text-[18px] font-bold tracking-tight leading-snug transition-colors"
                  style={{ color: isCurrent ? step.accent : '#111111' }}
                >
                  {step.title}
                </h3>

                <p className="mt-1 text-[13px] leading-relaxed text-[#56585E]">
                  <b className="text-[#111111]">{step.badgeText}.</b> {step.description}
                </p>

                {step.isTransit && !step.isArrival && (canInspect || onAddReminder) && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {canInspect && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectLegVehicle?.(step.leg);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#1959EE] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#0F45C7] transition cursor-pointer"
                      >
                        {step.leg.vehicleId ? (
                          <Radio className="h-3.5 w-3.5 animate-pulse" />
                        ) : (
                          <Navigation className="h-3.5 w-3.5" />
                        )}
                        {step.leg.vehicleId ? 'Segui mezzo live' : 'Vedi corsa'}
                      </button>
                    )}
                    {onAddReminder && (() => {
                      const depMs = step.leg.departureMs;
                      if (typeof depMs !== 'number' || depMs <= Date.now() + 60_000) return null;
                      return (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAddReminder({
                              id: `trip-${option.id}-${i}`,
                              line: step.leg.line || step.badgeText,
                              destination: step.leg.headsign || step.leg.toName,
                              stopName: step.leg.fromName,
                              targetMs: depMs,
                              notifyBeforeMin: 5,
                            });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-white px-3 py-1.5 text-[11.5px] font-semibold text-[#1D1D1F] hover:bg-black/[0.04] transition cursor-pointer"
                        >
                          <Bell className="h-3.5 w-3.5 text-amber-600" />
                          Avvisa
                        </button>
                      );
                    })()}
                  </div>
                )}

                {step.isTransit && !step.isArrival && step.leg.vehicleType && (
                  <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-[#8E8E93]">
                    <VehicleGlyph type={step.leg.vehicleType} className="h-3.5 w-3.5" />
                    <span>{step.leg.operator || step.leg.vehicleType}</span>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
