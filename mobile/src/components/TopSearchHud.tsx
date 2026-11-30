import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  Clock,
  Compass,
  Filter,
  Globe2,
  Navigation2,
  Route,
  Search,
  Sparkles,
  X,
} from 'lucide-react-native';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  REGION_PRESETS,
  type LineSearchResult,
  type MapStopPin,
  type PlaceSearchResult,
  type RegionPreset,
  type UnifiedSearchResponse,
  type VehicleRecord,
  type VehicleTrackingMode,
  type VehicleType,
} from '@livetracking/shared';
import { apiClient } from '../api';
import type { MobileOverlaysState } from '../hooks/useLiveStream';
import { CompactLineBadge, CompactOperatorBadge } from './CompactBadges';

interface TopSearchHudProps {
  topInset: number;
  viewportCenter: { lat: number; lon: number };
  enabledTypes: Set<VehicleType>;
  onToggleType: (t: VehicleType) => void;
  overlays: MobileOverlaysState;
  onToggleOverlay: (key: keyof MobileOverlaysState) => void;
  trackingMode: VehicleTrackingMode;
  onChangeTrackingMode: (m: VehicleTrackingMode) => void;
  connected: boolean;
  reconnecting: boolean;
  totalInViewport: number;
  recentSearches: PlaceSearchResult[];
  onSelectRegion: (region: RegionPreset) => void;
  onSelectVehicleResult: (v: VehicleRecord) => void;
  onSelectStopResult: (s: MapStopPin) => void;
  onSelectLineResult: (l: LineSearchResult) => void;
  onSelectPlaceResult: (p: PlaceSearchResult) => void;
  onOpenTripPlanner: () => void;
  onOpenTimetable: () => void;
  onOpenNearby: () => void;
}

const OVERLAY_CHIPS: Array<{ key: keyof MobileOverlaysState; label: string }> = [
  { key: 'airports', label: 'Aeroporti' },
  { key: 'parking', label: 'Parcheggi' },
  { key: 'fuel', label: 'Carburante' },
  { key: 'micromobility', label: 'Sharing' },
  { key: 'webcams', label: 'Webcam' },
  { key: 'ev', label: 'Colonnine EV' },
  { key: 'air', label: 'Qualità Aria' },
  { key: 'traffic', label: 'Traffico' },
  { key: 'alerts', label: 'Allerte' },
  { key: 'essentials', label: 'Farmacie / DAE' },
  { key: 'locker', label: 'Locker' },
];

