// The button at the bottom of the onboarding page keeps a gap from the bottom edge (so the user can reach it easily):
// normally the button's lower edge (the orange text's lower edge if there is orange text below) is 32 points above the bottom of the safe area, so the finger does not have to reach the very bottom; when the keyboard is up it sits on top of the keyboard (16 left).
// A screen nested inside the "Contacts" tab collapses the bottom bar, and puts it back when leaving or switching to another page.
import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeProvider';

/** How far the button is from the bottom of the safe area (the screen specs record this number) */
export const LIFT = 32;

/** The button bar's paddingBottom */
export function useFooterLift(): number {
  const insets = useSafeAreaInsets();
  const [kb, setKb] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKb(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(false));
    return () => (show.remove(), hide.remove());
  }, []);
  return kb ? 16 : insets.bottom + LIFT;
}

/** On a page inside the bottom bar, collapse the bar (when on is true), and put it back when gone (as the navigation originally had it) */
export function useHideTabBar(on: boolean): void {
  const nav = useNavigation<any>();
  const t = useTheme();
  useEffect(() => {
    if (!on || !nav?.setOptions) return;
    nav.setOptions({ tabBarStyle: { display: 'none' } });
    return () => nav.setOptions({ tabBarStyle: Platform.OS === 'ios' ? { display: 'flex' } : { backgroundColor: t.tabBar, borderTopColor: t.separator } });
  }, [on, nav, t.tabBar, t.separator]);
}
