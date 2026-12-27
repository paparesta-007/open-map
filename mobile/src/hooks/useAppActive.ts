import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

/**
 * Returns true while the app is in the foreground ('active').
 * Used to pause WebSockets, polling intervals, GPS watches, and animations in background.
 */
export function useAppActive(): boolean {
  const [active, setActive] = useState<boolean>(() => AppState.currentState === 'active');

  useEffect(() => {
    const handleChange = (nextState: AppStateStatus) => {
      setActive(nextState === 'active');
    };
    const sub = AppState.addEventListener('change', handleChange);
    return () => {
      sub.remove();
    };
  }, []);

  return active;
}
