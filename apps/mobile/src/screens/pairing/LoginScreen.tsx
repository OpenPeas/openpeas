// Sign in.
// Top to bottom: icon and warm glow, CouchShip, one line; email and password white card; "Sign in"; "Forgot password" "Sign up";
// "or" + Apple, Google (shown only if listed in the server login_methods and this app version is configured for them; if neither, "or" is not shown either);
// "By signing in you agree to the Terms of Use and Privacy Policy." (always shown, and also the entry to the privacy policy from the first page);
// the line "Free and open source" and "Privacy and open source >" (not shown until the repository is public, legal.ts REPO_URL); the server line at the bottom.
// When coming back from "Delete account" the top says the APC8 line; for someone who signed out it says "Last signed in as {email}"; for a removed one it says "Removed".
import { OFFICIAL_BASE } from '../../services/api';
import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Sym } from '../../ui/native';
import { flat } from '../../ui/fmt.ts';
import { switchToOfficialServer, usePairing } from '../../pairing/store.ts';
import { useConfirm } from '../../ui/kit';
import { useSession } from '../../services/session';
import { onOwnServer, providersFor } from '../../services/signIn.ts';
import { API_BASE } from '../../services/api';
import type { Provider } from '../../services/idp.ts';
import { authError, emailLooksValid, type AuthErr } from './authErrors.ts';
import { AUTH_MAX, EmailRow, FieldCard, OrDivider, PasswordRow, Pill, RichLine, UnderCard, useAuthColors, useAuthWide } from './AuthUI';
import { ProviderButtons } from './ProviderButtons';
import { Glow } from '../../ui/Glow';
import { REPO_URL, serverHost, showOpenSource } from './legal.ts';
import { useOpenLegal, useServerConfig } from './legalLinks.ts';
import { handOff } from './handoff.ts';
import { devShot } from './devShot.ts';

/**
 * Ask first when signing in with another account: after switching, the computers of the original account can no longer be seen. Sign in, sign up and forgot password all ask.
 * Returns [the before called prior to sign-in, whether it was asked and "Switch account" was tapped].
 */
export function useSwitchGuard(): [(email: string) => Promise<boolean>, React.MutableRefObject<boolean>] {
  const { t: tr } = useTranslation();
  const confirm = useConfirm();
  const { lastEmail, notice } = useSession();
  const switching = useRef(false);
  const before = (email: string) =>
    !lastEmail || notice === 'deleted' || notice === 'removed' || email.toLowerCase() === lastEmail.toLowerCase()
      ? Promise.resolve(true)
      : confirm({ title: tr('account.switchTitle'), body: tr('account.switchBody', { email: lastEmail }), confirm: tr('account.switchGo') }).then((ok) => {
          if (ok) switching.current = true;
          return ok;
        });
  return [before, switching];
}

