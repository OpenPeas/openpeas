// Warm glow: the screen when opening the app (LaunchView.swift), the sign-in page and the top of the home page are the same blob of light.
import React from 'react';
import { View } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

const SIZE = 620;
const R = SIZE / 2;
const STOPS = [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1].map((o) => [o, Math.cos((o * Math.PI) / 2) ** 2.4] as const);

/** top: how far the light's centre is from the top of the parent; strength: how dense the centre is (sign-in page 0.62, home page lighter); dark is always lighter. */
export const Glow = React.memo(function Glow({ top, dark, strength = 0.62 }: { top: number; dark: boolean; strength?: number }) {
  const a = dark ? strength * 0.32 : strength;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: top - R, left: -200, right: -200, height: SIZE, alignItems: 'center' }}>
      <Svg width={SIZE} height={SIZE}>
        <Defs>
          <RadialGradient id="g" cx={R} cy={R} r={R} gradientUnits="userSpaceOnUse">
            {STOPS.map(([o, k]) => <Stop key={o} offset={o} stopColor="#FFB266" stopOpacity={a * k} />)}
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width={SIZE} height={SIZE} fill="url(#g)" />
      </Svg>
    </View>
  );
});
