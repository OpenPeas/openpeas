// The text box at the bottom of a pop-up page (new task, entrust) must sit above the keyboard: pad the bottom of the whole page by the part the keyboard covers (VO14).
// iOS: this kind of page is a pop-up card (presentation: 'modal'), and the card top is some distance from the top of the screen. RN's own KeyboardAvoidingView uses coordinates inside the card
//   (the card top is 0), and the y measured by measureInWindow inside the card is also 0, so both leave out that distance and the keyboard just covers the text box
//   (measured on the simulator: card height 812, screen height 874). The card bottom edge sits on the screen bottom edge, so compute by screen: screen height - keyboard top edge.
// Android: from Android 15, target version 35 and above are always full screen (edge-to-edge), and adjustResize no longer shrinks the window (seen on the Android 16 emulator).
//   This page starts at the top of the screen (full-screen pop-up), so compute "page height - keyboard top edge"; the y from measureInWindow subtracts one extra status bar height here (measured -51.8), so it is not used.
//   If an older system shrinks the window itself, page height ≈ keyboard top edge, the result is 0, and it does not pad twice.
import { useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, LayoutAnimation, Platform, type View } from 'react-native';

/** rootRef goes on the outermost View of the whole page, kbPad pads its paddingBottom */
export function useModalKbPad() {
  const rootRef = useRef<View>(null);
  const [kbPad, setKbPad] = useState(0);
  useEffect(() => {
    const ease = (duration?: number) => {
      if (duration) LayoutAnimation.configureNext({ duration: Math.max(duration, 10), update: { type: 'keyboard' } });
    };
    const fit = (screenY: number, duration?: number) => {
      if (Platform.OS === 'ios') {
        ease(duration);
        setKbPad(Math.max(0, Math.round(Dimensions.get('screen').height - screenY)));
        return;
      }
      rootRef.current?.measureInWindow((_x, _y, _w, h) => setKbPad(Math.max(0, Math.round(h - screenY))));
    };
    // When the input auto-focuses, the keyboard may appear before the listener is attached: read the current keyboard once first
    const m = Keyboard.metrics();
    if (m?.height) fit(m.screenY);
    // Android only sends DidShow / DidHide
    const subs = [
      Keyboard.addListener('keyboardWillShow', (e) => fit(e.endCoordinates.screenY, e.duration)),
      Keyboard.addListener('keyboardDidShow', (e) => fit(e.endCoordinates.screenY)),
      Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', (e) => {
        ease(e?.duration);
        setKbPad(0);
      }),
      // Coming from a page that had the keyboard up while it is closing: the height read at the start is still the one before closing, the "about to close" event came before attaching, so check again after it has closed
      ...(Platform.OS === 'ios' ? [Keyboard.addListener('keyboardDidHide', () => setKbPad(0))] : []),
    ];
    // The first read may be of a keyboard that is closing: after a while the keyboard is gone, so reset to zero
    const check = setTimeout(() => {
      if (!Keyboard.isVisible()) setKbPad(0);
    }, 700);
    return () => (clearTimeout(check), subs.forEach((x) => x.remove()));
  }, []);
  return { rootRef, kbPad };
}
