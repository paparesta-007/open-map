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
import { usePlatformTheme } from '../theme/PlatformThemeContext';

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

export const CompactLineBadge = React.memo(function CompactLineBadge({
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
  const colorInfo = metro
    ? null
    : resolveRoadmapColor({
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

  const label = metro?.code ?? (line || callsign || '—');
  return (
    <View
      accessibilityLabel={`Linea ${label}`}
      style={[
        styles.lineBadge,
        compact && styles.lineBadgeCompact,
        { backgroundColor: metro?.hex ?? colorInfo!.hex },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.lineBadgeText,
          compact && styles.lineBadgeTextCompact,
          { color: metro?.fgHex ?? colorInfo!.fgHex },
        ]}
      >
        {label}
      </Text>
    </View>
  );
});

export const CompactOperatorBadge = React.memo(function CompactOperatorBadge({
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
  const { palette } = usePlatformTheme();
  const trimmedOperator = operator?.trim();
  const logo = resolveOperatorLogo({
    operator: trimmedOperator,
    callsign,
    line,
    source,
    feedId,
    vehicleType,
  });

  if (!logo && !trimmedOperator) return null;

  return (
    <Text numberOfLines={1} style={[styles.operatorLabel, { color: palette.textMuted }]}>
      {logo?.label ?? trimmedOperator}
    </Text>
  );
});

export const CompactDelayBadge = React.memo(function CompactDelayBadge({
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
  const { palette } = usePlatformTheme();
  const info = compact
    ? formatDelayBadge(delaySec, isCancelled)
    : formatDelayStatus(delaySec, isCancelled, {
        isScheduled,
        hasLivePosition: !isScheduled,
      });

  if (!info) return null;

  const textColor =
    info.tone === 'late' || info.tone === 'cancelled'
      ? palette.danger
      : info.tone === 'early'
        ? palette.isDark
          ? '#60A5FA'
          : '#0284C7'
        : info.tone === 'ontime'
          ? palette.success
          : palette.textMuted;

  return (
    <Text
      numberOfLines={1}
      accessibilityLabel={info.label}
      style={[styles.delayText, { color: textColor }]}
    >
      {info.label}
    </Text>
  );
});

const styles = StyleSheet.create({
  lineBadge: {
    minWidth: 32,
    maxWidth: 110,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lineBadgeCompact: {
    minWidth: 26,
    maxWidth: 96,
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
    maxWidth: 120,
  },
  delayText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
