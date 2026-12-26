import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Car,
  Footprints,
  MapPin,
  Navigation,
  Radio,
} from 'lucide-react';
import type { DepartureReminder, TripLeg, TripOption } from '../types';
import { OperatorBadge, resolveOperatorLogo } from '../utils/operatorLogos';
import { formatClockTime, formatDelayBadge } from '../utils/routeFormatting';
import { PlatformBadge } from './PlatformBadge';

function formatDurationCompact(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '1 min';
  const totalMin = Math.max(1, Math.round(sec / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function countTransfers(option: TripOption): number {
  const transitLegs = option.legs.filter((l) => l.mode === 'transit').length;
  return Math.max(0, transitLegs - 1);
}

/**
 * Ensures Italo / Frecciarossa / regional train numbers are always shown prominently
 * even if leg.line only holds the brand name (e.g. "Italo").
 */
function resolveProminentServiceCode(leg: TripLeg): string {
  const rawLine = (leg.line || '').trim();
  const hasDigits = /\d/.test(rawLine);
  if (rawLine && hasDigits) return rawLine;

  const tripId = (leg.tripId || '').trim();
  if (tripId) {
    // Extract trailing/embedded 3–5 digit train number (e.g. "...9912..." or "IT9912")
    const m = tripId.match(/\b(?:IT|FR|FA|FB|IC|EC|RV|REG)?\s*(\d{3,5})\b/i);
    if (m?.[1]) {
      const opUpper = `${leg.operator || ''} ${leg.source || ''} ${rawLine}`.toUpperCase();
      if (opUpper.includes('ITALO') || opUpper.includes('NTV')) return `Italo ${m[1]}`;
      if (rawLine) return `${rawLine} ${m[1]}`;
      return m[1];
    }
  }
  return rawLine || (leg.vehicleType === 'train' ? 'Treno' : leg.operator || 'Mezzo');
}

interface VehicleArt {
  src: string;
  label: string;
  accent: string;
  isJpgWhiteBg?: boolean;
  isFullScene?: boolean;
}

/**
 * Maps any real TripLeg to a copyright-free vehicle illustration (pure white bg, zero skyline).
 */
export function resolveLegVehicleArt(leg: TripLeg): VehicleArt | null {
  if (leg.mode === 'walk') {
    return {
      src: '/vehicles/walking.jpg',
      label: 'A piedi',
      accent: '#475569',
      isJpgWhiteBg: true,
    };
  }
  if (leg.mode === 'car') {
    return {
      src: '/vehicles/car.jpg',
      label: 'Auto',
      accent: '#2563EB',
      isJpgWhiteBg: true,
    };
  }
  if (leg.mode === 'bike' || leg.mode === 'micromobility') {
    return null;
  }

  const lineUpper = `${leg.line || ''} ${leg.headsign || ''} ${leg.tripId || ''}`.toUpperCase();
  const opUpper = `${leg.operator || ''} ${leg.source || ''}`.toUpperCase();
  const vType = leg.vehicleType;
  const serviceCode = resolveProminentServiceCode(leg);

  if (vType === 'train') {
    if (
      opUpper.includes('ITALO') ||
      opUpper.includes('NTV') ||
      /\bIT\s*\d/.test(lineUpper) ||
      /\bNTV\b/.test(lineUpper)
    ) {
      return {
        src: '/vehicles/italo_scene.jpg',
        label: serviceCode,
        accent: '#A60F2D',
        isFullScene: true,
      };
    }
    if (
      /\b(FR|FA|FB|FRECCIAROSSA|FRECCIARGENTO|FRECCIABIANCA|AV|TGV|EC|EN)\b/.test(lineUpper) ||
      lineUpper.startsWith('FR ') ||
      lineUpper.startsWith('FA ') ||
      lineUpper.startsWith('FB ')
    ) {
      return {
        src: '/vehicles/frecciarossa_scene.jpg',
        label: serviceCode,
        accent: '#DC2626',
        isFullScene: true,
      };
    }
    return {
      src: '/vehicles/regional_scene.jpg',
      label: serviceCode,
      accent: '#1E3A8A',
      isFullScene: true,
    };
  }

  if (vType === 'metro') {
    return {
      src: '/vehicles/metro_scene.jpg',
      label: serviceCode,
      accent: '#DB2777',
      isFullScene: true,
    };
  }

  if (vType === 'tram') {
    return {
      src: '/vehicles/tram_clean.jpg',
      label: serviceCode,
      accent: '#B85D43',
      isJpgWhiteBg: true,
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
        src: '/vehicles/flixbus_scene.jpg',
        label: serviceCode,
        accent: '#5FB800',
        isFullScene: true,
      };
    }
    return {
      src: '/vehicles/coach_scene.jpg',
      label: serviceCode,
      accent: '#1959EE',
      isFullScene: true,
    };
  }

  return {
    src: '/vehicles/coach_scene.jpg',
    label: serviceCode,
    accent: '#1959EE',
    isFullScene: true,
  };
}

interface JourneyStopStep {
  id: string;
  title: string;
  timeMs?: number;
  actionLabel: string;
  waitMinutes?: number;
  description: string;
  badgeText: string;
  accent: string;
  art: VehicleArt | null;
  leg: TripLeg;
  isTransit: boolean;
  isArrival?: boolean;
}

function buildJourneySteps(option: TripOption): JourneyStopStep[] {
  const steps: JourneyStopStep[] = [];
  const legs = option.legs;

  legs.forEach((leg, i) => {
    const art = resolveLegVehicleArt(leg);
    const isFirst = i === 0;
    const isLast = i === legs.length - 1;
    const prevLeg = i > 0 ? legs[i - 1] : null;
    const durStr = formatDurationCompact(leg.durationSec);

    if (leg.mode === 'walk') {
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || (isFirst ? 'Partenza' : 'Cambio'),
        timeMs: leg.departureMs,
        actionLabel: `${durStr} a piedi`,
        description: `Raggiungi ${leg.toName || 'la prossima fermata'}.`,
        badgeText: 'A piedi',
        accent: '#475569',
        art, // Dedicated walking illustration — never borrows next bus/train art
        leg,
        isTransit: false,
      });
    } else if (leg.mode === 'car') {
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || 'Partenza in auto',
        timeMs: leg.departureMs,
        actionLabel: `Auto · ${durStr}`,
        description: `Verso ${leg.toName || 'destinazione'}${leg.distanceMeters ? ` (${(leg.distanceMeters / 1000).toFixed(1)} km)` : ''}.`,
        badgeText: 'Auto',
        accent: '#0F172A',
        art: art,
        leg,
        isTransit: false,
      });
    } else if (leg.mode === 'bike' || leg.mode === 'micromobility') {
      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || 'Partenza',
        timeMs: leg.departureMs,
        actionLabel: durStr,
        description: `Verso ${leg.toName || 'destinazione'}.`,
        badgeText: leg.mode === 'bike' ? 'Bici' : 'Sharing',
        accent: '#15803D',
        art: null,
        leg,
        isTransit: false,
      });
    } else {
      const serviceCode = resolveProminentServiceCode(leg);
      const waitMin =
        prevLeg && prevLeg.arrivalMs && leg.departureMs
          ? Math.max(0, Math.round((leg.departureMs - prevLeg.arrivalMs) / 60_000))
          : null;
      const showWait = waitMin !== null && waitMin >= 1 ? waitMin : undefined;
      const stopsCount = leg.intermediateStops?.length ?? 0;
      const desc = [
        leg.headsign ? `Direzione ${leg.headsign}.` : '',
        `Arrivo a ${leg.toName}${leg.arrivalMs ? ` alle ${formatClockTime(leg.arrivalMs)}` : ''}`,
        stopsCount > 0 ? `(${stopsCount} fermate).` : '.',
      ]
        .filter(Boolean)
        .join(' ');

      steps.push({
        id: `leg-${i}`,
        title: leg.fromName || serviceCode,
        timeMs: leg.departureMs,
        actionLabel: showWait ? `Attesa ${showWait} min` : durStr,
        waitMinutes: showWait,
        description: desc,
        badgeText: serviceCode,
        accent: art?.accent || '#1959EE',
        art,
        leg,
        isTransit: true,
      });
    }

    if (isLast) {
      steps.push({
        id: `arr-${i}`,
        title: leg.toName || 'Arrivo',
        timeMs: leg.arrivalMs,
        actionLabel: 'Arrivo',
        description: `Destinazione raggiunta.`,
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
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const clamped = maxScroll > 0 ? Math.max(0, Math.min(1, scroller.scrollTop / maxScroll)) : 0;
      setProgress(clamped);

      // Switch active step strictly based on the rail pin position vs actual <li> top offsets
      if (clamped >= 0.96) {
        setCurrentIdx(steps.length - 1);
        return;
      }
      if (clamped <= 0.02) {
        setCurrentIdx(0);
        return;
      }
      const listHeight = listEl.offsetHeight;
      const pinOffsetPx = clamped * listHeight;
      const items = listEl.querySelectorAll<HTMLElement>('[data-step-idx]');
      let matched = 0;
      for (let i = 0; i < items.length; i++) {
        const dotCenter = items[i].offsetTop + 14;
        if (pinOffsetPx >= dotCenter) {
          matched = i;
        } else {
          break;
        }
      }
      setCurrentIdx((prev) => (prev === matched ? prev : matched));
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
  const shownArt = activeStep?.art ?? null;
  const activeAccent = activeStep?.accent ?? '#1959EE';
  const activeOpLogo =
    activeStep?.isTransit && activeStep.leg.vehicleType
      ? resolveOperatorLogo({
          vehicleType: activeStep.leg.vehicleType,
          operator: activeStep.leg.operator,
          line: activeStep.leg.line,
          feedId: activeStep.leg.source,
        })
      : null;

  const scrollToStep = (idx: number) => {
    const scroller = scrollContainerRef.current;
    const listEl = listRef.current;
    if (!scroller || !listEl) return;
    const targetNode = listEl.querySelector<HTMLElement>(`[data-step-idx="${idx}"]`);
    if (!targetNode) return;
    const targetTop = targetNode.offsetTop + listEl.offsetTop - 220;
    scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    setCurrentIdx(idx);
    setProgress(steps.length > 1 ? idx / (steps.length - 1) : 0);
  };

  return (
    <div className="pb-3 bg-white">
      {/* Top Switcher Strip with (n) transfer count next to duration */}
      <div className="sticky top-0 z-20 flex items-center gap-1.5 border-b border-black/[0.06] bg-white px-3 py-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full bg-black/[0.06] px-2.5 py-1 text-xs font-semibold text-[#1D1D1F] hover:bg-black/[0.1] cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Opzioni
        </button>
        <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
          {allOptions.slice(0, 6).map((opt) => {
            const active = opt.id === option.id;
            const nTransfers = countTransfers(opt);
            return (
              <button
                key={`sw-${opt.id}`}
                type="button"
                onClick={() => onSelectOption(opt)}
                title={nTransfers === 0 ? 'Diretto' : `${nTransfers} cambi`}
                className={`tnum min-h-[30px] shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#1959EE] text-white'
                    : 'text-[#56585E] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
                }`}
              >
                {formatDurationCompact(opt.totalDurationSec)} ({nTransfers})
              </button>
            );
          })}
        </div>
      </div>

      {/* Unified Vehicle + Background Scene (falls back to layered bg only for tram/walk/car) */}
      {(() => {
        const useFullScene = Boolean(shownArt?.isFullScene);
        const bgSrc = useFullScene
          ? null
          : activeStep?.leg.mode === 'walk'
            ? '/vehicles/bg_walk.jpg'
            : activeStep?.leg.mode === 'car'
              ? '/vehicles/bg_highway.jpg'
              : activeStep?.isTransit && activeStep.leg.vehicleType === 'tram'
                ? '/vehicles/bg_rail.jpg'
                : null;
        return (
      <div className="border-b border-black/[0.06] bg-white sticky top-[47px] z-10">
        <div className="relative flex h-[156px] sm:h-[192px] w-full flex-col items-center justify-end overflow-hidden px-4 py-2">
          {useFullScene && shownArt ? (
            <>
              <img
                key={shownArt.src}
                src={shownArt.src}
                alt={shownArt.label}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-300"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-white/55 via-white/15 to-transparent"
              />
            </>
          ) : (
            <>
              {bgSrc && (
                <>
                  <img
                    key={bgSrc}
                    src={bgSrc}
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-cover object-bottom opacity-70 transition-opacity duration-500"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/25 via-transparent to-white/65"
                  />
                </>
              )}
              {shownArt ? (
                <img
                  key={shownArt.src}
                  src={shownArt.src}
                  alt={shownArt.label}
                  className={`movia-ride relative z-[1] max-h-[96px] sm:max-h-[124px] w-[76%] object-contain object-bottom ${
                    shownArt.isJpgWhiteBg ? 'mix-blend-multiply' : ''
                  }`}
                />
              ) : (
                <div className="relative z-[1] mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#1959EE]/10 text-[#1959EE]">
                  {activeStep?.leg.mode === 'car' ? (
                    <Car className="h-7 w-7" />
                  ) : (
                    <Footprints className="h-7 w-7" />
                  )}
                </div>
              )}
            </>
          )}

          {/* Crisp Single-Row Caption: Logo + Service Number + Station + Platform */}
          <div className="relative z-[2] mt-1 flex max-w-full items-center gap-2 rounded-full bg-white/92 px-2.5 py-0.5 text-[12.5px] shadow-xs">
            {activeOpLogo?.iconUrl && <OperatorBadge info={activeOpLogo} size="xs" />}
            <span
              className="shrink-0 rounded-md px-2 py-0.5 text-[12px] font-bold text-white leading-tight whitespace-nowrap"
              style={{ backgroundColor: activeAccent }}
            >
              {activeStep?.badgeText}
            </span>
            <span
              key={activeStep?.id}
              className="truncate font-semibold tracking-tight text-[#1D1D1F]"
            >
              {activeStep?.title}
            </span>
            {activeStep?.isTransit &&
              !activeStep.isArrival &&
              (activeStep.leg.platformLabel ||
                activeStep.leg.confirmedPlatform ||
                activeStep.leg.scheduledPlatform) && (
                <PlatformBadge
                  platformLabel={activeStep.leg.platformLabel}
                  scheduledPlatform={activeStep.leg.scheduledPlatform}
                  confirmedPlatform={activeStep.leg.confirmedPlatform}
                  isPlatformConfirmed={activeStep.leg.isPlatformConfirmed}
                  compact
                />
              )}
          </div>
        </div>
      </div>
        );
      })()}

      {/* Flat Editorial Timeline with Prominent Train/Bus Numbers & Operator Logos */}
      <div
        ref={listRef}
        className="relative mx-4 mt-4 pl-8"
        style={{ ['--progress' as string]: String(progress) }}
      >
        <div
          aria-hidden="true"
          className="absolute left-[10px] top-3 bottom-3 w-[3px] -translate-x-1/2 rounded-full bg-[#D9E5FF]"
        >
          <span
            className="block w-full rounded-full transition-[height] duration-150"
            style={{
              height: `${Math.round(progress * 100)}%`,
              backgroundColor: activeAccent,
            }}
          />
          <i
            className="absolute left-1/2 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-[#1D1D1F] bg-white text-[#1D1D1F] shadow-sm transition-[top] duration-150"
            style={{ top: `${Math.round(progress * 100)}%` }}
          >
            <MapPin className="h-2.5 w-2.5" />
          </i>
        </div>

        <ol className="divide-y divide-black/[0.06] pb-2">
          {steps.map((step, i) => {
            const isCurrent = i === currentIdx;
            const delayInfo =
              step.isTransit && !step.isArrival
                ? formatDelayBadge(step.leg.boardingDeltaSec ?? step.leg.delaySec)
                : null;
            const opLogo =
              step.isTransit && step.leg.vehicleType
                ? resolveOperatorLogo({
                    vehicleType: step.leg.vehicleType,
                    operator: step.leg.operator,
                    line: step.leg.line,
                    feedId: step.leg.source,
                  })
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
                className={`relative py-3.5 transition-opacity duration-200 cursor-pointer ${
                  isCurrent ? 'opacity-100' : 'opacity-70 hover:opacity-100'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="absolute -left-[22px] top-5 h-2.5 w-2.5 -translate-x-1/2 rounded-full border-2 bg-white"
                  style={{ borderColor: isCurrent ? step.accent : '#1959EE' }}
                />

                {/* Row 1: Clock + Operator Logo + Prominent Train/Bus Number + Platform + Delay */}
                <div className="flex flex-wrap items-center gap-2">
                  {step.timeMs && (
                    <time className="tnum text-[15px] font-bold text-[#1D1D1F]">
                      {formatClockTime(step.timeMs)}
                    </time>
                  )}

                  {step.isTransit && !step.isArrival && (
                    <span className="inline-flex items-center gap-1.5">
                      {opLogo?.iconUrl && <OperatorBadge info={opLogo} size="xs" />}
                      <span
                        className="rounded-md px-2 py-0.5 text-[12px] font-extrabold text-white leading-tight whitespace-nowrap"
                        style={{ backgroundColor: step.accent }}
                      >
                        {step.badgeText}
                      </span>
                    </span>
                  )}

                  {step.isTransit && !step.isArrival && step.waitMinutes !== undefined && (
                    <span className="tnum rounded-full bg-amber-50 border border-amber-200/80 px-2 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap">
                      Attesa {step.waitMinutes} min
                    </span>
                  )}

                  {!step.isTransit && (
                    <span className="text-[12px] font-semibold text-[#56585E]">
                      {step.actionLabel}
                    </span>
                  )}

                  {step.isTransit &&
                    !step.isArrival &&
                    (step.leg.platformLabel ||
                      step.leg.confirmedPlatform ||
                      step.leg.scheduledPlatform) && (
                      <PlatformBadge
                        platformLabel={step.leg.platformLabel}
                        scheduledPlatform={step.leg.scheduledPlatform}
                        confirmedPlatform={step.leg.confirmedPlatform}
                        isPlatformConfirmed={step.leg.isPlatformConfirmed}
                        compact
                      />
                    )}

                  {delayInfo && (
                    <span
                      className={`text-[11.5px] font-semibold ${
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
                </div>

                {/* Row 2: Station Name */}
                <h3 className="mt-1 text-[16.5px] font-bold tracking-tight text-[#1D1D1F] leading-snug">
                  {step.title}
                </h3>

                {/* Row 3: Concise Copy */}
                <p className="mt-0.5 text-[12.5px] leading-snug text-[#56585E]">
                  {step.description}
                </p>

                {/* Row 4: Quiet Actions */}
                {step.isTransit && !step.isArrival && (canInspect || onAddReminder) && (
                  <div className="mt-2.5 flex items-center gap-2">
                    {canInspect && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectLegVehicle?.(step.leg);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#1959EE] px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-[#0F45C7] transition cursor-pointer"
                      >
                        {step.leg.vehicleId ? (
                          <Radio className="h-3 w-3 animate-pulse" />
                        ) : (
                          <Navigation className="h-3 w-3" />
                        )}
                        {step.leg.vehicleId ? 'Segui live' : 'Vedi corsa'}
                      </button>
                    )}
                    {onAddReminder &&
                      (() => {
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
                            className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#1D1D1F] hover:bg-black/[0.04] transition cursor-pointer"
                          >
                            <Bell className="h-3 w-3 text-amber-600" />
                            Avvisa
                          </button>
                        );
                      })()}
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
