import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  formatDelayBadge,
  formatDelayStatus,
  resolveMetroLineVisual,
  resolveOperatorLogo,
  resolveRoadmapColor,
  type VehicleType,
} from '@livetracking/shared';

interface LineBadgeProps {
  line: string;
  callsign?: string;
  vehicleType?: VehicleType;
  operator?: string;
  city?: string;
  source?: string;
  feedId?: string;
  lat?: number;
  lon?: number;
  compact?: boolean;
}

export function CompactLineBadge({
  line,
  callsign,
  vehicleType = 'bus',
  operator,
  city,
  source,
  feedId,
  lat,
  lon,
  compact = false,
}: LineBadgeProps) {
  const metro = resolveMetroLineVisual({
    line,
    vehicleType,
    operator,
    source,
    feedId,
    city,
    lat,
    lon,
  });
  const colorInfo = resolveRoadmapColor({
    line,
    callsign: callsign ?? line,
    vehicleType,
    operator,
    source,
    feedId,
    city,
    lat,
    lon,
  });

  return (
    <View
      style={[
        styles.lineBadge,
        compact && styles.lineBadgeCompact,
        { backgroundColor: metro?.hex ?? colorInfo.hex },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.lineBadgeText,
          compact && styles.lineBadgeTextCompact,
          { color: metro?.fgHex ?? colorInfo.fgHex },
        ]}
      >
        {metro?.code ?? (line || callsign || 'LIVE')}
      </Text>
    </View>
  );
}

export function CompactOperatorBadge({
  operator,
  callsign,
  line,
  source,
  feedId,
  vehicleType,
}: {
  operator?: string;
  callsign?: string;
  line?: string;
  source?: string;
  feedId?: string;
  vehicleType?: VehicleType;
}) {
  const logo = resolveOperatorLogo({
    operator,
    callsign,
    line,
    source,
    feedId,
    vehicleType,
  });

  if (!logo && !operator) return null;

  const bgHex = logo?.mainColor ?? '#F1F5F9';
  const fgHex = logo
    ? logo.mainColor.toUpperCase() === '#FFFFFF'
      ? logo.ringColor || '#111827'
      : logo.roadmapTextColor || '#FFFFFF'
    : '#334155';

  return (
    <View
      style={[
        styles.opBadge,
        {
          backgroundColor: bgHex,
          borderColor: logo?.ringColor ?? '#CBD5E1',
        },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[styles.opBadgeText, { color: fgHex }]}
      >
        {logo?.label ?? operator}
      </Text>
    </View>
  );
}

export function CompactDelayBadge({
  delaySec,
  isCancelled,
  isScheduled,
  compact = false,
}: {
  delaySec?: number;
  isCancelled?: boolean;
  isScheduled?: boolean;
  compact?: boolean;
}) {
  const info = compact
    ? formatDelayBadge(delaySec, isCancelled)
    : formatDelayStatus(delaySec, isCancelled, { isScheduled });

  if (!info) return null;

  const palette =
    info.tone === 'late' || info.tone === 'cancelled'
      ? { bg: '#FEE2E2', fg: '#B91C1C' }
      : info.tone === 'early'
        ? { bg: '#E0F2FE', fg: '#0369A1' }
        : info.tone === 'ontime'
          ? { bg: '#DCFCE7', fg: '#15803D' }
          : { bg: '#F1F5F9', fg: '#475569' };

  return (
    <View style={[styles.delayPill, { backgroundColor: palette.bg }]}>
      <Text style={[styles.delayText, { color: palette.fg }]}>{info.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  lineBadge: {
    minWidth: 32,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lineBadgeCompact: {
    minWidth: 24,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  lineBadgeText: {
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  lineBadgeTextCompact: {
    fontSize: 11,
    fontWeight: '800',
  },
  opBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: 120,
  },
  opBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  delayPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  delayText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
});
