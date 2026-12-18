// Wide-screen check:
// Split into two columns when available width (window width minus left and right safe areas) >= 700, regardless of device model and orientation. Duo inner screen, tablets, foldables, and an ordinary iPhone in landscape all follow this one rule.
import React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isWide, READABLE_MAX } from './wide.ts';

export { isWide, LEFT_COLUMN, paneNav, pickDetail, READABLE_MAX, WIDE_MIN } from './wide.ts';

export function useWide(): boolean {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return isWide(width, insets.left, insets.right);
}

/** One-column page: at most 640 wide on wide screens, centered; when the window is under 640 wide it fills it as before. */
export function Readable({ children }: { children: React.ReactNode }) {
  return React.createElement(
    View,
    { style: { flex: 1, alignItems: 'center' } },
    React.createElement(View, { style: { flex: 1, width: '100%', maxWidth: READABLE_MAX } }, children),
  );
}
