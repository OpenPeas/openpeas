// Scan the code on the computer: camera permission -> rear camera -> scan the QR code -> the same connection flow as pasting a code.
// The simulator has no camera: shows "This device has no usable camera", and during development go back to the previous page to paste the code.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Share, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Camera, useCameraDevice, useCameraPermission, useCodeScanner } from 'react-native-vision-camera';
import { Button, Group, Muted, Row } from '../../ui/primitives';
import { Page } from '../../ui/page';
import { PillButton, Spinner } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { clearJustConnected, connect, switchServerFromCode } from '../../pairing/store.ts';
import { getServerConfig } from '../../services/api';
import type { ScanOutcome } from '../../pairing/flow.ts';
import { ScanResultSheet } from './ScanResultSheet';

// mode: none = the onboarding page scan; 'add' = Me > Devices > Add a computer; 'server' = sign-in page "Use your own server"
export function ScanCodeScreen({ navigation, route }: { navigation: any; route?: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const mode: 'add' | 'server' | undefined = route?.params?.mode;
  // The app opened by the system camera scanning a code (goPair in RootNavigator): the code is already in hand, so do not open the camera or ask for camera permission, go straight into the connection flow
  const linkCode: string | undefined = route?.params?.code;
  const [macUrl, setMacUrl] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  useEffect(() => {
    if (mode === 'add') getServerConfig().then((c) => setMacUrl(c.downloads?.mac ?? null)).catch(() => {});
  }, [mode]);
  const { hasPermission, requestPermission } = useCameraPermission();
  const [asked, setAsked] = useState(false);
  const device = useCameraDevice('back');
  const [result, setResult] = useState<null | { outcome: ScanOutcome; pcName?: string }>(null);
  const busy = useRef(false);

  // Ask for camera permission on first arrival (the system popup, its explanation text is in Info.plist: "Used to scan the code on your computer.")
  useEffect(() => {
    if (!linkCode && !hasPermission && !asked) {
      setAsked(true);
      requestPermission();
    }
  }, [linkCode, hasPermission, asked, requestPermission]);

  const onScanned = useCallback(async (value: string) => {
    if (busy.current) return;
    busy.current = true;
    if (mode === 'server') {
      // Self-hosted server: switch to the server in the code, go back to the sign-in page, and after signing in connect this computer directly
      const r = await switchServerFromCode(value);
      if (r.ok) navigation.goBack();
      else setResult({ outcome: r.outcome });
      return;
    }
    const r = await connect(value);
    if (r.outcome === 'connected' && mode === 'add') {
      // Add computer: go back to the list, with a green bar at the top "{computer name} added", and no "Connected" popup again
      clearJustConnected();
      // Go back to the original "Devices" page and carry the params. navigate in React Navigation 7 would push another "Devices" layer,
      // and going back would take two taps to return to "Me" (found in the simulator walkthrough)
      navigation.popTo('Computers', { added: r.pcName });
    } else if (r.outcome === 'connected') navigation.popToTop();
    else setResult(r);
  }, [navigation, mode]);

  useEffect(() => {
    if (linkCode) void onScanned(linkCode);
  }, [linkCode, onScanned]);

  const scanner = useCodeScanner({
    codeTypes: ['qr'],
    onCodeScanned: (codes) => {
      const v = codes.find((c) => c.value)?.value;
      if (v) onScanned(v);
    },
  });

  // Make the viewfinder as large as possible: fill the row, and in portrait no more than half the screen
  const win = useWindowDimensions();
  const box = { height: Math.round(Math.min(Math.min(win.width, 640) - 32, win.height * 0.5)) };
  const body = (() => {
    if (linkCode) {
      return (
        <View style={[styles.cam, styles.center, box, { backgroundColor: t.card }]}>
          <Spinner color={t.textSub} />
          <Text style={[styles.say, { color: t.text }]}>{tr('pairing.linkConnecting')}</Text>
        </View>
      );
    }
    if (!hasPermission && asked) {
      // The camera position is replaced with an explanation
      return (
        <View style={[styles.cam, styles.center, box, { backgroundColor: t.card }]}>
          <Sym name="camera" else="camera" size={34} weight="regular" color={t.textSub} />
          <Text style={[styles.say, { color: t.text }]}>{tr('pairing.noCamera')}</Text>
          <Text style={[styles.why, { color: t.textSub }]}>{tr('pairing.noCameraBody')}</Text>
          <Button label={tr('pairing.goSettings')} onPress={() => Linking.openSettings()} style={{ alignSelf: 'stretch', marginTop: 8 }} />
        </View>
      );
    }
    if (!device) {
      return (
        <View style={[styles.cam, styles.center, box, { backgroundColor: t.card }]}>
          <Sym name="camera" else="camera" size={34} weight="regular" color={t.textSub} />
          <Text style={[styles.say, { color: t.text }]}>{tr('pairing.noCameraDevice')}</Text>
          <Text style={[styles.why, { color: t.textSub }]}>{tr('pairing.noCameraDeviceBody')}</Text>
        </View>
      );
    }
    return (
      <View style={[styles.cam, box]}>
        <Camera style={StyleSheet.absoluteFill} device={device} isActive={!result && hasPermission} codeScanner={scanner} />
        <Corners />
        <Text style={styles.camText}>{tr('pairing.scanning')}</Text>
      </View>
    );
  })();

  return (
    <View style={{ flex: 1 }}>
      <Page title={tr(mode === 'add' ? 'pairing.addTitle' : mode === 'server' ? 'pairing.ownServerTitle' : 'pairing.scanTitle')} typing>
        <Muted>{tr(mode === 'add' ? 'pairing.addBody' : mode === 'server' ? 'pairing.ownServerBody' : 'pairing.scanHint')}</Muted>
        {body}
        {mode === 'server' ? <Muted>{tr('pairing.ownServerNote')}</Muted> : null}
        {mode === 'add' && macUrl ? (
          <Group>
            <Row title={tr('pairing.addNotInstalled')} action onPress={() => Share.share({ message: macUrl, url: macUrl }).catch(() => {})} last />
          </Group>
        ) : null}
        {__DEV__ && mode ? (
          // The simulator has no camera: dev builds paste the code, using the same flow
          <View style={{ gap: 8 }}>
            <TextInput value={pasted} onChangeText={setPasted} autoCapitalize="none" autoCorrect={false} multiline blurOnSubmit returnKeyType="go" onSubmitEditing={() => pasted.trim() && ((busy.current = false), onScanned(pasted.trim()))} accessibilityLabel={tr('pairing.devPaste')} placeholder={tr('pairing.devPaste')} placeholderTextColor={t.textSub} style={[styles.input, { backgroundColor: t.card, color: t.text }]} />
            <PillButton label={tr('pairing.devConnect')} disabled={!pasted.trim()} onPress={() => ((busy.current = false), onScanned(pasted.trim()))} />
          </View>
        ) : null}
      </Page>
      <ScanResultSheet
        outcome={result?.outcome}
        pcName={result?.pcName}
        onClose={() => {
          const ok = result?.outcome === 'APE5';
          setResult(null);
          busy.current = false; // "Scan again": keep scanning
          if (linkCode) navigation.setParams({ code: undefined }); // the code brought by the link has been used, keep scanning with the camera
          if (ok) navigation.popToTop();
        }}
      />
    </View>
  );
}

/** The four corners of the viewfinder, like the system camera scan, not a full circle */
function Corners() {
  const side = { position: 'absolute', width: 34, height: 34, borderColor: '#FFFFFF' } as const;
  return (
    <View style={styles.frame}>
      <View style={[side, { left: 0, top: 0, borderLeftWidth: 4, borderTopWidth: 4, borderTopLeftRadius: 16 }]} />
      <View style={[side, { right: 0, top: 0, borderRightWidth: 4, borderTopWidth: 4, borderTopRightRadius: 16 }]} />
      <View style={[side, { left: 0, bottom: 0, borderLeftWidth: 4, borderBottomWidth: 4, borderBottomLeftRadius: 16 }]} />
      <View style={[side, { right: 0, bottom: 0, borderRightWidth: 4, borderBottomWidth: 4, borderBottomRightRadius: 16 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  cam: { borderRadius: radius.card, borderCurve: 'continuous', backgroundColor: '#2A2826', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  center: { gap: 8, padding: 24 },
  say: { fontSize: 20, lineHeight: 27, fontWeight: '700', textAlign: 'center' },
  why: { fontSize: 16, lineHeight: 23, textAlign: 'center' },
  frame: { width: '66%', aspectRatio: 1 },
  camText: { position: 'absolute', bottom: 18, color: '#FFFFFF', fontSize: 15 },
  input: { minHeight: 64, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 10, fontSize: 14 },
});
