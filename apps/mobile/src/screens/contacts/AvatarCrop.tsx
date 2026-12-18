// Change avatar 'Move and Scale' full page (like the iPhone Contacts: a row of small previews underneath).
// Black background, a circle frame in the middle, dimmed outside the circle; one finger drags, two fingers pinch, double tap zooms in and back; the photo always covers the circle.
// Two small circles under the frame show how big it is in the contact list (48) and in chat (36), changing along with the fingers.
// Cancel on the left and Choose on the right below: Choose crops on the spot and closes the page, the avatar is new right away on return (the upload runs in the background, see AccountScreen).
import { useMemo, useRef, useState } from 'react';
import { Image, Modal, PanResponder, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { cropAvatar } from '../../people/native';
import { haptic } from '../../ui/native';
import { cropRect, doubleTapCrop, panCrop, pinchCrop, startCrop, type Crop, type Img } from './cropMath';

export type Source = { uri: string; w: number; h: number };

const PREVIEWS = [
  { size: 48, say: 'profileSetup.inList' },
  { size: 36, say: 'profileSetup.inChat' },
] as const;

export function AvatarCrop({ src, onDone, onCancel }: { src: Source | null; onDone: (b64: string) => void; onCancel: () => void }) {
  return (
    <Modal visible={!!src} animationType="slide" presentationStyle="fullScreen" onRequestClose={onCancel} supportedOrientations={['portrait', 'landscape']}>
      {src ? <CropPage src={src} onDone={onDone} onCancel={onCancel} /> : null}
    </Modal>
  );
}

function CropPage({ src, onDone, onCancel }: { src: Source; onDone: (b64: string) => void; onCancel: () => void }) {
  const { t: tr } = useTranslation();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const img: Img = { w: src.w, h: src.h };
  // the circle frame: like Contacts, almost a full screen wide; capped by height and 420 in landscape and on iPad
  const D = Math.max(160, Math.min(width - 32, height - insets.top - insets.bottom - 260, 420));
  const left = (width - D) / 2;
  const top = Math.max(insets.top + 64, (height - D) / 2 - 40);
  const [crop, setCrop] = useState<Crop>(() => startCrop(img, D));
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState(false);
  // after rotation the frame size changed: re-center by the new size (same as Contacts)
  const lastD = useRef(D);
  if (lastD.current !== D) {
    lastD.current = D;
    setCrop(startCrop(img, D));
  }

  const g = useRef<{ base: Crop; n: number; x0: number; y0: number; dist0: number; mid0: { x: number; y: number }; lastTap: number }>({ base: crop, n: 0, x0: 0, y0: 0, dist0: 1, mid0: { x: 0, y: 0 }, lastTap: 0 });
  const live = useRef(crop);
  live.current = crop;
  const geo = useRef({ left, top, D, img });
  geo.current = { left, top, D, img };

  const responder = useMemo(() => {
    // when the finger count changes (one to two, two to one) restart the calculation, no jump
    const begin = (e: GestureResponderEvent) => {
      const ts = e.nativeEvent.touches;
      const { left: l, top: t0 } = geo.current;
      const s = g.current;
      s.base = live.current;
      s.n = ts.length;
      if (ts.length >= 2) {
        const [a, b] = ts;
        s.dist0 = Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY));
        s.mid0 = { x: (a.pageX + b.pageX) / 2 - l, y: (a.pageY + b.pageY) / 2 - t0 };
      } else if (ts.length === 1) {
        s.x0 = ts[0].pageX;
        s.y0 = ts[0].pageY;
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const ts = e.nativeEvent.touches;
        const now = Date.now();
        const { left: l, top: t0, D: d, img: im } = geo.current;
        // double tap: switch between covering the frame and 2.5x
        if (ts.length === 1 && now - g.current.lastTap < 300) {
          g.current.lastTap = 0;
          setCrop(doubleTapCrop(live.current, { x: ts[0].pageX - l, y: ts[0].pageY - t0 }, im, d));
          haptic('pick');
        } else g.current.lastTap = now;
        begin(e);
      },
      onPanResponderMove: (e) => {
        const ts = e.nativeEvent.touches;
        const s = g.current;
        if (ts.length !== s.n) return begin(e);
        const { left: l, top: t0, D: d, img: im } = geo.current;
        if (ts.length >= 2) {
          const [a, b] = ts;
          const dist = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
          const mid = { x: (a.pageX + b.pageX) / 2 - l, y: (a.pageY + b.pageY) / 2 - t0 };
          setCrop(pinchCrop(s.base, dist / s.dist0, s.mid0, mid, im, d));
        } else if (ts.length === 1) {
          if (Math.hypot(ts[0].pageX - s.x0, ts[0].pageY - s.y0) > 6) s.lastTap = 0;
          setCrop(panCrop(s.base, ts[0].pageX - s.x0, ts[0].pageY - s.y0, im, d));
        }
      },
      onPanResponderRelease: () => {
        g.current.n = 0;
      },
    });
  }, []);

  const choose = async () => {
    if (busy) return;
    setBusy(true);
    setBad(false);
    const b64 = await cropAvatar(src.uri, cropRect(crop, img, D));
    setBusy(false);
    if (!b64) return setBad(true);
    haptic('done');
    onDone(b64);
  };

  const W = img.w * crop.s;
  const H = img.h * crop.s;
  const white = '#FFFFFF';
  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }} {...responder.panHandlers}>
      <StatusBar barStyle="light-content" />
      <Image source={{ uri: src.uri }} resizeMode="stretch" style={{ position: 'absolute', left: left + crop.ox, top: top + crop.oy, width: W, height: H }} accessibilityIgnoresInvertColors />
      {/* dim outside the circle: one semi-transparent black block over the whole screen with the circle cut out (even-odd fill) */}
      <Svg pointerEvents="none" width={width} height={height} style={StyleSheet.absoluteFill}>
        <Path fill="rgba(0,0,0,0.6)" fillRule="evenodd" d={`M0 0H${width}V${height}H0Z M${left} ${top + D / 2}a${D / 2} ${D / 2} 0 1 0 ${D} 0a${D / 2} ${D / 2} 0 1 0 ${-D} 0Z`} />
      </Svg>
      <View pointerEvents="none" style={{ position: 'absolute', left, top, width: D, height: D, borderRadius: D / 2, borderWidth: StyleSheet.hairlineWidth * 2, borderColor: 'rgba(255,255,255,0.55)' }} />

      <View pointerEvents="none" style={{ position: 'absolute', top: insets.top + 14, left: 0, right: 0, alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ color: white, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{tr('profileSetup.cropTitle')}</Text>
      </View>

      {/* how big others see it: in the contact list, in chat */}
      <View pointerEvents="none" style={{ position: 'absolute', top: top + D + 24, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-end', gap: 28 }}>
        {PREVIEWS.map((p) => {
          const k = p.size / D;
          return (
            <View key={p.size} style={{ alignItems: 'center', gap: 6 }}>
              <View style={{ width: p.size, height: p.size, borderRadius: p.size / 2, overflow: 'hidden', backgroundColor: '#1C1C1E' }}>
                <Image source={{ uri: src.uri }} resizeMode="stretch" style={{ position: 'absolute', left: crop.ox * k, top: crop.oy * k, width: W * k, height: H * k }} />
              </View>
              <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 13, lineHeight: 16 }}>{tr(p.say)}</Text>
            </View>
          );
        })}
      </View>

      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: insets.bottom + 8, paddingHorizontal: 8 }}>
        {bad ? <Text accessibilityLiveRegion="polite" style={{ color: '#FF6961', fontSize: 15, lineHeight: 20, textAlign: 'center', marginBottom: 10 }}>{tr('profileSetup.cropFailed')}</Text> : null}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Pressable accessibilityRole="button" onPress={onCancel} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, minWidth: 64, paddingHorizontal: 12, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
            <Text style={{ color: white, fontSize: 17, lineHeight: 22 }}>{tr('profileSetup.cropCancel')}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ busy }} onPress={choose} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, minWidth: 64, paddingHorizontal: 12, alignItems: 'flex-end', justifyContent: 'center', opacity: pressed || busy ? 0.5 : 1 })}>
            <Text style={{ color: white, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{tr('profileSetup.cropChoose')}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
