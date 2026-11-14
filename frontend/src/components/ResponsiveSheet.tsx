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
    peek: Math.min(136, Math.max(106, Math.round(safeH * 0.19))),
    half: Math.round(safeH * 0.56),
    full: Math.round(safeH * 0.92),
  };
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
  ariaLabel?: string;
  desktopClassName?: string;
}

const DEFAULT_DESKTOP_CLASS =
  'pointer-events-auto fixed top-0 right-0 bottom-0 z-30 flex h-[100dvh] w-[416px] max-w-[100vw] flex-col border-l border-neutral-200/80 bg-white/95 text-[#1D1D1F] shadow-xl backdrop-blur-md';

export function ResponsiveSheet({
  children,
  onClose,
  initialSnap = 'half',
  snap: controlledSnap,
  onSnapChange,
  forcedSnap = null,
  ariaLabel,
  desktopClassName = DEFAULT_DESKTOP_CLASS,
}: ResponsiveSheetProps) {
  const isMobile = useMobileViewport();
  const [internalSnap, setInternalSnap] = useState<SheetSnap>(initialSnap);
  const [viewportH, setViewportH] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerHeight : 780,
  );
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
    startSnap: SheetSnap;
    lastY: number;
    lastTime: number;
    velocityY: number;
    moved: boolean;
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

  const handleGrabberPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!isMobile) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const startHeight = snapHeights[activeSnap];
      dragStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        startY: e.clientY,
        startHeight,
        startSnap: activeSnap,
        lastY: e.clientY,
        lastTime: performance.now(),
        velocityY: 0,
        moved: false,
      };
    },
    [activeSnap, isMobile, snapHeights],
  );

  const handleGrabberPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      if (!st || !st.active || e.pointerId !== st.pointerId) return;
      const deltaY = e.clientY - st.startY;
      if (Math.abs(deltaY) > 4) {
        st.moved = true;
      }
      const now = performance.now();
      const dt = Math.max(8, now - st.lastTime);
      st.velocityY = (e.clientY - st.lastY) / dt;
      st.lastY = e.clientY;
      st.lastTime = now;

      const minDrag = onClose ? 56 : snapHeights.peek;
      const nextH = Math.max(minDrag, Math.min(snapHeights.full + 18, st.startHeight - deltaY));
      setDragHeight(nextH);
    },
    [onClose, snapHeights.full, snapHeights.peek],
  );

  const handleGrabberPointerEnd = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      if (!st || !st.active || e.pointerId !== st.pointerId) return;
      dragStateRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }

      if (!st.moved) {
        setDragHeight(null);
        setSnap((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'half'));
        return;
      }

      const finalH = dragHeight ?? st.startHeight;
      setDragHeight(null);
      const resolved = resolveMobileSheetSnap({
        startSnap: st.startSnap,
        currentHeight: finalH,
        velocityPxPerMs: st.velocityY,
        viewportH,
        canDismiss: Boolean(onClose),
      });
      if (resolved === 'dismiss') {
        onClose?.();
      } else {
        setSnap(resolved);
      }
    },
    [dragHeight, onClose, viewportH],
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
    !isDragging && activeSnap === 'full' ? 'rounded-t-[18px]' : 'rounded-t-[26px]';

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
        style={{ height: `${targetHeight}px` }}
        className={`pointer-events-auto fixed inset-x-0 bottom-0 z-30 flex w-full flex-col border-t border-neutral-200/80 bg-white/95 text-[#1D1D1F] shadow-[0_-10px_32px_rgba(15,23,42,0.16)] backdrop-blur-xl pb-[env(safe-area-inset-bottom)] [&>*]:overscroll-contain after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-8 after:bg-white ${cornerClass} ${
          isDragging
            ? 'transition-none'
            : 'transition-[height,border-radius] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
        }`}
      >
        {/* Native-feeling Grabber Bar with generous 28px+ touch target */}
        <div
          data-sheet-grabber
          onPointerDown={handleGrabberPointerDown}
          onPointerMove={handleGrabberPointerMove}
          onPointerUp={handleGrabberPointerEnd}
          onPointerCancel={handleGrabberPointerEnd}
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
              if (activeSnap === 'peek' && onClose) onClose();
              else setSnap((prev) => (prev === 'full' ? 'half' : 'peek'));
            }
          }}
          className="flex w-full shrink-0 touch-none items-center justify-center pt-2.5 pb-1.5 cursor-grab active:cursor-grabbing select-none"
        >
          <span className="h-1 w-10 rounded-full bg-neutral-300/90" />
        </div>

        {children}
      </aside>
    </MobileSheetContext.Provider>
  );
}
