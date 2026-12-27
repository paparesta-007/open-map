import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  Bike,
  Briefcase,
  Check,
  ChevronRight,
  Clock,
  Fuel,
  Home,
  LocateFixed,
  ParkingSquare,
  Plane,
  Plus,
  Search,
  TrainFront,
  X,
} from 'lucide-react-native';
import type {
  FavoriteItem,
  PlaceSearchResult,
  TripPlannerPoint,
} from '@livetracking/shared';
import type { MobileOverlaysState } from '../hooks/useLiveStream';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { useAppActive } from '../hooks/useAppActive';
import {
  PALETTE_PRESETS,
  usePlatformTheme,
  type AppPalette,
} from '../theme/PlatformThemeContext';
import { AnimatedSegmentedControl } from './AnimatedSegmentedControl';
import type { MobileNavTab } from './BottomTabBar';

export interface RfiStationShortcut {
  id: number;
  name: string;
}

export interface QuickRouteShortcut {
  label: string;
  from: TripPlannerPoint;
  to: TripPlannerPoint;
}

interface NearbyLiveItem {
  id: string;
  line: string;
  color: string;
  dest: string;
  stop: string;
  secs: number;
  nextMin: number;
  station?: RfiStationShortcut;
  target: MobileNavTab;
}

interface RecentEntry {
  id: string;
  title: string;
  sub: string;
  kind: 'route' | 'station' | 'fav';
  station?: RfiStationShortcut;
  route?: { from: TripPlannerPoint; to: TripPlannerPoint };
  fav?: FavoriteItem;
}

const INITIAL_NEARBY: NearbyLiveItem[] = [
  {
    id: 'm1-fermi',
    line: 'M1',
    color: '#D62828',
    dest: 'Fermi',
    stop: 'Metro Lingotto · 180 m',
    secs: 180,
    nextMin: 7,
    target: 'map',
  },
  {
    id: 'bus11-venaria',
    line: '11',
    color: '#007AFF',
    dest: 'Venaria Reale',
    stop: 'Fermata 253 · 240 m',
    secs: 300,
    nextMin: 14,
    target: 'map',
  },
  {
    id: 'rv-milano',
    line: 'RV',
    color: '#2D6A4F',
    dest: 'Milano Centrale',
    stop: 'Torino Porta Nuova · RFI',
    secs: 420,
    nextMin: 28,
    station: { id: 2876, name: 'Torino Porta Nuova' },
    target: 'stations',
  },
];

const DEFAULT_RECENTS: RecentEntry[] = [
  {
    id: 'r-lingotto',
    title: 'Torino Lingotto → Piazza Castello',
    sub: '25 min · M1, 11',
    kind: 'route',
    route: {
      from: { name: 'Torino Lingotto', lat: 45.0309, lon: 7.6644 },
      to: { name: 'Piazza Castello, Torino', lat: 45.0713, lon: 7.6856 },
    },
  },
  {
    id: 'r-pn',
    title: 'Torino Porta Nuova',
    sub: 'Tabellone partenze RFI',
    kind: 'station',
    station: { id: 2876, name: 'Torino Porta Nuova' },
  },
  {
    id: 'r-carm',
    title: 'Carmagnola → Torino P.N.',
    sub: '32 min · SFM4',
    kind: 'route',
    route: {
      from: { name: 'Carmagnola', lat: 44.8469, lon: 7.7176 },
      to: { name: 'Torino Porta Nuova', lat: 45.0623, lon: 7.6783 },
    },
  },
];

function formatEta(secs: number): string {
  if (secs <= 30) return 'In arrivo';
  return `${Math.ceil(secs / 60)} min`;
}

function buildHomeTheme(palette: AppPalette) {
  const { isAndroid, isDark } = palette;
  return {
    bg: palette.bg,
    card: palette.surface,
    cardRadius: isAndroid ? 24 : 14,
    text: palette.text,
    textMuted: palette.textMuted,
    textTertiary: palette.textTertiary,
    sep: palette.sep,
    accent: palette.accent,
    accentSoft: palette.accentSoft,
    accentSoftFg: palette.accentSoftFg,
    liveFg: palette.success,
    liveDot: isDark ? '#34D399' : isAndroid ? palette.accent : '#34C759',
    searchBg: isAndroid ? palette.surface : palette.well,
    searchHeight: isAndroid ? 48 : 36,
    searchRadius: isAndroid ? 999 : 10,
    iconBg: isAndroid ? palette.surfaceAlt : palette.well,
    chipBg: palette.surface,
    chipBorder: palette.border,
    well: palette.well,
    border: palette.border,
    isDark,
  };
}

type HomeTheme = ReturnType<typeof buildHomeTheme>;

