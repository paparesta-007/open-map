import React from 'react';
import { Platform, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  Roboto_400Regular,
  Roboto_500Medium,
  Roboto_700Bold,
} from '@expo-google-fonts/roboto';
import { LiveMapScreen } from './src/components/LiveMapScreen';
import { PlatformThemeProvider, usePlatformTheme } from './src/theme/PlatformThemeContext';

function AppShell() {
  const { palette } = usePlatformTheme();
  return (
    <View style={{ flex: 1, backgroundColor: palette.bg }}>
      <StatusBar style={palette.isDark ? 'light' : 'dark'} />
      <LiveMapScreen />
    </View>
  );
}

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    Roboto_400Regular,
    Roboto_500Medium,
    Roboto_700Bold,
  });

  if (Platform.OS === 'ios' && !fontsLoaded && !fontError) {
    return <View style={{ flex: 1, backgroundColor: '#FFFFFF' }} />;
  }

  return (
    <SafeAreaProvider>
      <PlatformThemeProvider>
        <AppShell />
      </PlatformThemeProvider>
    </SafeAreaProvider>
  );
}
