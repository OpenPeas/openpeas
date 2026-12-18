// iPad In iPad windowed mode, for pages without a system navigation bar (Pane, Today, tasks, Me, onboarding), raise the top safe area to make way for the window buttons at the top left.
// Pages with a system navigation bar are handled by the system and are not affected (they do not read insets.top).
import React from 'react';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { isWide, windowControlsTop } from './wide.ts';

// narrowOnly: used inside native tab pages. On a wide screen the tab bar is at the top and the system's safe area is already below it, so no more room is needed; in a narrow window the tab bar is at the bottom, so room is needed for the window buttons.
export function WindowControlsInset({ children, narrowOnly }: { children: React.ReactNode; narrowOnly?: boolean }) {
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const screen = Dimensions.get('screen');
  const osMajor = Platform.OS === 'ios' ? parseInt(String(Platform.Version), 10) : 0;
  const wide = isWide(win.width, insets.left, insets.right);
  const extra = narrowOnly && wide ? 0 : windowControlsTop(Platform.OS === 'ios' && Platform.isPad, osMajor, win, screen);
  const value = React.useMemo(() => (extra ? { ...insets, top: insets.top + extra } : insets), [insets, extra]);
  return <SafeAreaInsetsContext.Provider value={value}>{children}</SafeAreaInsetsContext.Provider>;
}
