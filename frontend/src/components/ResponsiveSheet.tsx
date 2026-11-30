import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

export type SheetSnap = 'peek' | 'half' | 'full';

export function getSnapHeights(viewportH: number): Record<SheetSnap, number> {
  const safeH = Math.max(420, viewportH || 780);
  return {
    peek: Math.min(116, Math.max(88, Math.round(safeH * 0.14))),
    half: Math.round(safeH * 0.43),
    full: Math.round(safeH * 0.92),
  };
}

export function resolveSheetDragTarget(target: EventTarget | null): {
  isHandle: boolean;
  isGrabber: boolean;
} {
  const isEl =
    typeof target === 'object' &&
    target !== null &&
    ((typeof Element !== 'undefined' && target instanceof Element) ||
      typeof (target as Element).closest === 'function');
  if (!isEl) {
    return { isHandle: false, isGrabber: false };
  }
  const el = target as Element;
  if (el.closest('[data-sheet-grabber]')) {
    return { isHandle: true, isGrabber: true };
  }
  const headerEl = el.closest('[data-sheet-header]');
  if (!headerEl) {
    return { isHandle: false, isGrabber: false };
  }
  if (
    el.closest(
      'button, a, input, select, textarea, label, [role="button"], [data-no-sheet-drag]',
    )
  ) {
    return { isHandle: false, isGrabber: false };
  }
  return { isHandle: true, isGrabber: false };
}

export function resolveMobileSheetSnap(params: {
  startSnap: SheetSnap;
  currentHeight: number;
  velocityPxPerMs: number;
  viewportH: number;
  canDismiss: boolean;
}): SheetSnap | 'dismiss' {
  const { startSnap, currentHeight, velocityPxPerMs, viewportH, canDismiss } = params;
  const heights = getSnapHeights(viewportH);

  // Positive velocity means dragging downward (decreasing sheet height)
  if (velocityPxPerMs > 0.38) {
    if (canDismiss && (startSnap === 'peek' || currentHeight < heights.peek * 0.92)) {
      return 'dismiss';
    }
    return startSnap === 'full' && currentHeight > heights.half ? 'half' : 'peek';
  }

  // Negative velocity means flicking upward (increasing sheet height)
  if (velocityPxPerMs < -0.38) {
    return startSnap === 'peek' && currentHeight < heights.half ? 'half' : 'full';
  }

  if (canDismiss && currentHeight < heights.peek * 0.65) {
    return 'dismiss';
  }

  const ordered: Array<[SheetSnap, number]> = [
    ['peek', heights.peek],
    ['half', heights.half],
    ['full', heights.full],
  ];
  let best: SheetSnap = 'half';
  let bestDist = Infinity;
  for (const [snap, h] of ordered) {
    const d = Math.abs(currentHeight - h);
    if (d < bestDist) {
      bestDist = d;
      best = snap;
    }
  }
  return best;
}

export function useMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 768;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  return isMobile;
}

interface MobileSheetContextValue {
  isMobile: boolean;
  snap: SheetSnap;
  requestSnap: (snap: SheetSnap) => void;
}

const MobileSheetContext = createContext<MobileSheetContextValue>({
  isMobile: false,
  snap: 'half',
  requestSnap: () => {},
});

export function useMobileSheet(): MobileSheetContextValue {
  return useContext(MobileSheetContext);
}

interface ResponsiveSheetProps {
  children: ReactNode;
  onClose?: () => void;
  initialSnap?: SheetSnap;
  snap?: SheetSnap;
  onSnapChange?: (snap: SheetSnap) => void;
  forcedSnap?: SheetSnap | null;
  fitContent?: boolean;
  ariaLabel?: string;
  desktopClassName?: string;
}

const DEFAULT_DESKTOP_CLASS =
  'liquid-glass-sheet pointer-events-auto fixed top-3 right-3 z-30 flex max-h-[calc(100dvh-1.5rem)] w-[408px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-[26px] border text-[#1D1D1F] shadow-[0_16px_48px_rgba(15,23,42,0.16)]';

