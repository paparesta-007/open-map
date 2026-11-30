import React from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { LiveMapScreen } from './src/components/LiveMapScreen';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <LiveMapScreen />
    </SafeAreaProvider>
  );
}
