// System menu that appears on a tap (PPMenuButton in ios/CouchShip/PPNative.swift). Why this is a separate file: see symbolView.ts.
import { NativeModules, Platform, requireNativeComponent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';

/** One item; one with children is a group: inline lays them out directly in place, separated top and bottom, otherwise a tap brings out another level */
export type MenuEntry =
  | { id: string; title: string; sub?: string; symbol?: string; on?: boolean; danger?: boolean; disabled?: boolean; children?: undefined }
  | { id?: undefined; title?: string; sub?: string; symbol?: string; inline?: boolean; children: MenuEntry[] };
type Props = { items: MenuEntry[]; title?: string; say: string; off?: boolean; onMenuPick: (e: NativeSyntheticEvent<{ id: string }>) => void; style?: StyleProp<ViewStyle> };
export const NativeMenuButton = Platform.OS === 'ios' && NativeModules.PPHaptics ? requireNativeComponent<Props>('PPMenuButton') : null;