interface HomeWelcomeScreenProps {
  visible?: boolean;
  topInset: number;
  bottomInset: number;
  homePlace?: PlaceSearchResult | null;
  workPlace?: PlaceSearchResult | null;
  favorites?: FavoriteItem[];
  onNavigateTab: (tab: MobileNavTab) => void;
  onOpenStation: (station: RfiStationShortcut) => void;
  onOpenQuickRoute: (from: TripPlannerPoint, to: TripPlannerPoint) => void;
  onPlanToPlace: (place: PlaceSearchResult) => void;
  onSelectFavorite: (fav: FavoriteItem) => void;
  onOpenOverlay?: (key: keyof MobileOverlaysState) => void;
  onOpenFuelPage?: () => void;
}

export const HomeWelcomeScreen = React.memo(function HomeWelcomeScreen({
  visible = true,
  topInset,
  bottomInset,
  homePlace,
  workPlace,
  favorites = [],
  onNavigateTab,
  onOpenStation,
  onOpenQuickRoute,
  onPlanToPlace,
  onSelectFavorite,
  onOpenOverlay,
  onOpenFuelPage,
}: HomeWelcomeScreenProps) {
  const appActive = useAppActive();
  const {
    theme,
    isAndroid,
    colorMode,
    surfaceStyle,
    paletteId,
    customHue,
    mapThemed,
    palette,
    setTheme,
    setColorMode,
    setSurfaceStyle,
    setPaletteId,
    setCustomHue,
    setMapThemed,
  } = usePlatformTheme();
  const T = useMemo(() => buildHomeTheme(palette), [palette]);
  const styles = useMemo(() => createStyles(T, isAndroid), [T, isAndroid]);

  const describeHue = (h: number) => {
    const v = ((h % 360) + 360) % 360;
    if (v < 18 || v >= 342) return 'Rosso';
    if (v < 45) return 'Arancio';
    if (v < 70) return 'Ambra';
    if (v < 110) return 'Lime';
    if (v < 165) return 'Verde';
    if (v < 200) return 'Ciano';
    if (v < 245) return 'Blu';
    if (v < 275) return 'Indaco';
    if (v < 310) return 'Viola';
    return 'Rosa';
  };
  const [query, setQuery] = useState('');
  const [nearbyItems, setNearbyItems] = useState<NearbyLiveItem[]>(INITIAL_NEARBY);
  const [recentsEdited, setRecentsEdited] = useState(false);
  const [recents, setRecents] = useState<RecentEntry[]>(() => {
    if (favorites.length > 0) {
      return favorites.slice(0, 3).map((fav) => ({
        id: `fav-${fav.id}`,
        title: fav.title,
        sub: fav.subtitle || 'Preferito salvato',
        kind: 'fav',
        fav,
      }));
    }
    return DEFAULT_RECENTS;
  });

  useEffect(() => {
    if (recentsEdited || favorites.length === 0) return;
    setRecents(
      favorites.slice(0, 3).map((fav) => ({
        id: `fav-${fav.id}`,
        title: fav.title,
        sub: fav.subtitle || 'Preferito salvato',
        kind: 'fav',
        fav,
      })),
    );
  }, [favorites, recentsEdited]);

  // Live countdown ticker every 10s (paused when hidden or backgrounded)
  useEffect(() => {
    if (!visible || !appActive) return;
    const id = setInterval(() => {
      setNearbyItems((prev) =>
        prev.map((item) => {
          const next = item.secs - 10;
          return {
            ...item,
            secs: next <= 0 ? item.nextMin * 60 : next,
          };
        }),
      );
    }, 10_000);
    return () => clearInterval(id);
  }, [visible, appActive]);

  // Toast with optional Undo
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [toastAnim] = useState(() => new Animated.Value(0));
  const [pulseAnim] = useState(() => new Animated.Value(1));

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastAnim.stopAnimation();
    };
  }, [toastAnim]);

  useEffect(() => {
    if (!visible || !appActive) {
      pulseAnim.stopAnimation();
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 0.35, duration: 750, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 750, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [visible, appActive, pulseAnim]);

  const showToast = useCallback(
    (msg: string, undo?: () => void) => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToast({ msg, undo });
      toastAnim.setValue(0);
      Animated.spring(toastAnim, {
        toValue: 1,
        useNativeDriver: true,
        tension: 200,
        friction: 20,
      }).start();
      toastTimerRef.current = setTimeout(() => {
        Animated.timing(toastAnim, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }).start(() => setToast(null));
      }, 3200);
    },
    [toastAnim],
  );

  const handleRefreshLive = useCallback(() => {
    setNearbyItems((prev) =>
      prev.map((n) => ({ ...n, secs: Math.max(20, n.secs - 15) })),
    );
    showToast('Orari live aggiornati');
  }, [showToast]);

  const handleRemoveRecent = useCallback(
    (id: string) => {
      const idx = recents.findIndex((r) => r.id === id);
      if (idx === -1) return;
      const removed = recents[idx];
      setRecentsEdited(true);
      setRecents((prev) => prev.filter((r) => r.id !== id));
      showToast('Rimosso dai recenti', () => {
        setRecents((cur) => {
          const copy = [...cur];
          copy.splice(Math.min(idx, copy.length), 0, removed);
          return copy;
        });
      });
    },
    [recents, showToast],
  );

  const handleClearRecents = useCallback(() => {
    if (recents.length === 0) return;
    const backup = [...recents];
    setRecentsEdited(true);
    setRecents([]);
    showToast('Cronologia svuotata', () => setRecents(backup));
  }, [recents, showToast]);

  const q = query.trim().toLowerCase();

  const favChips = useMemo(
    () =>
      [
        {
          id: 'home',
          label: 'Casa',
          meta: homePlace ? 'Salvata' : '22 min',
          icon: 'home' as const,
          color: '#007AFF',
          bg: 'rgba(0, 122, 255, 0.12)',
          onPress: () => (homePlace ? onPlanToPlace(homePlace) : onNavigateTab('routes')),
        },
        {
          id: 'work',
          label: 'Lavoro',
          meta: workPlace ? 'Salvato' : '18 min',
          icon: 'work' as const,
          color: '#FF9500',
          bg: 'rgba(255, 149, 0, 0.14)',
          onPress: () => (workPlace ? onPlanToPlace(workPlace) : onNavigateTab('routes')),
        },
        {
          id: 'pn',
          label: 'Porta Nuova',
          meta: 'RFI',
          icon: 'train' as const,
          color: '#FF3B30',
          bg: 'rgba(255, 59, 48, 0.12)',
          onPress: () => onOpenStation({ id: 2876, name: 'Torino Porta Nuova' }),
        },
      ].filter((f) => !q || f.label.toLowerCase().includes(q)),
    [homePlace, onNavigateTab, onOpenStation, onPlanToPlace, q, workPlace],
  );

  const filteredNearby = useMemo(
    () =>
      nearbyItems.filter(
        (n) =>
          !q ||
          n.dest.toLowerCase().includes(q) ||
          n.line.toLowerCase().includes(q) ||
          n.stop.toLowerCase().includes(q),
      ),
    [nearbyItems, q],
  );

  const filteredRecents = useMemo(
    () =>
      recents.filter(
        (r) =>
          !q ||
          r.title.toLowerCase().includes(q) ||
          r.sub.toLowerCase().includes(q),
      ),
    [q, recents],
  );

  const serviceCards = useMemo(
    () =>
      [
        {
          key: 'fuel' as keyof MobileOverlaysState,
          title: 'Carburanti',
          sub: 'Prezzi vicini',
          fg: isAndroid ? '#8A4F0B' : '#EA580C',
          bg: isAndroid ? '#FCE8D5' : 'rgba(234, 88, 12, 0.12)',
          icon: 'fuel' as const,
        },
        {
          key: 'parking' as keyof MobileOverlaysState,
          title: 'Parcheggi',
          sub: 'Posti e aree',
          fg: isAndroid ? '#183022' : '#007AFF',
          bg: isAndroid ? '#C6E7D4' : 'rgba(0, 122, 255, 0.12)',
          icon: 'parking' as const,
        },
        {
          key: 'micromobility' as keyof MobileOverlaysState,
          title: 'Sharing',
          sub: 'Bici & monopattini',
          fg: isAndroid ? '#185136' : '#16A34A',
          bg: isAndroid ? '#D8EFE2' : 'rgba(22, 163, 74, 0.12)',
          icon: 'bike' as const,
        },
        {
          key: 'airports' as keyof MobileOverlaysState,
          title: 'Aeroporti',
          sub: 'Voli live',
          fg: isAndroid ? '#174B7A' : '#4F46E5',
          bg: isAndroid ? '#D7E8F7' : 'rgba(79, 70, 229, 0.12)',
          icon: 'plane' as const,
        },
      ].filter(
        (s) => !q || s.title.toLowerCase().includes(q) || s.sub.toLowerCase().includes(q),
      ),
    [isAndroid, q],
  );

  const renderFavIcon = (icon: 'home' | 'work' | 'train', color: string, size: number) => {
    if (icon === 'home') return <Home size={size} color={color} />;
    if (icon === 'work') return <Briefcase size={size} color={color} />;
    return <TrainFront size={size} color={color} />;
  };

  const bottomPad = Math.max(114, bottomInset + 96);

  return (
    <View style={[styles.root, { paddingTop: Math.max(12, topInset + 6) }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPad }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={handleRefreshLive}
            tintColor={palette.accent}
            colors={[palette.accent]}
          />
        }
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerTopRow}>
            <View style={styles.titleCol}>
              <Text style={styles.title}>Movia</Text>
              {isAndroid && (
                <View style={styles.m3SubtitleRow}>
                  <Animated.View style={[styles.liveDot, { opacity: pulseAnim }]} />
                  <Text style={styles.subtitle}>Torino · In tempo reale</Text>
                </View>
              )}
            </View>

            <View style={styles.headerRight}>
              <Pressable
                onPress={handleRefreshLive}
                accessibilityRole="button"
                accessibilityLabel="Aggiorna orari live"
                style={({ pressed }) => [styles.locBtn, pressed && { opacity: 0.7 }]}
              >
                <LocateFixed
                  size={isAndroid ? 18 : 16}
                  color={T.accentSoftFg}
                />
              </Pressable>
            </View>
          </View>

          {/* Interactive Search Bar (filters Home dynamically) */}
          <View style={styles.searchBar}>
            <Search size={isAndroid ? 18 : 16} color={T.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Cerca fermate, linee o indirizzi"
              placeholderTextColor={T.textMuted}
              returnKeyType="search"
              onSubmitEditing={() => {
                if (query.trim()) onNavigateTab('routes');
              }}
              style={styles.searchInput}
            />
            {query.length > 0 && (
              <Pressable onPress={() => setQuery('')} hitSlop={8}>
                <X size={16} color={T.textMuted} />
              </Pressable>
            )}
          </View>
        </View>

        {/* Preferiti */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Preferiti</Text>
            {!isAndroid && (
              <Pressable onPress={() => onNavigateTab('routes')} hitSlop={6}>
                <Text style={styles.sectionAction}>Modifica</Text>
              </Pressable>
            )}
          </View>

          {isAndroid ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.m3ChipsRow}
            >
              {favChips.map((f) => (
                <Pressable
                  key={f.id}
                  onPress={f.onPress}
                  style={({ pressed }) => [styles.m3Chip, pressed && { opacity: 0.75 }]}
                >
                  {renderFavIcon(f.icon, T.accent, 15)}
                  <Text style={styles.m3ChipText}>
                    {f.label} · {f.meta}
                  </Text>
                </Pressable>
              ))}
              <Pressable
                onPress={() => onNavigateTab('routes')}
                style={({ pressed }) => [styles.m3Chip, pressed && { opacity: 0.75 }]}
              >
                <Plus size={16} color={T.accent} />
                <Text style={styles.m3ChipText}>Aggiungi</Text>
              </Pressable>
            </ScrollView>
          ) : (
            <View style={styles.iosFavCard}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.iosFavRow}
              >
                {favChips.map((f) => (
                  <Pressable
                    key={f.id}
                    onPress={f.onPress}
                    style={({ pressed }) => [styles.iosFavItem, pressed && { opacity: 0.65 }]}
                  >
                    <View style={[styles.iosFavCircle, { backgroundColor: f.bg }]}>
                      {renderFavIcon(f.icon, f.color, 20)}
                    </View>
                    <Text numberOfLines={1} style={styles.iosFavLabel}>
                      {f.label}
                    </Text>
                    <Text numberOfLines={1} style={styles.iosFavSub}>
                      {f.meta}
                    </Text>
                  </Pressable>
                ))}
                <Pressable
                  onPress={() => onNavigateTab('routes')}
                  style={({ pressed }) => [styles.iosFavItem, pressed && { opacity: 0.65 }]}
                >
                  <View style={[styles.iosFavCircle, { backgroundColor: 'rgba(118, 118, 128, 0.12)' }]}>
                    <Plus size={22} color="#007AFF" />
                  </View>
                  <Text numberOfLines={1} style={[styles.iosFavLabel, { color: '#007AFF' }]}>
                    Aggiungi
                  </Text>
                </Pressable>
              </ScrollView>
            </View>
          )}
        </View>

        {/* Vicino a te (Live, compact 3 items) */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Vicino a te</Text>
            {isAndroid ? (
              <Pressable onPress={handleRefreshLive} hitSlop={6}>
                <Text style={styles.sectionAction}>Aggiorna</Text>
              </Pressable>
            ) : (
              <View style={styles.iosLivePill}>
                <Animated.View style={[styles.liveDot, { opacity: pulseAnim }]} />
                <Text style={styles.iosLiveText}>Live</Text>
              </View>
            )}
          </View>

          <View style={styles.listCard}>
            {filteredNearby.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>Nessuna linea trovata</Text>
              </View>
            ) : (
              filteredNearby.map((n, idx) => {
                const isSoon = n.secs <= 180;
                return (
                  <React.Fragment key={n.id}>
                    <Pressable
                      onPress={() =>
                        n.station ? onOpenStation(n.station) : onNavigateTab(n.target)
                      }
                      style={({ pressed }) => [
                        styles.listRow,
                        pressed && { backgroundColor: palette.well },
                      ]}
                    >
                      <View
                        style={[
                          styles.lineBadge,
                          {
                            backgroundColor: n.color,
                            borderRadius: isAndroid ? 999 : 7,
                          },
                        ]}
                      >
                        <Text style={styles.lineBadgeText}>{n.line}</Text>
                      </View>
                      <View style={styles.rowBody}>
                        <Text numberOfLines={1} style={styles.rowTitle}>
                          {n.dest}
                        </Text>
                        <Text numberOfLines={1} style={styles.rowSub}>
                          {n.stop}
                        </Text>
                      </View>
                      <View style={styles.etaCol}>
                        <View style={styles.etaTopRow}>
                          {!isAndroid && isSoon && (
                            <Animated.View style={[styles.liveDot, { opacity: pulseAnim }]} />
                          )}
                          <Text
                            style={[
                              styles.etaMain,
                              isSoon && { color: T.liveFg },
                            ]}
                          >
                            {formatEta(n.secs)}
                          </Text>
                        </View>
                        <Text style={styles.etaNext}>poi {n.nextMin} min</Text>
                      </View>
                    </Pressable>
                    {idx < filteredNearby.length - 1 && <View style={styles.rowSepNearby} />}
                  </React.Fragment>
                );
              })
            )}
          </View>
        </View>

        {/* Servizi in città (Carburanti, Parcheggi, Sharing, Aeroporti) */}
        {serviceCards.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Servizi in città</Text>
            </View>
            <View style={styles.servicesGrid}>
              {Array.from(
                { length: Math.ceil(serviceCards.length / 2) },
                (_, rowIdx) => serviceCards.slice(rowIdx * 2, rowIdx * 2 + 2),
              ).map((row, rowIdx) => (
                <View key={rowIdx} style={styles.servicesRow}>
                  {row.map((s) => (
                    <Pressable
                      key={s.key}
                      onPress={() => {
                        if (s.key === 'fuel' && onOpenFuelPage) {
                          onOpenFuelPage();
                        } else {
                          onOpenOverlay?.(s.key);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.serviceCard,
                        { borderRadius: isAndroid ? 20 : 14 },
                        pressed && { opacity: 0.78 },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={s.title}
                    >
                      <View style={[styles.serviceIconWell, { backgroundColor: s.bg }]}>
                        {s.icon === 'fuel' ? (
                          <Fuel size={18} color={s.fg} />
                        ) : s.icon === 'parking' ? (
                          <ParkingSquare size={18} color={s.fg} />
                        ) : s.icon === 'bike' ? (
                          <Bike size={18} color={s.fg} />
                        ) : (
                          <Plane size={18} color={s.fg} />
                        )}
                      </View>
                      <View style={styles.serviceTextCol}>
                        <Text numberOfLines={1} style={styles.serviceTitle}>
                          {s.title}
                        </Text>
                        <Text numberOfLines={1} style={styles.serviceSub}>
                          {s.sub}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                  {row.length === 1 && <View style={styles.serviceCardSpacer} />}
                </View>
              ))}
            </View>
          </View>
        )}

        {/* Recenti (compact, removable with Undo toast) */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Recenti</Text>
            {recents.length > 0 && (
              <Pressable onPress={handleClearRecents} hitSlop={6}>
                <Text style={styles.sectionAction}>Cancella</Text>
              </Pressable>
            )}
          </View>

          <View style={styles.listCard}>
            {filteredRecents.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>
                  {q ? 'Nessun recente corrisponde' : 'Cronologia vuota'}
                </Text>
              </View>
            ) : (
              filteredRecents.map((r, idx) => (
                <React.Fragment key={r.id}>
                  <View style={styles.recentRow}>
                    <Pressable
                      onPress={() => {
                        if (r.kind === 'station' && r.station) {
                          onOpenStation(r.station);
                        } else if (r.kind === 'route' && r.route) {
                          onOpenQuickRoute(r.route.from, r.route.to);
                        } else if (r.kind === 'fav' && r.fav) {
                          onSelectFavorite(r.fav);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.recentMainBtn,
                        pressed && { opacity: 0.7 },
                      ]}
                    >
                      <View
                        style={[
                          styles.recentIconWrap,
                          {
                            backgroundColor:
                              r.kind === 'station'
                                ? isAndroid
                                  ? palette.accentSoft
                                  : 'rgba(255, 59, 48, 0.12)'
                                : T.iconBg,
                          },
                        ]}
                      >
                        {r.kind === 'station' ? (
                          <TrainFront size={16} color={isAndroid ? palette.accentSoftFg : '#FF3B30'} />
                        ) : (
                          <Clock size={16} color={T.textMuted} />
                        )}
                      </View>
                      <View style={styles.rowBody}>
                        <Text numberOfLines={1} style={styles.rowTitle}>
                          {r.title}
                        </Text>
                        <Text numberOfLines={1} style={styles.rowSub}>
                          {r.sub}
                        </Text>
                      </View>
                    </Pressable>
                    <Pressable
                      onPress={() => handleRemoveRecent(r.id)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="Rimuovi dai recenti"
                      style={({ pressed }) => [styles.removeBtn, pressed && { opacity: 0.55 }]}
                    >
                      <X size={16} color={T.textTertiary} />
                    </Pressable>
                    <ChevronRight size={15} color={T.textTertiary} />
                  </View>
                  {idx < filteredRecents.length - 1 && <View style={styles.rowSep} />}
                </React.Fragment>
              ))
            )}
          </View>
        </View>

        {/* Bottom Appearance & Palette Settings */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Aspetto e colori</Text>
          </View>
          <View style={styles.appearanceCard}>
            <View style={styles.appearanceGroup}>
              <Text style={styles.appearanceLabel}>Stile interfaccia</Text>
              <AnimatedSegmentedControl
                options={[
                  { id: 'ios', label: 'iOS' },
                  { id: 'android', label: 'Material 3' },
                ]}
                value={theme}
                onChange={(id) => setTheme(id as 'ios' | 'android')}
                isAndroid={isAndroid}
                trackBg={T.well}
                activeBg={isAndroid ? T.accentSoft : T.isDark ? '#3A3A3C' : '#FFFFFF'}
                activeTextColor={isAndroid ? T.accentSoftFg : T.text}
                inactiveTextColor={T.textMuted}
                height={38}
                radius={isAndroid ? 999 : 10}
              />
            </View>

            <View style={styles.appearanceGroup}>
              <Text style={styles.appearanceLabel}>Modalità</Text>
              <AnimatedSegmentedControl
                options={[
                  { id: 'light', label: 'Chiaro' },
                  { id: 'dark', label: 'Scuro' },
                ]}
                value={paletteId === 'oled' ? 'dark' : colorMode}
                onChange={(id) => {
                  const next = id as 'light' | 'dark';
                  if (next === 'light' && paletteId === 'oled') setPaletteId('default');
                  setColorMode(next);
                }}
                isAndroid={isAndroid}
                trackBg={T.well}
                activeBg={isAndroid ? T.accentSoft : T.isDark ? '#3A3A3C' : '#FFFFFF'}
                activeTextColor={isAndroid ? T.accentSoftFg : T.text}
                inactiveTextColor={T.textMuted}
                height={38}
                radius={isAndroid ? 999 : 10}
              />
            </View>

            {isAndroid && colorMode === 'light' && paletteId !== 'oled' && (
              <View style={styles.appearanceGroup}>
                <Text style={styles.appearanceLabel}>Contenitori (Chiaro)</Text>
                <AnimatedSegmentedControl
                  options={[
                    { id: 'clean', label: 'Bianchi' },
                    { id: 'tonal', label: 'Tonal M3' },
                  ]}
                  value={surfaceStyle}
                  onChange={(id) => setSurfaceStyle(id as 'clean' | 'tonal')}
                  isAndroid={isAndroid}
                  trackBg={T.well}
                  activeBg={T.accentSoft}
                  activeTextColor={T.accentSoftFg}
                  inactiveTextColor={T.textMuted}
                  height={38}
                  radius={999}
                />
              </View>
            )}

            <View style={styles.appearanceGroup}>
              <Text style={styles.appearanceLabel}>Tema mappa</Text>
              <AnimatedSegmentedControl
                options={[
                  { id: 'standard', label: 'Standard' },
                  { id: 'themed', label: 'A tema' },
                ]}
                value={mapThemed ? 'themed' : 'standard'}
                onChange={(id) => setMapThemed(id === 'themed')}
                isAndroid={isAndroid}
                trackBg={T.well}
                activeBg={isAndroid ? T.accentSoft : T.isDark ? '#3A3A3C' : '#FFFFFF'}
                activeTextColor={isAndroid ? T.accentSoftFg : T.text}
                inactiveTextColor={T.textMuted}
                height={38}
                radius={isAndroid ? 999 : 10}
              />
            </View>

            <View style={styles.appearanceGroup}>
              <Text style={styles.appearanceLabel}>Palette colori</Text>
              <View style={styles.swatchesRow}>
                {PALETTE_PRESETS.map((p) => {
                  const active = paletteId === p.id;
                  return (
                    <Pressable
                      key={p.id}
                      onPress={() => {
                        setPaletteId(p.id);
                        if (p.id === 'oled') setColorMode('dark');
                      }}
                      style={styles.swatchItem}
                      accessibilityRole="button"
                      accessibilityLabel={`Palette ${p.label}`}
                    >
                      <View
                        style={[
                          styles.swatchCircle,
                          { backgroundColor: p.swatchHex },
                          active && {
                            borderWidth: 2.5,
                            borderColor: T.text,
                          },
                        ]}
                      >
                        {active && <Check size={14} color="#FFFFFF" strokeWidth={3} />}
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.swatchLabel,
                          active && { color: T.text, fontWeight: '700' },
                        ]}
                      >
                        {p.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.appearanceGroup}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={styles.appearanceLabel}>Colore personalizzato</Text>
                <Text style={[styles.appearanceLabel, { color: T.accent, fontWeight: '700' }]}>
                  {paletteId === 'custom' ? `${describeHue(customHue)} · ${Math.round(customHue)}°` : 'Scegli'}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {[
                  { hue: 0, label: 'Rosso' },
                  { hue: 24, label: 'Arancio' },
                  { hue: 42, label: 'Ambra' },
                  { hue: 85, label: 'Lime' },
                  { hue: 145, label: 'Verde' },
                  { hue: 175, label: 'Teal' },
                  { hue: 198, label: 'Ciano' },
                  { hue: 215, label: 'Blu' },
                  { hue: 242, label: 'Indaco' },
                  { hue: 272, label: 'Viola' },
                  { hue: 305, label: 'Fucsia' },
                  { hue: 342, label: 'Rosa' },
                ].map((c) => {
                  const selected = paletteId === 'custom' && Math.abs(customHue - c.hue) < 12;
                  return (
                    <Pressable
                      key={c.hue}
                      onPress={() => {
                        setPaletteId('custom');
                        setCustomHue(c.hue);
                      }}
                      style={({ pressed }) => [
                        {
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderRadius: 10,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          backgroundColor: selected ? T.accentSoft : palette.surfaceAlt,
                          borderWidth: selected ? 1.5 : 1,
                          borderColor: selected ? T.accent : T.border,
                        },
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <View
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 999,
                          backgroundColor: `hsl(${c.hue}, 74%, 46%)`,
                        }}
                      />
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: selected ? '700' : '500',
                          color: selected ? T.accentSoftFg : T.text,
                        }}
                      >
                        {c.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        </View>
      </ScrollView>

      {/* Native-feel Toast with Undo */}
      {toast && (
        <Animated.View
          style={[
            styles.toast,
            {
              bottom: Math.max(88, bottomInset + 82),
              opacity: toastAnim,
              transform: [
                {
                  translateY: toastAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [14, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <Text style={styles.toastMsg}>{toast.msg}</Text>
          {toast.undo && (
            <Pressable
              onPress={() => {
                const fn = toast.undo;
                if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
                setToast(null);
                fn?.();
              }}
              hitSlop={8}
            >
              <Text style={styles.toastUndo}>Annulla</Text>
            </Pressable>
          )}
        </Animated.View>
      )}
    </View>
  );
});

function createStyles(T: HomeTheme, isAndroid: boolean) {
  return StyleSheet.create({
    root: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 34,
      backgroundColor: T.bg,
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: 16,
      paddingTop: 4,
      gap: isAndroid ? 20 : 22,
    },
    header: {
      gap: isAndroid ? 12 : 10,
    },
    headerTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    titleCol: {
      flex: 1,
    },
    title: {
      fontFamily: LIQUID_FONT,
      fontSize: isAndroid ? 28 : 34,
      fontWeight: '700',
      color: T.text,
      letterSpacing: isAndroid ? -0.5 : -0.8,
      lineHeight: isAndroid ? 33 : 38,
    },
    m3SubtitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 1,
    },
    subtitle: {
      fontFamily: LIQUID_FONT,
      fontSize: 12,
      fontWeight: '500',
      color: T.textMuted,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    appearanceCard: {
      backgroundColor: T.card,
      borderRadius: T.cardRadius,
      borderWidth: T.isDark ? StyleSheet.hairlineWidth : 0,
      borderColor: T.border,
      padding: 16,
      gap: 14,
    },
    appearanceGroup: {
      gap: 7,
    },
    appearanceLabel: {
      fontFamily: LIQUID_FONT,
      fontSize: 12,
      fontWeight: '600',
      color: T.textMuted,
    },
    swatchesRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
      paddingTop: 2,
    },
    swatchItem: {
      flex: 1,
      alignItems: 'center',
      gap: 5,
    },
    swatchCircle: {
      width: 34,
      height: 34,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: 'rgba(128, 128, 128, 0.25)',
    },
    swatchLabel: {
      fontFamily: LIQUID_FONT,
      fontSize: 10.5,
      fontWeight: '500',
      color: T.textMuted,
    },
    locBtn: {
      width: isAndroid ? 40 : 32,
      height: isAndroid ? 40 : 32,
      borderRadius: 999,
      backgroundColor: T.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: isAndroid ? 10 : 8,
      height: T.searchHeight,
      borderRadius: T.searchRadius,
      backgroundColor: T.searchBg,
      paddingHorizontal: isAndroid ? 16 : 12,
      ...(isAndroid
        ? {
            shadowColor: '#000000',
            shadowOpacity: 0.04,
            shadowRadius: 6,
            shadowOffset: { width: 0, height: 1 },
            elevation: 1,
          }
        : null),
    },
    searchInput: {
      flex: 1,
      fontFamily: LIQUID_FONT,
      fontSize: isAndroid ? 15 : 16,
      fontWeight: '400',
      color: T.text,
      paddingVertical: 0,
    },
    section: {
      gap: 8,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingHorizontal: 4,
    },
    sectionTitle: {
      fontFamily: LIQUID_FONT,
      fontSize: isAndroid ? 14 : 20,
      fontWeight: isAndroid ? '600' : '700',
      color: isAndroid ? T.textMuted : T.text,
      letterSpacing: isAndroid ? 0 : -0.35,
    },
    sectionAction: {
      fontFamily: LIQUID_FONT,
      fontSize: isAndroid ? 13 : 15,
      fontWeight: isAndroid ? '700' : '400',
      color: T.accent,
    },
    iosLivePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    iosLiveText: {
      fontFamily: LIQUID_FONT,
      fontSize: 12,
      fontWeight: '600',
      color: T.liveFg,
    },
    liveDot: {
      width: 6,
      height: 6,
      borderRadius: 999,
      backgroundColor: T.liveDot,
    },
    // iOS Favorites Card
    iosFavCard: {
      backgroundColor: T.card,
      borderRadius: T.cardRadius,
      overflow: 'hidden',
    },
    iosFavRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 14,
      gap: 10,
      minWidth: '100%',
    },
    iosFavItem: {
      width: 74,
      alignItems: 'center',
      gap: 3,
    },
    iosFavCircle: {
      width: 48,
      height: 48,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 2,
    },
    iosFavLabel: {
      fontFamily: LIQUID_FONT,
      fontSize: 12,
      fontWeight: '500',
      color: T.text,
      textAlign: 'center',
    },
    iosFavSub: {
      fontFamily: LIQUID_FONT,
      fontSize: 11,
      color: T.textMuted,
      textAlign: 'center',
      fontVariant: ['tabular-nums'],
    },
    // M3 Assist Chips
    m3ChipsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 2,
    },
    m3Chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      height: 36,
      paddingHorizontal: 13,
      borderRadius: 10,
      backgroundColor: T.chipBg,
      borderWidth: 1,
      borderColor: T.chipBorder,
    },
    m3ChipText: {
      fontFamily: LIQUID_FONT,
      fontSize: 13,
      fontWeight: '500',
      color: T.text,
    },
    // Shared List Card
    listCard: {
      backgroundColor: T.card,
      borderRadius: T.cardRadius,
      overflow: 'hidden',
    },
    listRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    rowSepNearby: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: T.sep,
      marginLeft: 68,
    },
    rowSep: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: T.sep,
      marginLeft: 60,
    },
    lineBadge: {
      width: 40,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    lineBadgeText: {
      fontFamily: LIQUID_FONT,
      fontSize: 12.5,
      fontWeight: '700',
      color: '#FFFFFF',
    },
    rowBody: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    rowTitle: {
      fontFamily: LIQUID_FONT,
      fontSize: 15.5,
      fontWeight: '600',
      color: T.text,
    },
    rowSub: {
      fontFamily: LIQUID_FONT,
      fontSize: 12.5,
      fontWeight: '400',
      color: T.textMuted,
    },
    etaCol: {
      alignItems: 'flex-end',
      gap: 1,
    },
    etaTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    etaMain: {
      fontFamily: LIQUID_FONT,
      fontSize: isAndroid ? 15 : 16,
      fontWeight: '700',
      color: T.text,
      fontVariant: ['tabular-nums'],
    },
    etaNext: {
      fontFamily: LIQUID_FONT,
      fontSize: 11.5,
      color: T.textMuted,
      fontVariant: ['tabular-nums'],
    },
    // Service Cards 2x2
    servicesGrid: {
      gap: 10,
    },
    servicesRow: {
      flexDirection: 'row',
      gap: 10,
    },
    serviceCard: {
      flex: 1,
      minWidth: 0,
      backgroundColor: T.card,
      paddingHorizontal: 13,
      paddingVertical: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    serviceCardSpacer: {
      flex: 1,
    },
    serviceIconWell: {
      width: 36,
      height: 36,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
    },
    serviceTextCol: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    serviceTitle: {
      fontFamily: LIQUID_FONT,
      fontSize: 14,
      fontWeight: '700',
      color: T.text,
    },
    serviceSub: {
      fontFamily: LIQUID_FONT,
      fontSize: 11.5,
      color: T.textMuted,
    },
    // Recent Row
    recentRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 11,
      gap: 8,
    },
    recentMainBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      minWidth: 0,
    },
    recentIconWrap: {
      width: 32,
      height: 32,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
    },
    removeBtn: {
      padding: 4,
    },
    emptyBox: {
      paddingHorizontal: 16,
      paddingVertical: 20,
      alignItems: 'center',
    },
    emptyText: {
      fontFamily: LIQUID_FONT,
      fontSize: 13,
      color: T.textMuted,
    },
    // Toast
    toast: {
      position: 'absolute',
      alignSelf: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      backgroundColor: '#1C1C1E',
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 999,
      shadowColor: '#000000',
      shadowOpacity: 0.18,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
      zIndex: 60,
    },
    toastMsg: {
      fontFamily: LIQUID_FONT,
      fontSize: 13,
      fontWeight: '500',
      color: '#FFFFFF',
    },
    toastUndo: {
      fontFamily: LIQUID_FONT,
      fontSize: 13,
      fontWeight: '700',
      color: '#64D2FF',
    },
  });
}
