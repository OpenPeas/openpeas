// Glass background of a floating bar (ios/CouchShip/PPNative.swift). Why this is a separate file: see symbolView.ts.
import { NativeModules, Platform, requireNativeComponent, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';

/** tint: the color the glass tints itself (the system tinted glass); lively: the glass swells and brightens by itself when a finger presses. Both settings need a shell that carries them (built after 1.0.0 (22)); an old shell does not recognize them and stays clear glass. */
type Props = { corner: number; tint?: ColorValue; lively?: boolean; style?: StyleProp<ViewStyle> };
export const NativeGlass = Platform.OS === 'ios' && NativeModules.PPHaptics ? requireNativeComponent<Props>('PPGlass') : null;
