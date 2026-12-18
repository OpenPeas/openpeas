// Sign up, forgot password, and the verification code.
// On the server the two paths are the same thing: receiving the code proves the email is yours, then the password is set to what was just entered. Once set you are signed in and the root navigation switches pages itself.
// One page in two steps (enter email and password -> enter code); the password lives only in this page's memory; going back from the code step returns to the first step, and what was typed stays.
import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { api } from '../../services/api';
import { useSession } from '../../services/session';
import { providersFor } from '../../services/signIn.ts';
import { authError, emailLooksValid, RESEND_SECONDS, type AuthErr } from './authErrors.ts';
import { AUTH_MAX, BackCircle, CodeBoxes, EmailRow, FieldCard, OrDivider, PasswordRow, Pill, RichLine, UnderCard, useAuthColors, useAuthWide } from './AuthUI';
import { canResend, resendLeft } from './countdown.ts';
import { takeHandOff } from './handoff.ts';
import { useOpenLegal, useServerConfig } from './legalLinks.ts';
import { ProviderButtons } from './ProviderButtons';
import { useSwitchGuard } from './LoginScreen';
import { devShot } from './devShot.ts';

type Mode = 'signup' | 'reset';

export function EmailSetupScreen({ navigation, route }: { navigation: any; route: { params?: { mode?: Mode; email?: string } } }) {
  const c = useAuthColors();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const wide = useAuthWide();
  const { signUp } = useSession();
  const [before, switching] = useSwitchGuard();
  const mode: Mode = route.params?.mode === 'reset' ? 'reset' : 'signup';
  const cfg = useServerConfig();
  const openLegal = useOpenLegal(cfg);

  // Dev build screenshots: stop directly in a given state (devShot.ts)
  const shot = devShot();
  const shotCode = shot && shot.code !== undefined;
  const [email, setEmail] = useState(route.params?.email ?? '');
  const [password, setPassword] = useState(() => shot?.password ?? (mode === 'signup' ? takeHandOff() : (takeHandOff(), '')));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<AuthErr | null>(shot?.err && !shotCode ? { key: shot.err, params: shot.errParams, field: shot.field as 'password' | undefined } : null);
  // The code step
  const [challenge, setChallenge] = useState<string | null>(shotCode ? 'shot' : null);
  const [code, setCode] = useState(shot?.code ?? '');
  const [codeErr, setCodeErr] = useState<AuthErr | null>(shotCode && shot?.err ? { key: shot.err, params: shot.errParams, field: shot.field ?? (shot.codeDead || shot.err === 'error.code' ? 'code' : undefined), codeDead: shot.codeDead } : null);
  const [sentAt, setSentAt] = useState(shotCode ? Date.now() - (RESEND_SECONDS - (shot?.left ?? RESEND_SECONDS)) * 1000 : 0);
  const [now, setNow] = useState(Date.now());
  const pwRef = useRef<any>(null);

  const methods = shot?.methods ?? (cfg && Array.isArray(cfg.login_methods) ? cfg.login_methods : []);
  const providers = mode === 'signup' ? providersFor(methods) : [];

  // Countdown: refreshed every second, computed from the time it was sent (also correct after returning from the background)
  useEffect(() => {
    if (!challenge) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [challenge]);
  const left = challenge ? resendLeft(sentAt, now, RESEND_SECONDS) : 0;
  const codeDead = !!codeErr?.codeDead;

  // The code step handles system back (Android back key, iOS edge swipe) by going back to the first step first, not leaving this page
  const stepRef = useRef(challenge);
  stepRef.current = challenge;
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (e: any) => {
        if (!stepRef.current) return;
        e.preventDefault();
        backToForm();
      }),
    [navigation],
  );

  const backToForm = () => {
    setChallenge(null);
    setCode('');
    setCodeErr(null);
  };

  const sendCode = async (): Promise<boolean> => {
    const e = email.trim();
    try {
      const r = await api.emailStart(e);
      setChallenge(r.challenge_id);
      setSentAt(Date.now());
      setNow(Date.now());
      setCode('');
      setCodeErr(null);
      return true;
    } catch (x) {
      const r = authError(x, 'send');
      if (challenge) setCodeErr(r.codeDead || codeDead ? { ...r, codeDead: true } : r);
      else setErr(r);
      return false;
    }
  };

  const next = async () => {
    const e = email.trim();
    if (busy || !e || !password) return;
    if (!emailLooksValid(e)) {
      setErr({ key: 'error.email' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      // A password that does not qualify is blocked before the code is sent, so a code is not wasted
      await api.passwordCheck(password);
    } catch (x) {
      setBusy(false);
      setErr(authError(x, 'check'));
      return;
    }
    if (!(await before(e))) {
      setBusy(false);
      return;
    }
    await sendCode();
    setBusy(false);
  };

  const verify = async (value: string) => {
    if (!challenge || value.length !== 6 || busy) return;
    setBusy(true);
    setCodeErr(null);
    try {
      await signUp(challenge, value, password, email.trim(), switching.current);
    } catch (x) {
      setCode('');
      const r = authError(x, 'code');
      // The server's common-password list is stricter than the phone's: go back to the first step to change the password, the code is still usable
      if (r.field === 'password') {
        setChallenge(null);
        setErr(r);
      } else setCodeErr(r);
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (!canResend(left, codeDead, busy)) return;
    setBusy(true);
    await sendCode();
    setBusy(false);
  };

  const backToLogin = () => {
    // "Already have an account? Sign in" and "Remembered? Sign in": back to the sign-in page, carrying the email back
    if (typeof navigation.popTo === 'function') navigation.popTo('Login', { email: email.trim() || undefined });
    else navigation.goBack();
  };

  const header = (title: string, sub: React.ReactNode) => (
    <>
      <Text accessibilityRole="header" style={{ color: c.text, fontSize: 26, lineHeight: 33, fontWeight: '700', marginTop: wide ? 64 : insets.top + 70, paddingHorizontal: 18 }}>
        {title}
      </Text>
      <View style={{ marginTop: 6, paddingHorizontal: 18 }}>{sub}</View>
    </>
  );

  const body = challenge ? (
    <>
      {header(
        tr('login.codeTitle'),
        <RichLine text={tr('login.codeSent', { email: email.trim() })} style={{ color: c.label, fontSize: 16, lineHeight: 23 }} />,
      )}
      <View style={{ marginTop: 22 }}>
        <CodeBoxes
          value={code}
          error={!!codeErr && codeErr.field === 'code'}
          editable={!busy}
          autoFocus
          onChange={(v) => {
            setCode(v);
            if (codeErr && !codeErr.codeDead) setCodeErr(null);
            if (v.length === 6 && !codeDead) verify(v);
          }}
        />
      </View>
      {codeErr ? <UnderCard text={tr(codeErr.key, codeErr.params)} error /> : <UnderCard text={tr(mode === 'signup' ? 'login.codeHintSignup' : 'login.codeHintReset')} />}
      <Pill
        label={canResend(left, codeDead, false) ? tr('login.resend') : tr('login.resendIn', { n: left })}
        onPress={resend}
        disabled={!canResend(left, codeDead, busy)}
        height={44}
        style={{ marginTop: 18 }}
      />
      <Text style={{ color: c.small, fontSize: 14, lineHeight: 19, textAlign: 'center', marginTop: 12, paddingHorizontal: 10 }}>{tr('login.codeHelp')}</Text>
    </>
  ) : (
    <>
      {header(
        tr(mode === 'signup' ? 'pairing.signupTitle' : 'pairing.resetTitle'),
        <Text style={{ color: c.label, fontSize: 16, lineHeight: 23 }}>{tr(mode === 'signup' ? 'login.signupIntro' : 'pairing.resetIntro')}</Text>,
      )}
      <View style={{ marginTop: 22 }}>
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
            placeholder={tr(mode === 'signup' ? 'login.signupPwPlaceholder' : 'login.newPwPlaceholder')}
            value={password}
            onChange={(v) => {
              setPassword(v);
              setErr(null);
            }}
            kind="new"
            onSubmit={next}
            error={err?.field === 'password'}
          />
        </FieldCard>
      </View>
      {err ? <UnderCard text={tr(err.key, err.params)} error /> : <UnderCard text={tr('login.pwRule')} />}
      <Pill label={tr('pairing.next')} onPress={next} disabled={busy || !email.trim() || !password} style={{ marginTop: 16 }} />
      {mode === 'signup' ? (
        <>
          <RichLine text={tr('login.agreeNext')} onLink={openLegal} style={{ color: c.small, fontSize: 14, lineHeight: 19, textAlign: 'center', marginTop: 12, paddingHorizontal: 10 }} />
          {providers.length > 0 ? (
            <>
              <OrDivider />
              <ProviderButtons providers={providers} mode="signUp" onSignedIn={() => {}} />
            </>
          ) : null}
        </>
      ) : null}
      <Pill kind="secondary" label={tr(mode === 'signup' ? 'pairing.haveAccount' : 'pairing.remembered')} onPress={backToLogin} style={{ marginTop: 22 }} />
    </>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
    <ScrollView
      style={{ backgroundColor: c.bg }}
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ flexGrow: 1, justifyContent: wide ? 'center' : 'flex-start', paddingHorizontal: 16, paddingBottom: insets.bottom + 24 }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <View style={{ width: '100%', maxWidth: AUTH_MAX, alignSelf: 'center' }}>{body}</View>
    </ScrollView>
      {/* The back button floats at the top left (16 from the left, 62 from the top) and does not move when the content scrolls */}
      <View style={{ position: 'absolute', left: 16, top: insets.top + 8 }}>
        <BackCircle onPress={() => (challenge ? backToForm() : navigation.goBack())} />
      </View>
    </View>
  );
}
