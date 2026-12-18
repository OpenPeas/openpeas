// The system Apple sign-in button (ios/CouchShip/PPAuthUI.swift). In its own file: a native view can only be registered once, and when it sits with UI that changes, hot reload registers it twice and the whole page errors.
import { Platform, requireNativeComponent, type ViewStyle } from 'react-native';

type Props = { buttonType: 'signIn' | 'signUp'; dark: boolean; onAppleTap: () => void; style?: ViewStyle; accessibilityLabel?: string };
export const NativeAppleButton = Platform.OS === 'ios' ? requireNativeComponent<Props>('PPAppleButton') : null;
