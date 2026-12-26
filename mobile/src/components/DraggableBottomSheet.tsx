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

import { usePlatformTheme } from '../theme/PlatformThemeContext';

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
  /**
   * Optional floating action bar / popover kept pinned to the visible bottom edge
   * of the screen on the native UI thread regardless of sheet drag position.
   */
  floatingFooter?: React.ReactNode;
  children?:
    | React.ReactNode
    | ((ctx: {
        bottomPadding: number;
        onContentScroll: (offsetY: number) => void;
      }) => React.ReactNode);
}

export function DraggableBottomSheet({
  visible,
  initialSnap = 'half',
  forcedSnap = null,
  onClose,
  header,
  floatingFooter,
  children,
}: DraggableBottomSheetProps) {
  const { isAndroid, palette } = usePlatformTheme();
  const [windowH, setWindowH] = useState(() => Dimensions.get('window').height);
  const snaps = useMemo(() => getMobileSnapHeights(windowH), [windowH]);

  const [snap, setSnap] = useState<MobileSheetSnap>(initialSnap);
  const currentSnap = forcedSnap ?? snap;

  // Compute native-driver translateY offsets relative to full sheet height so drag/snap
  // NEVER touches Flexbox height layout on Android (60 FPS on UI thread).
  const offsetForSnap = useCallback(
    (s: MobileSheetSnap) => Math.max(0, snaps.full - snaps[s]),
    [snaps],
  );

  const translateYAnim = useRef(new Animated.Value(snaps.full + 40)).current;
  const activeOffsetRef = useRef(offsetForSnap(currentSnap));
  const dragStartOffsetRef = useRef(offsetForSnap(currentSnap));
  const snapRef = useRef<MobileSheetSnap>(currentSnap);
  snapRef.current = currentSnap;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const bodyScrollYRef = useRef(0);
  const handleContentScroll = useCallback((offsetY: number) => {
    bodyScrollYRef.current = offsetY;
  }, []);

  useEffect(() => {
    const sub = Dimensions.addEventListener('change', ({ window }: { window: ScaledSize }) => {
      setWindowH(window.height);
    });
    return () => sub.remove();
  }, []);

  const animateToOffset = useCallback(
    (toValue: number, cb?: () => void) => {
      activeOffsetRef.current = toValue;
      Animated.spring(translateYAnim, {
        toValue,
        useNativeDriver: true,
        tension: 190,
        friction: 22,
      }).start(({ finished }) => {
        if (finished && cb) cb();
      });
    },
    [translateYAnim],
  );

  const prevVisibleRef = useRef(visible);

  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setSnap(initialSnap);
      translateYAnim.setValue(snaps.full + 32);
    }
    prevVisibleRef.current = visible;
  }, [visible, initialSnap, snaps.full, translateYAnim]);

  useEffect(() => {
    if (!visible) return;
    animateToOffset(offsetForSnap(currentSnap));
  }, [visible, currentSnap, offsetForSnap, animateToOffset]);

  const resolveNextSnap = useCallback(
    (finalOffset: number, vy: number): MobileSheetSnap | 'dismiss' => {
      const closeFn = onCloseRef.current;
      const visibleH = snaps.full - finalOffset;
      if (closeFn && (vy > 0.85 || visibleH < snaps.peek * 0.68)) {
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
        const d = Math.abs(finalOffset - offsetForSnap(s));
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      return best;
    },
    [offsetForSnap, snaps],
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
          translateYAnim.stopAnimation((val) => {
            dragStartOffsetRef.current =
              typeof val === 'number' ? val : offsetForSnap(snapRef.current);
            activeOffsetRef.current = dragStartOffsetRef.current;
          });
        },
        onPanResponderMove: (_evt, gs) => {
          const maxOffset = onCloseRef.current ? snaps.full - 32 : offsetForSnap('peek');
          const next = Math.max(0, Math.min(maxOffset, dragStartOffsetRef.current + gs.dy));
          activeOffsetRef.current = next;
          translateYAnim.setValue(next);
        },
        onPanResponderRelease: (_evt, gs) => {
          const finalOffset = activeOffsetRef.current;
          const decision = resolveNextSnap(finalOffset, gs.vy);
          const closeFn = onCloseRef.current;
          if (decision === 'dismiss' && closeFn) {
            animateToOffset(snaps.full + 40, closeFn);
          } else if (decision !== 'dismiss') {
            setSnap(decision);
            animateToOffset(offsetForSnap(decision));
          }
        },
        onPanResponderTerminate: () => {
          animateToOffset(offsetForSnap(snapRef.current));
        },
      }),
    [animateToOffset, offsetForSnap, resolveNextSnap, snaps.full, translateYAnim],
  );

  // Allow pulling DOWN from the very top of the scroll content to collapse/dismiss
  // the sheet without having to reach all the way up to the top grabber bar.
  const bodyPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponderCapture: (_evt, gs) =>
          bodyScrollYRef.current <= 2 &&
          gs.dy > 10 &&
          Math.abs(gs.dy) > Math.abs(gs.dx) * 1.4,
        onPanResponderGrant: () => {
          translateYAnim.stopAnimation((val) => {
            dragStartOffsetRef.current =
              typeof val === 'number' ? val : offsetForSnap(snapRef.current);
            activeOffsetRef.current = dragStartOffsetRef.current;
          });
        },
        onPanResponderMove: (_evt, gs) => {
          const maxOffset = onCloseRef.current ? snaps.full - 32 : offsetForSnap('peek');
          const next = Math.max(0, Math.min(maxOffset, dragStartOffsetRef.current + gs.dy));
          activeOffsetRef.current = next;
          translateYAnim.setValue(next);
        },
        onPanResponderRelease: (_evt, gs) => {
          const finalOffset = activeOffsetRef.current;
          const decision = resolveNextSnap(finalOffset, gs.vy);
          const closeFn = onCloseRef.current;
          if (decision === 'dismiss' && closeFn) {
            animateToOffset(snaps.full + 40, closeFn);
          } else if (decision !== 'dismiss') {
            setSnap(decision);
            animateToOffset(offsetForSnap(decision));
          }
        },
        onPanResponderTerminate: () => {
          animateToOffset(offsetForSnap(snapRef.current));
        },
      }),
    [animateToOffset, offsetForSnap, resolveNextSnap, snaps.full, translateYAnim],
  );

  const currentBottomPad = offsetForSnap(currentSnap);
  const peekOffset = offsetForSnap('peek');
  const footerTranslateY = useMemo(
    () =>
      translateYAnim.interpolate({
        inputRange: [0, Math.max(1, peekOffset), snaps.full + 40],
        outputRange: [0, -Math.max(1, peekOffset), -Math.max(1, peekOffset)],
        extrapolate: 'clamp',
      }),
    [peekOffset, snaps.full, translateYAnim],
  );

  if (!visible) return null;

  const renderedChildren =
    typeof children === 'function'
      ? children({
          bottomPadding: currentBottomPad + (floatingFooter ? 86 : 24),
          onContentScroll: handleContentScroll,
        })
      : children;

  return (
    <Animated.View
      style={[
        styles.sheet,
        {
          backgroundColor: palette.bg,
          height: snaps.full,
          transform: [{ translateY: translateYAnim }],
        },
      ]}
    >
      {/* Grabber + Pinned Header: draggable together */}
      <View
        {...handlePanResponder.panHandlers}
        style={[
          styles.sheetHeaderWrap,
          {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: palette.sep,
          },
        ]}
      >
        <Pressable
          accessibilityRole="adjustable"
          accessibilityLabel="Trascina o tocca per ridimensionare"
          onPress={() => {
            const next: MobileSheetSnap =
              currentSnap === 'peek' ? 'half' : currentSnap === 'half' ? 'full' : 'half';
            setSnap(next);
            animateToOffset(offsetForSnap(next));
          }}
          style={styles.grabberRow}
        >
          <View
            style={[
              styles.grabberPill,
              { backgroundColor: palette.sep },
            ]}
          />
        </Pressable>

        <View style={styles.headerWrap}>{header}</View>
      </View>

      {/* Full-height body: never clipped during upward drag; pull-down at top collapses sheet */}
      <View style={styles.bodyWrap} {...bodyPanResponder.panHandlers}>
        {renderedChildren}
      </View>

      {/* Pinned floating bar anchored to the bottom of the screen on the UI thread */}
      {floatingFooter && (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.floatingFooterWrap,
            { transform: [{ translateY: footerTranslateY }] },
          ]}
        >
          {floatingFooter}
        </Animated.View>
      )}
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
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: -6 },
    elevation: 12,
  },
  sheetHeaderWrap: {
    backgroundColor: 'transparent',
  },
  grabberRow: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 9,
    paddingBottom: 6,
  },
  grabberPill: {
    width: 36,
    height: 4.5,
    borderRadius: 999,
  },
  headerWrap: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  bodyWrap: {
    flex: 1,
    minHeight: 0,
  },
  floatingFooterWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 30,
  },
});