export function LoginScreen({ navigation, route }: { navigation: any; route?: { params?: { email?: string } } }) {
  const c = useAuthColors();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const wide = useAuthWide();
  const shot = devShot();
  const session = useSession();
  const { signIn } = session;
  const lastEmail = shot?.lastEmail ?? session.lastEmail;
  const notice = shot ? (shot.deleted ? 'deleted' : null) : session.notice;
  const deleted = notice === 'deleted';
  // The server name and sign-in methods come from the server config (the bottom line of the sign-in page); computers brought by scanning a self-hosted server code are shown at the top
  const pairing = usePairing();
  const { phone } = pairing;
  const pendingClaim = shot?.own ?? pairing.pendingClaim;
  // When another phone changed the password and this one was removed from the account, the sign-in is also void and lands on this page: it says "Removed", and must be added to the account again
  const removedHere = phone.kind === 'removed';
  const removed = notice === 'removed' || removedHere;
  const [before, switching] = useSwitchGuard();
  const cfg = useServerConfig(pendingClaim);
  const openLegal = useOpenLegal(cfg);

  const [email, setEmail] = useState(shot?.email ?? (deleted ? '' : (lastEmail ?? '')));
  const [password, setPassword] = useState(shot?.password ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<AuthErr | null>(shot?.err && !shot.screen ? { key: shot.err, params: shot.errParams, field: shot.field as 'password' | undefined } : null);
  // Dev build screenshots: go directly to sign-up, reset, or the privacy page (devShot.ts)
  useEffect(() => {
    if (shot?.screen === 'signup' || shot?.screen === 'reset') navigation.navigate('EmailSetup', { mode: shot.screen, email: shot.email ?? '' });
    else if (shot?.screen === 'privacy') navigation.navigate('PrivacyOpenSource');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pwRef = useRef<TextInput>(null);

  // When coming back from the sign-up or reset page via "Already have an account? Sign in", carry the email back
  const backEmail = route?.params?.email;
  useEffect(() => {
    if (backEmail) setEmail(backEmail);
  }, [backEmail]);

  const methods = shot?.methods ?? (cfg && Array.isArray(cfg.login_methods) ? cfg.login_methods : []);
  const providers: Provider[] = providersFor(methods);
  // If the server does not list email, the email block is not shown (shown as usual when the config cannot be fetched)
  const emailOn = !cfg || methods.length === 0 || methods.includes('email');
  const server = shot?.own ? shot.own.server : (shot?.serverName ?? cfg?.name ?? null);
  const openSource = showOpenSource(shot?.repo ?? REPO_URL);
  // Arrived by scanning a code on the computer: when the code points to the official server, still show that computer (it connects after sign-in), but do not say "not the official server" and do not offer "Switch back to official"
  // (a scan with the camera of an official-server code made the sign-in page describe the official server as a self-hosted one)
  const own = !!pendingClaim;
  // The connected server is not the official one: just switched by scanning (pendingClaim), or the one recorded last time (after the app restarts pendingClaim is gone, and "Switch back to official" was no longer offered,
  // a phone that scanned a staging computer's code got stuck on staging after a restart, and the sign-in page neither showed it nor could switch back)
  const ownServer = pendingClaim ? pendingClaim.server !== OFFICIAL_BASE : onOwnServer();
  const ownHost = shot?.own ? serverHost(shot.own.server) : pendingClaim && ownServer ? serverHost(pendingClaim.server) : onOwnServer() ? serverHost(API_BASE) : null;

  const ready = email.trim().length > 0 && password.length > 0 && !busy;

  const signedIn = () => {
    // After sign-in the root navigation switches itself to the onboarding page or the 4 tabs; only a sign-in page popped up from elsewhere needs closing
    if (navigation.canGoBack()) navigation.goBack();
  };

  const submit = async () => {
    if (!ready) return;
    const e = email.trim();
    if (!emailLooksValid(e)) {
      setErr({ key: 'error.email' });
      return;
    }
    if (!(await before(e))) return;
    setBusy(true);
    setErr(null);
    try {
      await signIn(e, password, switching.current);
      signedIn();
    } catch (x) {
      const r = authError(x, 'login');
      setErr(r);
      if (r.field === 'password') {
        setPassword('');
        pwRef.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  };

  const goSetup = (mode: 'signup' | 'reset') => {
    // The password is not put into navigation params (navigation state gets saved), a one-time handoff is used
    handOff(mode === 'signup' ? password : '');
    navigation.navigate('EmailSetup', { mode, email: email.trim() });
  };

  // Short screens (SE) shrink a bit; for common models the icon is 96, with more room above
  const short = useWindowDimensions().height < 750;
  const top = insets.top + (own ? 18 : short ? 20 : 48);
  const iconSize = own ? 56 : short ? 72 : 96;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="never"
      style={{ backgroundColor: c.bg }}
      contentContainerStyle={{ flexGrow: 1, justifyContent: wide ? 'center' : 'flex-start', paddingHorizontal: 16, paddingTop: wide ? 24 : top, paddingBottom: insets.bottom + 16 }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <View style={{ width: '100%', maxWidth: AUTH_MAX, alignSelf: 'center', flexGrow: wide ? 0 : 1 }}>
        <Glow top={iconSize / 2} dark={c.dark} />
        <View style={{ alignItems: 'center' }}>
          {/* The shadow is drawn on an outer layer: when the image has rounded corners itself it would clip the shadow */}
          <View style={{ borderRadius: iconSize * 0.27, backgroundColor: '#1E9A4E', shadowColor: '#07623A', shadowOpacity: c.dark ? 0 : 0.28, shadowRadius: 20, shadowOffset: { width: 0, height: 10 } }}>
            <Image source={require('../../assets/app-icon.png')} style={{ width: iconSize, height: iconSize, borderRadius: iconSize * 0.225 }} accessibilityIgnoresInvertColors accessible={false} />
          </View>
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: own || short ? 30 : 38, fontWeight: '700', letterSpacing: -0.8, marginTop: own ? 12 : 18 }}>
            OpenPeas
          </Text>
          {own ? null : <Text style={{ color: c.label, fontSize: 17, marginTop: 6, textAlign: 'center' }}>{tr('pairing.welcome')}</Text>}
          {/* When using your own server always show the real domain and say it is not the official one (the server name is written in the other side's config, and can call itself CouchShip) */}
          {ownHost ? (
            <Text accessibilityRole="text" style={{ color: c.label, fontSize: 14, marginTop: 6, textAlign: 'center' }}>
              {flat(tr('login.notOfficial', { host: ownHost }))}
            </Text>
          ) : null}
        </View>

        {own ? (
          <View style={{ marginTop: 22, backgroundColor: c.card, borderRadius: 24, borderCurve: 'continuous', paddingVertical: 14, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 28, alignItems: 'center' }}>
              <Sym name="laptopcomputer" else="typeWindowAsks" size={18} weight="medium" color={c.text} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: c.text, fontSize: 17, fontWeight: '600' }} numberOfLines={1}>
                {pendingClaim.pcName}
              </Text>
              <Text style={{ color: c.label, fontSize: 14 }}>{ownServer ? tr('login.ownServerPc', { server: server ?? pendingClaim.server }) : tr('login.officialPc')}</Text>
            </View>
          </View>
        ) : null}

        {/* The line above the card: after deleting an account, after being removed, after signing out */}
        <View style={{ marginTop: own ? 22 : short ? 26 : 34 }}>
          {deleted ? <Notice text={tr('account.deletedNotice')} /> : null}
          {removedHere && notice !== 'removed' ? (
            <View style={{ paddingHorizontal: 18, marginBottom: 10, gap: 2 }}>
              <Text style={{ color: c.text, fontSize: 15, fontWeight: '700' }}>{tr('pairing.removedTitle')}</Text>
              <Text style={{ color: c.label, fontSize: 14, lineHeight: 20 }}>{tr('pairing.removedBody')}</Text>
            </View>
          ) : null}
          {!deleted && !removed && lastEmail ? <Notice text={tr('account.lastEmail', { email: lastEmail })} /> : null}
        </View>

        {emailOn ? (
          <>
            <FieldCard>
              <EmailRow
                value={email}
                onChange={(v) => {
                  setEmail(v);
                  setErr(null);
                }}
                onSubmit={() => pwRef.current?.focus()}
              />
              <PasswordRow
                ref={pwRef}
                label={tr('pairing.passwordLabel')}
                placeholder={tr('login.pwPlaceholder')}
                value={password}
                onChange={(v) => {
                  setPassword(v);
                  setErr(null);
                }}
                kind="current"
                onSubmit={submit}
                error={err?.field === 'password'}
              />
            </FieldCard>
            <UnderCard text={err ? tr(err.key, err.params) : null} error />
            <Pill label={tr('pairing.loginButton')} onPress={submit} disabled={!ready} style={{ marginTop: 16 }} />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <Pill kind="secondary" label={tr('login.forgot')} onPress={() => goSetup('reset')} style={{ flex: 1 }} />
              <Pill kind="secondary" label={tr('login.toSignup')} onPress={() => goSetup('signup')} style={{ flex: 1 }} />
            </View>
          </>
        ) : null}

        {providers.length > 0 ? (
          <>
            {emailOn ? <OrDivider /> : <View style={{ height: 8 }} />}
            <ProviderButtons providers={providers} mode="signIn" onSignedIn={signedIn} />
          </>
        ) : null}

        {/* The agreement and server lines sink to the bottom of the screen, leaving no big empty area in the middle */}
        {wide ? null : <View style={{ flexGrow: 1 }} />}

        <RichLine
          text={tr('login.agreeSignIn')}
          onLink={openLegal}
          style={{ color: c.label, fontSize: 14, lineHeight: 19, textAlign: 'center', marginTop: 14, paddingHorizontal: 10 }}
        />

        {openSource ? (
          <View style={{ marginTop: 22, alignItems: 'center', gap: 8 }}>
            <Text style={{ color: c.label, fontSize: 14, lineHeight: 21, textAlign: 'center', paddingHorizontal: 14 }}>{tr('login.openSource')}</Text>
            <Pressable accessibilityRole="button" hitSlop={10} onPress={() => navigation.navigate('PrivacyOpenSource')}>
              <Text style={{ color: c.link, fontSize: 15, fontWeight: '600' }}>{tr('login.privacyOpenSource').replace(/\s*›$/, '')}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10, marginTop: openSource ? 12 : 8, minHeight: 32 }}>
          <Text style={{ color: c.label, fontSize: 14 }} numberOfLines={1}>
            {/* A self-hosted server shows the address, not the name: the name is what the server reports itself, and when it has the same name as the official one they cannot be told apart (staging and production are both called CouchShip) */}
            {tr('pairing.serverLine', { name: (ownServer && ownHost) || server || '—' })}
          </Text>
          {ownServer ? (
            <Pressable accessibilityRole="button" onPress={() => switchToOfficialServer()} hitSlop={10}>
              <Text style={{ color: c.link, fontSize: 14, fontWeight: '600' }}>{tr('pairing.backToOfficial')}</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" onPress={() => navigation.navigate('ServerScan', { mode: 'server' })} hitSlop={10}>
              <Text style={{ color: c.link, fontSize: 14, fontWeight: '600' }}>{tr('pairing.ownServer')}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

function Notice({ text }: { text: string }) {
  const c = useAuthColors();
  return <Text style={{ color: c.label, fontSize: 14, lineHeight: 20, paddingHorizontal: 18, marginBottom: 10 }}>{text}</Text>;
}
