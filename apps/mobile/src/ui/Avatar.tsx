// A person's avatar: round; if there is a photo, show it (displayed in a circle, stored compressed to 256x256), otherwise the first letter of the name: dark blue on light blue, one colour for everyone, not by name (per the request-card sample).
// Used by the contacts list, request cards, the profile page, the "Me" account card and the top right on iPad; do not draw your own elsewhere.
// dim: the other side currently cannot receive my messages; your own avatar on the card where the clone has not been woken is greyed out entirely.
import React from 'react';
import { Image, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { initialOf } from '../people/format.ts';

export function Avatar({ name, email, photo, uri, size = 44, dim, style }: { name?: string | null; email?: string | null; /** JPEG export function Avatar({ name, email, photo, uri, size = 44, dim, style }: { name?: string | null; email?: string | null; /** base64 of the JPEG */ photo?: string | null; /** public avatar URL of a person from the web */ uri?: string | null; size?: number; dim?: boolean; style?: ViewStyle }) {
  const t = useTheme();
  const dark = t.bg === '#000000';
  const src = photo ? `data:image/jpeg;base64,${photo}` : uri && /^https:\/\//.test(uri) ? uri : null;
  const box: ViewStyle = { width: size, height: size, borderRadius: size / 2, overflow: 'hidden', opacity: dim ? 0.45 : 1 };
  if (src) {
    return (
      <View style={[box, style]} accessible={false}>
        <Image source={{ uri: src }} style={{ width: size, height: size }} resizeMode="cover" />
        {/* a very thin outline around the photo, so a light photo does not blur into a white card (the system contacts does this too) */}
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: size / 2, borderWidth: StyleSheet.hairlineWidth, borderColor: dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)' }]} />
      </View>
    );
  }
  return (
    <View style={[box, { backgroundColor: t.blueBg, alignItems: 'center', justifyContent: 'center' }, style]} accessible={false}>
      <Text allowFontScaling={false} style={{ color: t.blueFg, fontSize: Math.round(size * 0.42), fontWeight: '600' }}>{initialOf(name ?? '', email ?? null)}</Text>
    </View>
  );
}
