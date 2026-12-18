// All devices lost and the original server is gone: recover using the email used when claiming the ID, on the official server (not in the mockups, built to spec).
// Entered from the claim-ID screen and from "Original server gone? ..." under the recovery-words screen; the new phone is already signed in on the official server.
//   enter ID and email -> enter 6-digit code -> "Usable after {time}" (24-hour wait, can enter OpenPeas meanwhile) -> when due, "Get my ID back" -> done.
// On open, ask the server where it stands: if waiting, show the waiting screen directly; if due, show "Ready to recover".
// State clearly that only the ID is recovered, and contacts must wait for the other side to find you or be re-added (the list was on the old server and the lost devices).
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { Page } from '../../ui/page';
import { PillButton } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { type MailStepResult, startMailRecovery, verifyMailRecovery } from '../../people/recoverMail.ts';
import { finishRecoverByMail, idLater, recoverMail } from '../../people/store.ts';

type Step = { s: 'load' } | { s: 'form' } | { s: 'code'; challenge: string; email: string } | { s: 'wait'; due: Date } | { s: 'ready' } | { s: 'done' };

const ERR: Record<MailStepResult | 'gone' | 'auth_cancelled', string> = {
  ok: '',
  bad_code: 'recoverMail.badCode',
  expired: 'recoverMail.expired',
  server_alive: 'recoverMail.serverAlive',
  not_blank: 'recoverMail.notBlank',
  already: 'recoverMail.already',
  too_fast: 'recoverMail.tooFast',
  net: 'pickId.net',
  other: 'pickId.other',
  gone: 'recoverMail.gone',
  auth_cancelled: 'pickId.other',
};

export function RecoverMailScreen() {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const nav = useNavigation<any>();
  const [step, setStep] = useState<Step>({ s: 'load' });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void recoverMail
      .status()
      .then((st) => {
        if (!live) return;
        if (st.state === 'waiting') setStep({ s: 'wait', due: new Date(st.due_at) });
        else if (st.state === 'ready') setStep({ s: 'ready' });
        else setStep({ s: 'form' });
      })
      .catch(() => live && setStep({ s: 'form' }));
    return () => {
      live = false;
    };
  }, []);

  const fail = (k: keyof typeof ERR) => {
    haptic('fail');
    setErr(tr(ERR[k]));
  };
  const send = async () => {
    setBusy(true);
    setErr(null);
    const r = await startMailRecovery(recoverMail, name, email);
    setBusy(false);
    if (r.r === 'ok' && 'challenge' in r) return setStep({ s: 'code', challenge: r.challenge, email: email.trim() });
    fail(r.r);
  };
  const verify = async (challenge: string) => {
    setBusy(true);
    setErr(null);
    const r = await verifyMailRecovery(recoverMail, challenge, code);
    setBusy(false);
    if (r.r === 'ok' && 'due' in r) {
      haptic('done');
      return setStep({ s: 'wait', due: r.due });
    }
    fail(r.r);
  };
  const finish = async () => {
    setBusy(true);
    setErr(null);
    const r = await finishRecoverByMail();
    setBusy(false);
    if (r === 'ok') {
      haptic('done');
      return setStep({ s: 'done' });
    }
    if (r === 'not_yet') return;
    if (r === 'gone') return fail('gone');
    fail(r === 'net' ? 'net' : r === 'auth_cancelled' ? 'auth_cancelled' : 'other');
  };
  const stop = async () => {
    await recoverMail.cancel().catch(() => {});
    setStep({ s: 'form' });
  };
  const leave = () => {
    // Came from the claim-ID screen (new users must claim one): let them into the app first, they can come back later via "Me > Account"
    idLater();
    if (nav.canGoBack()) nav.goBack();
  };
  const when = (d: Date) => new Intl.DateTimeFormat(i18n.language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);

  const field = (label: string, value: string, set: (v: string) => void, more: Partial<React.ComponentProps<typeof TextInput>>) => (
    <View style={[styles.field, { backgroundColor: t.card }]}>
      <Text style={{ color: t.textSub, fontSize: 13 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={(v) => {
          setErr(null);
          set(v);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={{ color: t.text, fontSize: 17, paddingVertical: 4 }}
        {...more}
      />
    </View>
  );
  const error = err ? (
    <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>
      {err}
    </Text>
  ) : null;
  const note = (k: string) => <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, textAlign: 'center' }}>{tr(k)}</Text>;

  if (step.s === 'load')
    return (
      <Page title={tr('recoverMail.title')}>
        <ActivityIndicator color={t.textSub} />
      </Page>
    );
  if (step.s === 'form')
    return (
      <Page title={tr('recoverMail.title')}>
        <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('recoverMail.sub')}</Text>
        {field(tr('recoverMail.idLabel'), name, setName, { textContentType: 'username', returnKeyType: 'next' })}
        {field(tr('recoverMail.mailLabel'), email, setEmail, { keyboardType: 'email-address', textContentType: 'emailAddress', returnKeyType: 'send', onSubmitEditing: () => void send() })}
        {error}
        <PillButton kind="primary" label={tr('recoverMail.send')} disabled={!name.trim() || !email.includes('@') || busy} status={busy ? 'busy' : undefined} onPress={send} />
        {note('recoverMail.contacts')}
      </Page>
    );
  if (step.s === 'code')
    return (
      <Page title={tr('recoverMail.codeTitle')}>
        <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('recoverMail.codeSub', { email: step.email })}</Text>
        {field('', code, setCode, { keyboardType: 'number-pad', textContentType: 'oneTimeCode', maxLength: 6, autoFocus: true, onSubmitEditing: () => void verify(step.challenge) })}
        {error}
        <PillButton kind="primary" feel="done" label={tr('recoverMail.next')} disabled={code.replace(/\D/g, '').length !== 6 || busy} status={busy ? 'busy' : undefined} onPress={() => verify(step.challenge)} />
      </Page>
    );
  if (step.s === 'wait')
    return (
      <Page title={tr('recoverMail.waitTitle', { time: when(step.due) })}>
        <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('recoverMail.waitSub')}</Text>
        {note('recoverMail.contacts')}
        <PillButton kind="primary" label={tr('recoverMail.later')} onPress={leave} />
        <PillButton kind="secondary" label={tr('recoverMail.stop')} onPress={stop} />
      </Page>
    );
  if (step.s === 'ready')
    return (
      <Page title={tr('recoverMail.readyTitle')}>
        {note('recoverMail.contacts')}
        {error}
        <PillButton kind="primary" feel="done" label={tr('recoverMail.go')} disabled={busy} status={busy ? 'busy' : undefined} onPress={finish} />
      </Page>
    );
  return (
    <Page title={tr('recoverMail.doneTitle')}>
      <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('recoverMail.doneSub')}</Text>
      <PillButton kind="primary" label={tr('recoverMail.ok')} onPress={() => (nav.canGoBack() ? nav.goBack() : undefined)} />
    </Page>
  );
}

const styles = StyleSheet.create({
  field: { borderRadius: radius.group, borderCurve: 'continuous', paddingHorizontal: 16, paddingVertical: 10, gap: 2 },
});
