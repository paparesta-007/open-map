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
import { LIQUID_COLORS } from '../theme/liquidGlass';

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

  return (
    <Text numberOfLines={1} style={styles.operatorLabel}>
      {logo?.label ?? operator}
    </Text>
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

  const textColor =
    info.tone === 'late' || info.tone === 'cancelled'
      ? LIQUID_COLORS.danger
      : info.tone === 'early'
        ? LIQUID_COLORS.accent
        : info.tone === 'ontime'
          ? LIQUID_COLORS.success
          : LIQUID_COLORS.inkMuted;

  return (
    <Text numberOfLines={1} style={[styles.delayText, { color: textColor }]}>
      {info.label}
    </Text>
  );
}

const styles = StyleSheet.create({
  lineBadge: {
    minWidth: 32,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lineBadgeCompact: {
    minWidth: 26,
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
  },
  lineBadgeText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  lineBadgeTextCompact: {
    fontSize: 11.5,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  operatorLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    maxWidth: 120,
  },
  delayText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
