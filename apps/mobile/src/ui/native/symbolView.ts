// Native view for system icons (ios/CouchShip/PPNative.swift). A separate file: a native view can be registered only once, and when kept with UI that gets edited, hot reload registers it twice and the whole page errors.
import { NativeModules, Platform, requireNativeComponent, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';

type Props = { name: string; size: number; weight: string; color: ColorValue; style?: StyleProp<ViewStyle> };
export const NativeSymbol = Platform.OS === 'ios' && NativeModules.PPHaptics ? requireNativeComponent<Props>('PPSymbol') : null;