export function TopSearchHud({
  topInset,
  viewportCenter,
  enabledTypes,
  onToggleType,
  overlays,
  onToggleOverlay,
  trackingMode,
  onChangeTrackingMode,
  connected,
  reconnecting,
  totalInViewport,
  recentSearches,
  onSelectRegion,
  onSelectVehicleResult,
  onSelectStopResult,
  onSelectLineResult,
  onSelectPlaceResult,
  onOpenTripPlanner,
  onOpenTimetable,
  onOpenNearby,
}: TopSearchHudProps) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResponse | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [citiesOpen, setCitiesOpen] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults(null);
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.searchUnified(
          trimmed,
          { lat: viewportCenter.lat, lon: viewportCenter.lon, limit: 8 },
          ctrl.signal,
        );
        setResults(res);
      } catch {
        // Ignore aborted search
      } finally {
        setLoading(false);
      }
    }, 220);

    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [query, viewportCenter.lat, viewportCenter.lon]);

  const showDropdown = focused && (query.trim().length >= 2 || recentSearches.length > 0);

  return (
    <View style={[styles.container, { top: Math.max(8, topInset + 4) }]} pointerEvents="box-none">
      {/* Compact Search Bar */}
      <View style={styles.searchCard}>
        <Search size={16} color="#64748B" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onFocus={() => setFocused(true)}
          placeholder="Cerca fermata, linea, volo, luogo..."
          placeholderTextColor="#94A3B8"
          returnKeyType="search"
          style={styles.searchInput}
        />
        {loading && <ActivityIndicator size="small" color="#007AFF" />}
        {query.length > 0 && (
          <Pressable
            onPress={() => {
              setQuery('');
              setResults(null);
            }}
            hitSlop={8}
          >
            <X size={16} color="#64748B" />
          </Pressable>
        )}

        <View style={styles.divider} />

        <Pressable
          onPress={() => setFiltersOpen(true)}
          style={styles.iconBtn}
          accessibilityLabel="Filtri mezzi e layer"
        >
          <Filter size={16} color="#1E293B" />
        </Pressable>

        <Pressable
          onPress={() => setCitiesOpen(true)}
          style={styles.iconBtn}
          accessibilityLabel="Cambia città"
        >
          <Globe2 size={16} color="#007AFF" />
        </Pressable>
      </View>

      {/* Compact Quick Action + Category Strip */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.quickStrip}
      >
        <View style={styles.statusChip}>
          <View
            style={[
              styles.dot,
              {
                backgroundColor: connected
                  ? '#16A34A'
                  : reconnecting
                    ? '#F59E0B'
                    : '#94A3B8',
              },
            ]}
          />
          <Text style={styles.statusText}>
            {connected ? `${totalInViewport} live` : reconnecting ? 'Riconn...' : 'Offline'}
          </Text>
        </View>

        <Pressable style={styles.actionChip} onPress={onOpenTripPlanner}>
          <Route size={13} color="#007AFF" />
          <Text style={styles.actionChipText}>Percorso A→B</Text>
        </Pressable>

        <Pressable style={styles.actionChip} onPress={onOpenTimetable}>
          <Clock size={13} color="#0F766E" />
          <Text style={styles.actionChipText}>Orari</Text>
        </Pressable>

        <Pressable style={styles.actionChip} onPress={onOpenNearby}>
          <Compass size={13} color="#7C3AED" />
          <Text style={styles.actionChipText}>Vicino a te</Text>
        </Pressable>

        {ALL_VEHICLE_TYPES.map((t) => {
          const active = enabledTypes.has(t);
          const theme = CATEGORY_THEMES[t];
          return (
            <Pressable
              key={t}
              onPress={() => onToggleType(t)}
              style={[
                styles.catChip,
                active && {
                  backgroundColor: `${theme.hex}18`,
                  borderColor: theme.hex,
                },
              ]}
            >
              <View style={[styles.dot, { backgroundColor: active ? theme.hex : '#CBD5E1' }]} />
              <Text
                style={[
                  styles.catChipText,
                  active && { color: '#0F172A', fontWeight: '700' },
                ]}
              >
                {theme.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Search Results Dropdown */}
      {showDropdown && (
        <View style={styles.dropdown}>
          <View style={styles.dropdownHeader}>
            <Text style={styles.dropdownTitle}>
              {query.trim().length >= 2 ? 'Risultati' : 'Ricerche recenti'}
            </Text>
            <Pressable onPress={() => setFocused(false)}>
              <Text style={styles.closeLink}>Chiudi</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.dropdownScroll} keyboardShouldPersistTaps="handled">
            {query.trim().length < 2 &&
              recentSearches.map((rec, i) => (
                <Pressable
                  key={`${rec.id}-${i}`}
                  style={styles.resultRow}
                  onPress={() => {
                    setFocused(false);
                    onSelectPlaceResult(rec);
                  }}
                >
                  <Navigation2 size={15} color="#64748B" />
                  <View style={styles.resultMain}>
                    <Text numberOfLines={1} style={styles.resultTitle}>
                      {rec.name}
                    </Text>
                    {rec.subtitle ? (
                      <Text numberOfLines={1} style={styles.resultSub}>
                        {rec.subtitle}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              ))}

            {results?.routes?.map((l) => (
              <Pressable
                key={`line-${l.feedId}-${l.routeId}-${l.line}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
                  onSelectLineResult(l);
                }}
              >
                <CompactLineBadge
                  line={l.line}
                  vehicleType={l.vehicleType}
                  operator={l.operator}
                  feedId={l.feedId}
                  city={l.city}
                  compact
                />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    Linea {l.line} · {l.longName || l.city}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultSub}>
                    {[l.operator, l.city, l.liveCount > 0 ? `${l.liveCount} live` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {results?.stops?.map((s) => (
              <Pressable
                key={`stop-${s.feedId}-${s.stopId}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
                  onSelectStopResult(s);
                }}
              >
                <Compass size={15} color="#0F766E" />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    {s.stopName}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultSub}>
                    {[s.stopCode ? `#${s.stopCode}` : '', s.desc || s.feedId]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {results?.vehicles?.map((v) => (
              <Pressable
                key={`veh-${v.id}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
                  onSelectVehicleResult(v);
                }}
              >
                <CompactLineBadge
                  line={v.meta?.routeId || v.callsign}
                  callsign={v.callsign}
                  vehicleType={v.type}
                  operator={v.meta?.operator}
                  city={v.meta?.city}
                  source={v.meta?.source}
                  lat={v.lat}
                  lon={v.lon}
                  compact
                />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    {v.meta?.destination || v.callsign}
                  </Text>
                  <View style={styles.inlineMeta}>
                    <CompactOperatorBadge
                      operator={v.meta?.operator}
                      callsign={v.callsign}
                      line={v.meta?.routeId}
                      source={v.meta?.source}
                      vehicleType={v.type}
                    />
                    {v.meta?.city ? (
                      <Text numberOfLines={1} style={styles.resultSub}>
                        {v.meta.city}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </Pressable>
            ))}

            {results?.places?.map((p, idx) => (
              <Pressable
                key={`place-${idx}-${p.lat}-${p.lon}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
                  onSelectPlaceResult(p);
                }}
              >
                <Sparkles size={15} color="#007AFF" />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    {p.name}
                  </Text>
                  {p.subtitle ? (
                    <Text numberOfLines={1} style={styles.resultSub}>
                      {p.subtitle}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Filters & Tracking Mode Modal */}
      <Modal
        visible={filtersOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setFiltersOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setFiltersOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Filtri, Layer e Tracking</Text>
              <Pressable onPress={() => setFiltersOpen(false)}>
                <X size={18} color="#475569" />
              </Pressable>
            </View>

            <Text style={styles.sectionLabel}>Frequenza & Simulazione</Text>
            <View style={styles.wrapRow}>
              {(['normal', 'fast', 'livesim'] as VehicleTrackingMode[]).map((mode) => (
                <Pressable
                  key={mode}
                  onPress={() => onChangeTrackingMode(mode)}
                  style={[styles.pillChoice, trackingMode === mode && styles.pillChoiceActive]}
                >
                  <Text
                    style={[
                      styles.pillChoiceText,
                      trackingMode === mode && styles.pillChoiceTextActive,
                    ]}
                  >
                    {mode === 'normal'
                      ? 'Normale'
                      : mode === 'fast'
                        ? 'Veloce'
                        : 'LiveSim GTFS'}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.sectionLabel}>Mezzi in mappa</Text>
            <View style={styles.wrapRow}>
              {ALL_VEHICLE_TYPES.map((t) => {
                const active = enabledTypes.has(t);
                const theme = CATEGORY_THEMES[t];
                return (
                  <Pressable
                    key={t}
                    onPress={() => onToggleType(t)}
                    style={[
                      styles.pillChoice,
                      active && { backgroundColor: theme.hex, borderColor: theme.hex },
                    ]}
                  >
                    <Text style={[styles.pillChoiceText, active && { color: '#FFFFFF' }]}>
                      {theme.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.sectionLabel}>Punti & Layer extra</Text>
            <View style={styles.wrapRow}>
              {OVERLAY_CHIPS.map((o) => {
                const active = overlays[o.key];
                return (
                  <Pressable
                    key={o.key}
                    onPress={() => onToggleOverlay(o.key)}
                    style={[styles.pillChoice, active && styles.pillChoiceActive]}
                  >
                    <Text
                      style={[
                        styles.pillChoiceText,
                        active && styles.pillChoiceTextActive,
                      ]}
                    >
                      {o.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* City / Region Picker Modal */}
      <Modal
        visible={citiesOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCitiesOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setCitiesOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Vai alla città o regione</Text>
              <Pressable onPress={() => setCitiesOpen(false)}>
                <X size={18} color="#475569" />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 360 }}>
              <View style={styles.wrapRow}>
                {REGION_PRESETS.map((r) => (
                  <Pressable
                    key={r.label}
                    style={styles.cityChip}
                    onPress={() => {
                      setCitiesOpen(false);
                      onSelectRegion(r);
                    }}
                  >
                    <Text style={styles.cityChipLabel}>{r.label}</Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 10,
    right: 10,
    zIndex: 30,
  },
  searchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.12)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 6,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    color: '#0F172A',
    paddingVertical: 2,
  },
  divider: {
    width: 1,
    height: 18,
    backgroundColor: '#E2E8F0',
  },
  iconBtn: {
    padding: 4,
    borderRadius: 8,
  },
  quickStrip: {
    paddingTop: 6,
    gap: 6,
    paddingRight: 16,
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.12)',
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#334155',
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.12)',
  },
  actionChipText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  catChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.1)',
  },
  catChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  dropdown: {
    marginTop: 6,
    backgroundColor: 'rgba(255,255,255,0.98)',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.12)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 12,
    elevation: 10,
    maxHeight: 300,
    overflow: 'hidden',
  },
  dropdownHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  dropdownTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#64748B',
    textTransform: 'uppercase',
  },
  closeLink: {
    fontSize: 12,
    fontWeight: '700',
    color: '#007AFF',
  },
  dropdownScroll: {
    maxHeight: 255,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F1F5F9',
  },
  resultMain: {
    flex: 1,
    minWidth: 0,
  },
  resultTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  resultSub: {
    fontSize: 11.5,
    color: '#64748B',
  },
  inlineMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.42)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    padding: 16,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 14,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  sectionLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#64748B',
    marginTop: 10,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  wrapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  pillChoice: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  pillChoiceActive: {
    backgroundColor: '#007AFF',
    borderColor: '#007AFF',
  },
  pillChoiceText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  pillChoiceTextActive: {
    color: '#FFFFFF',
  },
  cityChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  cityChipLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#0F172A',
  },
});
