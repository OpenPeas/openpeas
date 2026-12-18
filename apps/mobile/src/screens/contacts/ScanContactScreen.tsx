// Scan the other person's code: full-screen camera, a cross at top left, a viewfinder in the middle, below it 'Point at the other person's code' and a small line, at the bottom light 'Enter email instead' and 'My QR code'.
// Scanning a CouchShip add-person code sends the request straight away (scanning itself is the 'send'), a buzz, and returning lands on 'Request sent'; any other code gives one red line and keeps scanning.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, useCameraDevice, useCameraPermission, useCodeScanner } from 'react-native-vision-camera';
import { PillButton } from '../../ui/kit';
import { Drop } from '../../ui/gel';
import { haptic, Sym } from '../../ui/native';
import { isMine, parseScanned } from '../../people/qr.ts';
import { people, peopleSnapshot, serverNow, canReachOtherServers } from '../../people/store.ts';
import { addFlow } from './AddContactSheet';
import { openContact } from './nav.ts';

/** Close the camera page before popping the sheet: two system layers stacked are unstable (same as useLinger) */
const later = (f: () => void) => setTimeout(f, 450);

export function ScanContactScreen({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { hasPermission, requestPermission } = useCameraPermission();
  const [asked, setAsked] = useState(false);
  const device = useCameraDevice('back');
  const [why, setWhy] = useState<string | null>(null);
  const done = useRef(false);
  const lastBad = useRef('');
  // while My QR code covers this page, the camera stops
  const focused = useIsFocused();

  useEffect(() => {
    if (!hasPermission && !asked) {
      setAsked(true);
      void requestPermission();
    }
  }, [hasPermission, asked, requestPermission]);

  const onScanned = useCallback(
    (value: string) => {
      if (done.current) return;
      const r = parseScanned(value);
      const me = peopleSnapshot();
      if (isMine(r, me.data)) return void (lastBad.current !== value && (haptic('warn'), (lastBad.current = value), setWhy('contactAdd.ownCode')));
      if (r.kind === 'code') {
        // someone on another server: this server must be new enough to interoperate with other servers (api_version >= 13) before adding works; an old one does not send a request that cannot be delivered
        const far = !!r.server && r.server !== serverNow();
        if (far && (me.server !== 'ok' || !canReachOtherServers() || !r.person)) return void (lastBad.current !== value && (haptic('warn'), (lastBad.current = value), setWhy('contactAdd.notOurs')));
        done.current = true;
        haptic('done');
        // the scan is someone I have already added (also when the key does not match the earlier scan and I scan again in person): go to the chat with them
        void people.scan(r.code, r.fpr, r.person, far ? r.server : undefined).then((id) => {
          navigation.goBack();
          later(() => (id ? openContact(navigation as never, id) : addFlow.show('sent')));
        });
        return;
      }
      if (r.kind === 'public_name') {
        done.current = true;
        haptic('done');
        people.add(r.server && canReachOtherServers() ? { by: 'public_name', name: r.name, server: r.server } : { by: 'public_name', name: r.name });
        navigation.goBack();
        later(() => addFlow.show('sent'));
        return;
      }
      // the same code held still keeps being scanned: the red line changes only once, buzz only once
      if (lastBad.current === value) return;
      lastBad.current = value;
      haptic('warn');
      setWhy(r.kind === 'pair' ? 'contactAdd.pairCode' : 'contactAdd.notOurs');
    },
    [navigation],
  );

  const scanner = useCodeScanner({ codeTypes: ['qr'], onCodeScanned: (codes) => {
    const v = codes.find((c) => c.value)?.value;
    if (v) onScanned(v);
  } });

  const win = useWindowDimensions();
  const box = Math.round(Math.min(win.width, win.height) * 0.66);
  const denied = !hasPermission && asked;
  const backToEmail = () => {
    addFlow.typeEmail();
    navigation.goBack();
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }}>
      {!denied && device ? <Camera style={StyleSheet.absoluteFill} device={device} isActive={hasPermission && focused} codeScanner={scanner} /> : null}
      <View style={[styles.top, { paddingTop: insets.top + 6 }]}>
        <Drop height={44} say={tr('common.close')} onPress={() => navigation.goBack()} style={{ width: 44 }} icon={<Sym name="xmark" else="closeSmall" size={16} color="#FFFFFF" />} />
      </View>
      <View style={styles.mid} pointerEvents="box-none">
        {denied ? (
          // camera permission is off: the viewfinder is replaced by an explanation and 'Open Settings'
          <View style={[styles.denied, { width: box + 40 }]}>
            <Text style={styles.big}>{tr('contactAdd.camTitle')}</Text>
            <Text style={styles.small}>{tr('contactAdd.camBody')}</Text>
            <PillButton kind="primary" label={tr('contactAdd.camOpen')} onPress={() => Linking.openSettings()} style={{ alignSelf: 'stretch', marginTop: 12 }} />
          </View>
        ) : (
          <View style={{ width: box, height: box }}>
            <Corners />
          </View>
        )}
        {denied ? null : (
          <View style={{ alignItems: 'center', gap: 6, marginTop: 28, paddingHorizontal: 32 }}>
            <Text style={styles.big}>{tr('contactAdd.aim')}</Text>
            <Text accessibilityLiveRegion="polite" style={[styles.small, why ? { color: '#FF8A80' } : null]}>{why ? tr(why) : tr('contactAdd.byScanSub')}</Text>
          </View>
        )}
      </View>
      <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        {/* 'My QR code': when the other person is also on the scan page, show my code and email to them on the spot */}
        <PillButton tight label={tr('contactAdd.typeEmail')} onPress={backToEmail} style={styles.low} textStyle={{ color: '#FFFFFF' }} />
        <PillButton tight label={tr('myCode.row')} onPress={() => navigation.navigate('MyCode', { modal: true })} style={styles.low} textStyle={{ color: '#FFFFFF' }} />
      </View>
    </View>
  );
}

/** The four corners of the viewfinder (same as the computer pairing screen) */
function Corners() {
  const side = { position: 'absolute', width: 34, height: 34, borderColor: '#FFFFFF' } as const;
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={[side, { left: 0, top: 0, borderLeftWidth: 4, borderTopWidth: 4, borderTopLeftRadius: 16 }]} />
      <View style={[side, { right: 0, top: 0, borderRightWidth: 4, borderTopWidth: 4, borderTopRightRadius: 16 }]} />
      <View style={[side, { left: 0, bottom: 0, borderLeftWidth: 4, borderBottomWidth: 4, borderBottomLeftRadius: 16 }]} />
      <View style={[side, { right: 0, bottom: 0, borderRightWidth: 4, borderBottomWidth: 4, borderBottomRightRadius: 16 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 16, zIndex: 2 },
  mid: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  denied: { alignItems: 'center', gap: 8, padding: 24, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.08)' },
  big: { color: '#FFFFFF', fontSize: 20, lineHeight: 27, fontWeight: '700', textAlign: 'center' },
  small: { color: 'rgba(255,255,255,0.75)', fontSize: 15, lineHeight: 21, textAlign: 'center' },
  bottom: { paddingHorizontal: 24, paddingTop: 10, flexDirection: 'row', gap: 10 },
  low: { flex: 1, backgroundColor: 'rgba(255,255,255,0.18)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.28)' },
});