export function ResponsiveSheet({
  children,
  onClose,
  initialSnap = 'half',
  snap: controlledSnap,
  onSnapChange,
  forcedSnap = null,
  fitContent = false,
  ariaLabel,
  desktopClassName = DEFAULT_DESKTOP_CLASS,
}: ResponsiveSheetProps) {
  const isMobile = useMobileViewport();
  const [internalSnap, setInternalSnap] = useState<SheetSnap>(initialSnap);
  const [viewportH, setViewportH] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerHeight : 780,
  );
  const [entered, setEntered] = useState(false);
  const [exiting, setExiting] = useState(false);
  const closeTimerRef = useRef<number | null>(null);

  const triggerClose = useCallback(() => {
    if (!onClose) return;
    if (!isMobile) {
      onClose();
      return;
    }
    if (exiting) return;
    setExiting(true);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 260);
  }, [exiting, isMobile, onClose]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!onClose) return;
    const onDismiss = () => triggerClose();
    window.addEventListener('livetracking:dismiss-sheet', onDismiss);
    return () => window.removeEventListener('livetracking:dismiss-sheet', onDismiss);
  }, [onClose, triggerClose]);

  useEffect(() => {
    if (!isMobile) {
      setEntered(true);
      return;
    }
    setExiting(false);
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(raf);
  }, [isMobile]);
  const [dragHeight, setDragHeight] = useState<number | null>(null);

  const setSnap = useCallback(
    (updater: SheetSnap | ((prev: SheetSnap) => SheetSnap)) => {
      setInternalSnap((prev) => {
        const current = controlledSnap ?? prev;
        const next = typeof updater === 'function' ? updater(current) : updater;
        onSnapChange?.(next);
        return next;
      });
    },
    [controlledSnap, onSnapChange],
  );

  const snap = controlledSnap ?? internalSnap;

  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startY: number;
    startHeight: number;
    lastHeight: number;
    startSnap: SheetSnap;
    lastY: number;
    lastTime: number;
    velocityY: number;
    moved: boolean;
    isGrabber: boolean;
  } | null>(null);

  useEffect(() => {
    if (!isMobile || typeof window === 'undefined') return;
    const onResize = () => setViewportH(window.innerHeight);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isMobile]);

  useEffect(() => {
    if (forcedSnap) {
      setSnap(forcedSnap);
      setDragHeight(null);
    }
  }, [forcedSnap]);

  const snapHeights = getSnapHeights(viewportH);
  const activeSnap = forcedSnap ?? snap;
  const targetHeight = dragHeight ?? snapHeights[activeSnap];

  const handleSheetPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!isMobile) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const { isHandle, isGrabber } = resolveSheetDragTarget(e.target);
      if (!isHandle) return;
      if (isGrabber) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      const startHeight = snapHeights[activeSnap];
      dragStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        startY: e.clientY,
        startHeight,
        lastHeight: startHeight,
        startSnap: activeSnap,
        lastY: e.clientY,
        lastTime: performance.now(),
        velocityY: 0,
        moved: false,
        isGrabber,
      };
    },
    [activeSnap, isMobile, snapHeights],
  );

  const handleSheetPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const st = dragStateRef.current;
      if (!st || !st.active || e.pointerId !== st.pointerId) return;
      const deltaY = e.clientY - st.startY;
      if (!st.moved && Math.abs(deltaY) <= 5) {
        return;
      }
      if (!st.moved) {
        st.moved = true;
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Safari/synthetic pointer events without active pointer fall back gracefully.
          }
        }
      }
      const now = performance.now();
      const dt = Math.max(8, now - st.lastTime);
      st.velocityY = (e.clientY - st.lastY) / dt;
      st.lastY = e.clientY;
      st.lastTime = now;

      const minDrag = onClose ? 56 : snapHeights.peek;
      const nextH = Math.max(minDrag, Math.min(snapHeights.full + 18, st.startHeight - deltaY));
      st.lastHeight = nextH;
      setDragHeight(nextH);
    },
    [onClose, snapHeights.full, snapHeights.peek],
  );

  const handleSheetPointerEnd = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const st = dragStateRef.current;
      if (!st || !st.active || e.pointerId !== st.pointerId) return;
      dragStateRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }

      if (!st.moved) {
        setDragHeight(null);
        if (st.isGrabber) {
          setSnap((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'half'));
        }
        return;
      }

      const finalH = st.lastHeight || dragHeight || st.startHeight;
      setDragHeight(null);
      const resolved = resolveMobileSheetSnap({
        startSnap: st.startSnap,
        currentHeight: finalH,
        velocityPxPerMs: st.velocityY,
        viewportH,
        canDismiss: Boolean(onClose),
      });
      if (resolved === 'dismiss') {
        triggerClose();
      } else {
        setSnap(resolved);
      }
    },
    [dragHeight, setSnap, triggerClose, viewportH],
  );

  if (!isMobile) {
    return (
      <MobileSheetContext.Provider value={{ isMobile: false, snap: 'full', requestSnap: () => {} }}>
        <aside className={desktopClassName} aria-label={ariaLabel}>
          {children}
        </aside>
      </MobileSheetContext.Provider>
    );
  }

  const isDragging = dragHeight !== null;
  const cornerClass =
    !isDragging && activeSnap === 'full' ? 'rounded-t-[22px]' : 'rounded-t-[28px]';

  return (
    <MobileSheetContext.Provider
      value={{
        isMobile: true,
        snap: activeSnap,
        requestSnap: (nextSnap) => {
          setDragHeight(null);
          setSnap(nextSnap);
        },
      }}
    >
      <aside
        aria-label={ariaLabel}
        onPointerDown={handleSheetPointerDown}
        onPointerMove={handleSheetPointerMove}
        onPointerUp={handleSheetPointerEnd}
        onPointerCancel={handleSheetPointerEnd}
        style={
          fitContent && !isDragging && activeSnap === 'half'
            ? { maxHeight: `${targetHeight}px` }
            : { height: `${targetHeight}px` }
        }
        className={`liquid-glass-sheet pointer-events-auto fixed inset-x-0 bottom-0 z-30 flex w-full flex-col overflow-hidden border-t text-[#1D1D1F] pb-[env(safe-area-inset-bottom)] [&>*]:overscroll-contain after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-8 after:bg-white/80 will-change-[transform,height] ${cornerClass} ${
          entered && !exiting ? 'translate-y-0' : 'translate-y-full'
        } ${
          isDragging
            ? 'transition-none'
            : 'transition-[transform,height,max-height,border-radius] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
        }`}
      >
        {/* Native-feeling Grabber Bar */}
        <div
          data-sheet-grabber
          role="slider"
          aria-label="Trascina per ridimensionare la scheda"
          aria-valuemin={0}
          aria-valuemax={2}
          aria-valuenow={activeSnap === 'peek' ? 0 : activeSnap === 'half' ? 1 : 2}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              setSnap((prev) => (prev === 'peek' ? 'half' : 'full'));
            } else if (e.key === 'ArrowDown') {
              if (activeSnap === 'peek' && onClose) triggerClose();
              else setSnap((prev) => (prev === 'full' ? 'half' : 'peek'));
            }
          }}
          className="flex w-full shrink-0 touch-none items-center justify-center pt-2 pb-1 cursor-grab active:cursor-grabbing select-none"
        >
          <span className="h-1 w-9 rounded-full bg-neutral-400/55" />
        </div>

        {children}
      </aside>
    </MobileSheetContext.Provider>
  );
}
