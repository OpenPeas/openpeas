// Anti-screenshot for sensitive pages: on Android, add FLAG_SECURE to the window on the device page and when checking the 6-digit code (screenshots are black, and contents are hidden in recent tasks); remove it on leaving.
// When several are open at once it counts them, and removes it only when the last one leaves. iOS has no equivalent switch and does nothing.
import { useEffect } from 'react';
import { NativeModules, Platform } from 'react-native';

let count = 0;
const native = () => NativeModules.PPSecureScreen as { setSecure?: (on: boolean) => void } | undefined;

export function useSecureScreen(active = true) {
  useEffect(() => {
    if (!active || Platform.OS !== 'android') return;
    count += 1;
    if (count === 1) native()?.setSecure?.(true);
    return () => {
      count -= 1;
      if (count === 0) native()?.setSecure?.(false);
    };
  }, [active]);
}
