import React from 'react';
import {
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { LIQUID_COLORS } from '../theme/liquidGlass';
import { LiquidGlassBackdrop } from './LiquidGlassSurface';

interface ApplePageWrapperProps {
  topInset: number;
  bottomInset?: number;
  header?: React.ReactNode;
  headerStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export function ApplePageWrapper({
  topInset,
  header,
  headerStyle,
  style,
  children,
}: ApplePageWrapperProps) {
  return (
    <View style={[styles.container, style]}>
      {header != null && (
        <View
          style={[
            styles.headerWrap,
            { paddingTop: Math.max(12, topInset + 6) },
            headerStyle,
          ]}
        >
          <LiquidGlassBackdrop variant="sheet" borderRadius={0} />
          <View style={styles.headerContent}>{header}</View>
        </View>
      )}
      <View
        style={[
          styles.body,
          header == null && { paddingTop: Math.max(12, topInset + 6) },
        ]}
      >
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 35,
    backgroundColor: '#FFFFFF',
  },
  headerWrap: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E5E7EB',
  },
  headerContent: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
});
