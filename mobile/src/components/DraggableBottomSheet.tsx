import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  type ScaledSize,
} from 'react-native';

import { LIQUID_COLORS, liquidStyles } from '../theme/liquidGlass';

export type MobileSheetSnap = 'peek' | 'half' | 'full';

export function getMobileSnapHeights(viewportH: number): Record<MobileSheetSnap, number> {
  const safeH = Math.max(480, viewportH || 780);
  return {
    peek: Math.min(118, Math.max(92, Math.round(safeH * 0.145))),
    half: Math.round(safeH * 0.44),
    full: Math.round(safeH * 0.90),
  };
}

interface DraggableBottomSheetProps {
  visible: boolean;
  initialSnap?: MobileSheetSnap;
  forcedSnap?: MobileSheetSnap | null;
  onClose?: () => void;
  /**
   * Pinned header showing line badge, operator/vehicle image, and title.
   * Dragging on BOTH the grabber bar AND this header resizes/dismisses the sheet;
   * scrolling inside `children` ("sotto route") never drags the sheet.
   */
  header: React.ReactNode;
  children?: React.ReactNode;
}

export function DraggableBottomSheet({
  visible,
  initialSnap = 'half',
  forcedSnap = null,
  onClose,
  header,
  children,
}: DraggableBottomSheetProps) {
  const [windowH, setWindowH] = useState(() => Dimensions.get('window').height);
  const snaps = useMemo(() => getMobileSnapHeights(windowH), [windowH]);

  const [snap, setSnap] = useState<MobileSheetSnap>(initialSnap);
  const currentSnap = forcedSnap ?? snap;

  const heightAnim = useRef(new Animated.Value(snaps[currentSnap])).current;
  const activeHeightRef = useRef(snaps[currentSnap]);
  const dragStartHeightRef = useRef(snaps[currentSnap]);
  const snapRef = useRef<MobileSheetSnap>(currentSnap);
  snapRef.current = currentSnap;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const sub = Dimensions.addEventListener('change', ({ window }: { window: ScaledSize }) => {
      setWindowH(window.height);
    });
    return () => sub.remove();
  }, []);

  const animateToHeight = useCallback(
    (toValue: number, cb?: () => void) => {
      activeHeightRef.current = toValue;
      Animated.spring(heightAnim, {
        toValue,
        useNativeDriver: false,
        tension: 95,
        friction: 14,
      }).start(({ finished }) => {
        if (finished && cb) cb();
      });
    },
    [heightAnim],
  );

  const prevVisibleRef = useRef(visible);

  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setSnap(initialSnap);
    }
    prevVisibleRef.current = visible;
  }, [visible, initialSnap]);

  useEffect(() => {
    if (!visible) return;
    const nextH = snaps[currentSnap];
    animateToHeight(nextH);
  }, [visible, currentSnap, snaps, animateToHeight]);

  const resolveNextSnap = useCallback(
    (finalH: number, vy: number): MobileSheetSnap | 'dismiss' => {
      const closeFn = onCloseRef.current;
      if (closeFn && (vy > 0.85 || finalH < snaps.peek * 0.68)) {
        return 'dismiss';
      }
      if (vy < -0.55) {
        return snapRef.current === 'peek' ? 'half' : 'full';
      }
      if (vy > 0.55) {
        if (snapRef.current === 'full') return 'half';
        if (snapRef.current === 'half') return 'peek';
        return closeFn ? 'dismiss' : 'peek';
      }
      const candidates: MobileSheetSnap[] = ['peek', 'half', 'full'];
      let best: MobileSheetSnap = 'half';
      let bestDist = Infinity;
      for (const s of candidates) {
        const d = Math.abs(finalH - snaps[s]);
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      return best;
    },
    [snaps],
  );

  // PanResponder attached to Grabber + Pinned Header ONLY.
  // Inner Pressables keep working because onStartShouldSetPanResponder returns false,
  // and onMoveShouldSetPanResponder activates only after > 6px vertical movement.
  const handlePanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_evt, gs) =>
          Math.abs(gs.dy) > 6 && Math.abs(gs.dy) > Math.abs(gs.dx) * 1.05,
        onPanResponderGrant: () => {
          heightAnim.stopAnimation((val) => {
            dragStartHeightRef.current = typeof val === 'number' ? val : snaps[snapRef.current];
            activeHeightRef.current = dragStartHeightRef.current;
          });
        },
        onPanResponderMove: (_evt, gs) => {
          const minH = onCloseRef.current ? 44 : snaps.peek;
          const next = Math.max(
            minH,
            Math.min(snaps.full + 16, dragStartHeightRef.current - gs.dy),
          );
          activeHeightRef.current = next;
          heightAnim.setValue(next);
        },
        onPanResponderRelease: (_evt, gs) => {
          const finalH = activeHeightRef.current;
          const decision = resolveNextSnap(finalH, gs.vy);
          const closeFn = onCloseRef.current;
          if (decision === 'dismiss' && closeFn) {
            animateToHeight(0, closeFn);
          } else if (decision !== 'dismiss') {
            setSnap(decision);
            animateToHeight(snaps[decision]);
          }
        },
        onPanResponderTerminate: () => {
          animateToHeight(snaps[snapRef.current]);
        },
      }),
    [animateToHeight, heightAnim, resolveNextSnap, snaps],
  );

  if (!visible) return null;

  return (
    <Animated.View style={[styles.sheet, liquidStyles.sheet, { height: heightAnim }]}>
      {/* Grabber + Pinned Header: draggable together */}
      <View {...handlePanResponder.panHandlers} style={[styles.dragZone, liquidStyles.sheetHeader]}>
        <Pressable
          accessibilityRole="adjustable"
          accessibilityLabel="Trascina o tocca per ridimensionare"
          onPress={() => {
            const next: MobileSheetSnap =
              currentSnap === 'peek' ? 'half' : currentSnap === 'half' ? 'full' : 'half';
            setSnap(next);
            animateToHeight(snaps[next]);
          }}
          style={styles.grabberRow}
        >
          <View style={styles.grabberPill} />
        </Pressable>

        <View style={styles.headerWrap}>{header}</View>
      </View>

      {/* Route / Arrivals / Body below header: scrolls independently, never drags sheet */}
      <View style={styles.bodyWrap}>{children}</View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
    overflow: 'hidden',
  },
  dragZone: {
    backgroundColor: LIQUID_COLORS.sheetHeaderBg,
  },
  grabberRow: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 8,
    paddingBottom: 4,
  },
  grabberPill: {
    width: 38,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(100,116,139,0.45)',
  },
  headerWrap: {
    paddingHorizontal: 14,
    paddingBottom: 9,
  },
  bodyWrap: {
    flex: 1,
    minHeight: 0,
  },
});
