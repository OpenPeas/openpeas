// Several bottom sheets of pairing v3:
// - CodeBox: the check number (6 digits, "123 456"), one block per computer waiting for allow on the allow screen, and the computer's allow popup shows the same one
// - JoinedSheet: the first time entering Pane (the paths without scanning): "Added", "You can use {N} computers in your account: ...", and the same screen asks about notifications
// - LoginNoticeSheet: the sign-in notice: a new-phone card, "Not me, remove" and "Got it", one at a time
// The sign-in notice is not drawn yet, so it was first built like the existing similar bottom sheets (confirmation white card: a light-red full row does the thing, a light-grey full row does not).
import { useSecureScreen } from '../../ui/secureScreen';
import React, { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Sheet } from '../../ui/Sheet';
import { Button, Group, Row } from '../../ui/primitives';
import { Sym } from '../../ui/native';
import { noOrphan } from '../../ui/fmt.ts';
import { useTheme } from '../../theme/ThemeProvider';
import { MONO, PillButton } from '../../ui/kit';
import { clearJustJoined, dismissNotice, removeNoticePhone, usePairing } from '../../pairing/store.ts';
import type { LoginNotice } from '../../services/api.ts';
import { agoText } from '../task/model';
import { methodText } from './deviceText';
import { NotifyCard, useShouldAskNotifications } from './NotifyCard';

/** The 6 digits in two groups "123 456", centered (system rounded monospaced digits, as easy to read as a clock). Screen readers read it as one 6-digit string. */
export function CodeBox({ code }: { code: string }) {
  useSecureScreen(); // Android blocks screenshots
  const t = useTheme();
  return (
    <View accessible accessibilityLabel={code.replace(/ /g, '')} style={{ backgroundColor: t.grouped, borderRadius: 18, borderCurve: 'continuous', paddingVertical: 14, paddingHorizontal: 14, flexDirection: 'row', justifyContent: 'center', gap: 18 }}>
      {code.split(' ').map((g, i) => (
        <Text key={i} style={{ color: t.text, fontSize: 34, lineHeight: 41, fontWeight: '600', ...(Platform.OS === 'ios' ? { fontFamily: 'ui-rounded' } : { fontFamily: MONO }), fontVariant: ['tabular-nums'], letterSpacing: 3 }}>{g}</Text>
      ))}
    </View>
  );
}

/** Done (connected, added): a green check, one sentence; if the system has not asked about notifications yet, ask on the same sheet */
export function Done({ title, body, askNotify, onDone }: { title: string; body?: string; askNotify?: boolean; onDone: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const ask = useShouldAskNotifications();
  return (
    <View style={{ alignItems: 'center', gap: 10 }}>
      <Sym name="checkmark.circle.fill" else="checkLarge" size={44} weight="regular" color={t.okMark} />
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center' }}>{title}</Text>
      {body ? <Text lineBreakStrategyIOS="standard" style={{ color: t.textSub, fontSize: 16, lineHeight: 23, textAlign: 'center', paddingHorizontal: 8 }}>{noOrphan(body)}</Text> : null}
      {!askNotify || ask === false ? <Button label={tr('pairing.ok')} onPress={onDone} style={{ alignSelf: 'stretch', marginTop: 6 }} /> : ask ? <NotifyCard onDone={onDone} /> : null}
    </View>
  );
}

/** Added: which computers in the account can be used, asking about notifications on the same screen. The root navigation shows it on the 4-tab set. */
export function JoinedSheet() {
  const { t: tr } = useTranslation();
  const { justJoined } = usePairing();
  const names = justJoined?.names ?? [];
  return (
    <Sheet visible={!!justJoined} onDismiss={clearJustJoined}>
      {justJoined ? <Done title={tr('pairing.joinedTitle')} body={names.length ? tr('pairing.joinedBody', { n: names.length, names: names.join(tr('proc.foldSep')) }) : undefined} askNotify onDone={clearJustJoined} /> : null}
    </Sheet>
  );
}

/** The sign-in method in "{model} just signed in to your account with {method}": Apple, Google, email. */
export function noticeMethod(m: string | null | undefined, tr: (k: string) => string): string | null {
  return m === 'apple' || m === 'google' || m === 'email' ? tr(`notice.${m}`) : null;
}

export function noticeTitle(n: LoginNotice, tr: (k: string, o?: any) => string): string {
  const method = noticeMethod(n.login_method, tr);
  return method ? tr('notice.title', { model: n.phone_label, method }) : tr('notice.titleNoMethod', { model: n.phone_label });
}

/** Sign-in notice: just informs, not tapping it changes nothing. */
export function LoginNoticeSheet() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { notice: n } = usePairing();
  const [busy, setBusy] = useState(false);
  // A sheet on top of a sheet (system Modal on Modal) is unstable on iOS: the no-network notice is written within this layer
  const [err, setErr] = useState(false);
  if (!n) return <Sheet grouped visible={false} />;
  // The second line of the new-phone card: "just now  signed in with Apple"
  const sub = [agoText(n.at, Date.now(), tr), methodText(n.login_method, tr)].filter(Boolean).join('  ');
  return (
    <Sheet grouped visible onDismiss={busy ? undefined : dismissNotice} title={noticeTitle(n, tr)}>
      <Group>
        <Row title={n.phone_label} subtitle={sub || undefined} chevron={false} last />
      </Group>
      <Text style={{ color: err ? t.redText : t.textSub, fontSize: 15, lineHeight: 21, paddingHorizontal: 18 }}>{err ? tr('computers.needNet') : tr('notice.body')}</Text>
      <View style={{ gap: 10 }}>
        <PillButton
          label={tr('notice.remove')}
          danger
          feel="done"
          disabled={busy}
          onPress={async () => {
            setBusy(true);
            setErr(false);
            try {
              await removeNoticePhone(n);
            } catch {
              setErr(true);
            } finally {
              setBusy(false);
            }
          }}
        />
        <PillButton label={tr('notice.ok')} disabled={busy} onPress={() => (setErr(false), dismissNotice())} />
      </View>
    </Sheet>
  );
}
