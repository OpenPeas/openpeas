// System menu that pops up on long-press (ios/CouchShip/PPNative.swift). Why this is a separate file: see symbolView.ts.
import { NativeModules, Platform, requireNativeComponent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';

import type { Feel } from '../feel.ts';

/** feel: whether tapping this item gives a haptic, and which one (ui/feel.ts); used only on the UI side, the native side ignores it */
export type MenuItem = { id: string; title: string; symbol?: string; danger?: boolean; feel?: Feel };
type Props = { items: MenuItem[]; corner: number; onMenuPick: (e: NativeSyntheticEvent<{ id: string }>) => void; /** The long-press attaches to the outer block, and the text inside still takes its own taps (a paragraph in the conversation) */ wrap?: boolean; /** Background color shown underneath when lifted */ backing?: string; style?: StyleProp<ViewStyle> };
export const NativeMenu = Platform.OS === 'ios' && NativeModules.PPHaptics ? requireNativeComponent<Props>('PPMenu') : null;
