// The Apple and Google buttons on the sign-in and sign-up pages.
// - Apple: the system button ASAuthorizationAppleIDButton (native view PPAppleButton, ios/CouchShip/PPAuthUI.swift),
//   signIn on the sign-in page, signUp on the sign-up page; black in light mode, white in dark; capsule. The text and logo are drawn by the system, we neither draw nor write them.
// - Google: Google's dark style (background #131314, 1 px #8E918F inner border, text #E3E3E3, the standard four-color G), the same width and height 54 as Apple.
// Which ones are shown is decided by services/signIn.ts providersFor (listed in the server login_methods and configured in this app version).
// The flow after tapping: system sign-in sheet -> get id_token -> whether to ask about switching account first -> sign in.
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useConfirm, useNotice } from '../../ui/kit';
import { providerToken } from '../../services/signIn.ts';
import { providerErrorKey, switchNeedsConfirm, type Provider } from '../../services/idp.ts';
import { useSession } from '../../services/session';
import { fit } from '../../ui/fit.ts';
import { useAuthColors } from './AuthUI';
import { NativeAppleButton } from './nativeAppleButton.ts';

export type ProviderMode = 'signIn' | 'signUp';

export function AppleButton({ mode, onPress, disabled }: { mode: ProviderMode; onPress: () => void; disabled?: boolean }) {
  const c = useAuthColors();
  if (!NativeAppleButton) return null;
  return (
    <View pointerEvents={disabled ? 'none' : 'auto'} style={{ height: 54, opacity: disabled ? 0.5 : 1 }}>
      <NativeAppleButton buttonType={mode} dark={c.dark} onAppleTap={onPress} style={{ height: 54, width: '100%' }} />
    </View>
  );
}

// The standard Google "G" logo (the four-color path given by the Google Sign-In branding guidelines, proportions unchanged)
const G_PATHS: [string, string][] = [
  ['#EA4335', 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'],
  ['#4285F4', 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'],
  ['#FBBC05', 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'],
  ['#34A853', 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'],
];

export function GoogleButton({ mode, onPress, disabled }: { mode: ProviderMode; onPress: () => void; disabled?: boolean }) {
  const { t: tr } = useTranslation();
  const label = tr(mode === 'signUp' ? 'login.googleSignUp' : 'login.googleSignIn');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => ({
        height: 54,
        borderRadius: 27,
        backgroundColor: '#131314',
        borderWidth: 1,
        borderColor: '#8E918F',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      <Svg width={20} height={20} viewBox="0 0 48 48" style={{ marginRight: 10 }}>
        {G_PATHS.map(([fill, d]) => (
          <Path key={fill} fill={fill} d={d} />
        ))}
      </Svg>
      <Text {...fit(17, 14)} style={{ color: '#E3E3E3', fontSize: 17, fontWeight: '500' }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A group of buttons: tapping goes through the system sign-in sheet, gets the id_token, checks whether to ask about switching account, then signs in. Tapping on the sign-in page and the sign-up page gives the same result (first use is sign-up). */
export function ProviderButtons({ providers, mode, onSignedIn }: { providers: Provider[]; mode: ProviderMode; onSignedIn: () => void }) {
  const { t: tr } = useTranslation();
  const notice = useNotice();
  const confirm = useConfirm();
  const { signInWith, lastEmail, notice: sessionNotice } = useSession();
  const [busy, setBusy] = useState<Provider | null>(null);
  if (providers.length === 0) return null;

  const go = async (p: Provider) => {
    if (busy) return;
    setBusy(p);
    try {
      const { idToken, email, nonce } = await providerToken(p);
      let switching = false;
      if (switchNeedsConfirm(lastEmail, email, sessionNotice)) {
        const ok = await confirm({ title: tr('account.switchTitle'), body: tr('account.switchBody', { email: lastEmail }), confirm: tr('account.switchGo') });
        if (!ok) return;
        switching = true;
      }
      await signInWith(p, idToken, email, switching, nonce);
      onSignedIn();
    } catch (e) {
      const k = providerErrorKey(e);
      if (k) notice(tr(k));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ gap: 10 }}>
      {providers.map((p) =>
        p === 'apple' ? (
          <AppleButton key={p} mode={mode} disabled={busy !== null} onPress={() => go(p)} />
        ) : (
          <GoogleButton key={p} mode={mode} disabled={busy !== null} onPress={() => go(p)} />
        ),
      )}
    </View>
  );
}
