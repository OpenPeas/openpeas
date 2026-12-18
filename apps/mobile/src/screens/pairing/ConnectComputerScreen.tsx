// Connect a computer (onboarding, allowing at the computer, not allowed, 5-phone limit reached, this phone was removed, scan results).
// "Scan" goes to ScanCodeScreen (camera); dev builds also have "Paste code" (the simulator has no camera), using the same connection flow (connect in pairing/store.ts).
// APN2 is only shown in the onboarding set (before entering Pane): after entering Pane, a computer that is waiting shows "Waiting for you to allow on the computer" under "Me > Devices".

/** The download page of the computer client (used when the server has no download address configured) */
const DOWNLOAD_PAGE = 'https://openpeas.com/download';
import React, { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Group, Muted, Row } from '../../ui/primitives';
import { FullNote, Page } from '../../ui/page';
import { PillButton, Spinner } from '../../ui/kit';
import { useTheme } from '../../theme/ThemeProvider';
import { useSession } from '../../services/session';
import { connect, enterWithUsable, refreshAccess, refreshDevices, removeForLimit, sendDownloadLink, usePairing } from '../../pairing/store.ts';
import { entryOf, type AccessRow } from '../../pairing/access.ts';
import { limitPhones } from '../../pairing/devicesModel.ts';
import { getServerConfig, type LimitPhone } from '../../services/api';
import { agoText } from '../task/model';
import { CodeBox } from './PairingSheets';
import type { ScanOutcome } from '../../pairing/flow.ts';
import { useFooterLift } from '../../ui/footerLift';
import { ScanResultSheet } from './ScanResultSheet';
import { OFFICIAL_SITE } from './legal';

/** The website address written in the onboarding */
const SITE_TEXT = 'www.OpenPeas.com';

/** This phone was removed: local data is cleared, "Sign in again" = sign out then go to sign-in, after signing in a new identity is used, and each computer's switch is walked through again. */
export function RemovedView(_props: { navigation: any }) {
  const { t: tr } = useTranslation();
  const { signOutWith } = useSession();
  return (
    <FullNote title={tr('pairing.removedTitle')} body={tr('pairing.removedBody')}>
      <Button label={tr('pairing.relogin')} onPress={() => signOutWith('removed')} />
    </FullNote>
  );
}

export function ConnectComputerScreen({ navigation, route }: { navigation: any; route?: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { account, signOut } = useSession();
  const { phone, access, accessError, entered } = usePairing();
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<null | { outcome: ScanOutcome; pcName?: string }>(null);
  const setup = route?.name === 'SetupConnect';
  // The onboarding set has no bottom tabs: when the content fills a screen and the button is pressed to the bottom, make room for the top and bottom safe areas yourself (simulator walkthrough: "Switch account" was half cut off)
  const insets = useSafeAreaInsets();
  // Leave a gap between the button and the bottom edge, same as the onboarding pages
  const lift = useFooterLift();

  // On entering, check the account's devices and each computer once: if this phone was removed elsewhere, show the removed screen
  useFocusEffect(
    useCallback(() => {
      if (account) {
        refreshDevices();
        refreshAccess();
      }
    }, [account]),
  );

  const sheet = (
    <ScanResultSheet
      outcome={result?.outcome}
      pcName={result?.pcName}
      onClose={() => {
        const ok = result?.outcome === 'APE5';
        setResult(null);
        if (ok && navigation.canGoBack()) navigation.goBack();
      }}
    />
  );
  // The onboarding set has no bottom tabs and no previous page: the title is in the content and the button sits at the bottom within thumb reach; a plain page entered from "Me" has the page name in the top bar
  const wrap = (title: string, children: React.ReactNode, footer?: React.ReactNode) =>
    setup ? (
      <View style={{ flex: 1, backgroundColor: t.grouped }}>
        <ScrollView contentInsetAdjustmentBehavior="never" contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 28 }]} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={[styles.h, { color: t.text }]}>{title}</Text>
          {children}
        </ScrollView>
        {footer ? <View style={[styles.footer, { paddingBottom: lift }]}>{footer}</View> : null}
        {sheet}
      </View>
    ) : (
      <View style={{ flex: 1 }}>
        <Page title={title} footer={footer} typing>{children}</Page>
        {sheet}
      </View>
    );

  if (!account) {
    return (
      <FullNote title={tr('pairing.loginFirst')} body={tr('pairing.loginFirstBody')}>
        <Button label={tr('pairing.withEmail')} onPress={() => navigation.navigate('Login')} />
      </FullNote>
    );
  }

  if (phone.kind === 'removed') return <RemovedView navigation={navigation} />;

  if (phone.kind === 'limit') return wrap(tr('limit.title'), <LimitView phones={phone.phones} />, <PillButton label={tr('limit.dontAdd')} onPress={signOut} />);

  // Just signed in: sign-up and the first check of each computer have not returned yet, so show a spinner first, so the onboarding page does not flash and then switch to "Allow at your computer"
  if (setup && (phone.kind === 'unknown' || phone.kind === 'registering' || (phone.kind === 'active' && access === null && !accessError))) {
    return (
      <View style={[styles.loadingWrap, { backgroundColor: t.grouped }]}>
        <Spinner color={t.textSub} />
      </View>
    );
  }

  if (setup && access && entryOf(access, entered) === 'access')
    return wrap(
      tr('access.title'),
      <AccessView rows={access} />,
      <>
        {access.some((r) => r.state === 'active') ? <Button label={tr('access.useUsable')} onPress={() => enterWithUsable()} /> : null}
        <PillButton label={tr('pairing.switchAccount')} onPress={signOut} />
      </>,
    );

  const doConnect = async (text: string) => {
    setBusy(true);
    try {
      const r = await connect(text);
      // Connected: "Connected" is shown by the root navigation (by now it has switched to 4 tabs); if entered from "Me > Add computer", go back
      if (r.outcome === 'connected') {
        setPasted('');
        if (navigation.canGoBack()) navigation.goBack();
      } else setResult(r);
    } finally {
      setBusy(false);
    }
  };

  // Onboarding when no computer is connected: title, one line of explanation, "Scan", and one line "Not installed on your computer yet? Email me the download link".
  // The earlier three-step explanation, "Send the download address to the computer", and "Browse an example first" were removed; "Switch account" is only kept in the onboarding set without bottom tabs (elsewhere it is in "Me")
  return wrap(
    tr('pairing.connectTitle'),
    <>
      <ConnectGuide head={false} onScan={() => navigation.navigate(setup ? 'SetupScan' : 'ScanCode', { from: tr('pairing.connectTitle') })} />
      {__DEV__ ? (
        <View style={{ gap: 8, marginTop: 20 }}>
          <Muted>{tr('pairing.devPaste')}</Muted>
          <TextInput
            value={pasted}
            onChangeText={setPasted}
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            // For development: pressing Return on the keyboard connects (in simulator automation the button is often covered by the keyboard)
            blurOnSubmit
            returnKeyType="go"
            onSubmitEditing={() => pasted.trim() && !busy && doConnect(pasted)}
            accessibilityLabel={tr('pairing.devPaste')}
            style={[styles.input, { backgroundColor: t.card, color: t.text }]}
          />
          <PillButton label={busy ? tr('pairing.connecting') : tr('pairing.devConnect')} disabled={busy || pasted.trim().length === 0} onPress={() => doConnect(pasted)} />
        </View>
      ) : null}
    </>,
    setup ? <PillButton label={tr('pairing.switchAccount')} onPress={signOut} /> : undefined,
  );
}

/**
 * Onboarding when no computer is connected, the same block on Home, the Tasks page and the "Connect your computer" page:
 * big text "Connect your computer", one line "Let Claude Code on your computer work from your phone.", "Scan",
 * a line below "Not installed on your computer yet? Email me the download link", which on tap immediately says "Sent to ..." (happy submit) and only changes its tune if it really failed to send.
 * head: when the page already has this title itself, do not write it again.
 */
export function ConnectGuide({ onScan, head = true }: { onScan: () => void; head?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { account } = useSession();
  // When the email cannot be sent or the account has no stored email, show the web address: from the server config, or the website download page if not configured
  const [macUrl, setMacUrl] = useState(DOWNLOAD_PAGE);
  useEffect(() => {
    let live = true;
    getServerConfig()
      .then((c) => live && c.downloads?.mac && setMacUrl(c.downloads.mac))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [mail, setMail] = useState<null | 'sending' | 'sent' | 'no_email' | 'limited' | 'failed'>(null);
  const sendMail = () => {
    setMail('sent');
    void sendDownloadLink().then((r) => setMail(r));
  };
  const idle = mail === null || mail === 'failed';
  return (
    <View style={styles.guide}>
      {head ? <Text accessibilityRole="header" style={[styles.h, { color: t.text }]}>{tr('pairing.connectTitle')}</Text> : null}
      <Muted>{tr('pairing.connectLine')}</Muted>
      <Button label={tr('pairing.scan')} onPress={onScan} />
      <View>
      {idle ? (
        <Pressable accessibilityRole="button" onPress={sendMail} hitSlop={{ top: 8, bottom: 8 }} style={({ pressed }) => [styles.mail, pressed ? { opacity: 0.55 } : null]}>
          <Text style={[styles.mailText, { color: t.accentText }]}>{tr(mail === 'failed' ? 'pairing.mailFailed' : 'pairing.mailIfNot')}</Text>
        </Pressable>
      ) : (
        <View style={styles.mail} accessibilityLiveRegion="polite">
          <Text selectable style={[styles.mailText, { color: t.textSub }]}>{tr(`pairing.mail_${mail}`, { email: account?.email ?? '', url: macUrl.replace(/^https?:\/\//, '') })}</Text>
        </View>
      )}
      {/* The website address: two lines, larger text - "Download from the official website", and the next line "www.OpenPeas.com"; tapping opens the website on the phone */}
      <Pressable accessibilityRole="link" accessibilityLabel={`${tr('pairing.site')} ${SITE_TEXT}`} onPress={() => Linking.openURL(OFFICIAL_SITE).catch(() => {})} hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => [styles.site, pressed ? { opacity: 0.55 } : null]}>
        <Text style={[styles.siteLabel, { color: t.textSub }]}>{tr('pairing.site')}</Text>
        <Text style={[styles.siteUrl, { color: t.accentText }]}>{SITE_TEXT}</Text>
      </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, gap: 12, paddingBottom: 24, flexGrow: 1 },
  guide: { gap: 12 },
  mail: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18 },
  mailText: { fontSize: 15, lineHeight: 20, textAlign: 'center' },
  site: { alignItems: 'center', gap: 2, paddingHorizontal: 18, paddingTop: 14 },
  siteLabel: { fontSize: 17, lineHeight: 22, textAlign: 'center' },
  siteUrl: { fontSize: 22, lineHeight: 28, fontWeight: '600', textAlign: 'center' },
  h: { fontSize: 26, lineHeight: 33, fontWeight: '700', paddingHorizontal: 18, marginBottom: 2 },
  footer: { paddingHorizontal: 16, paddingTop: 10, gap: 10 },
  input: { minHeight: 64, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 10, fontSize: 14 },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pcRow: { minHeight: 56, paddingVertical: 14, paddingHorizontal: 18, justifyContent: 'center' },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
});

const STATE_KEY: Record<AccessRow['state'], string> = {
  active: 'access.usable',
  waiting: 'access.waitAt',
  waiting_pc_online: 'access.waitingOnline',
  denied: 'access.denied',
  mismatch: 'access.mismatch',
};

/**
 * The explanation and check number in a row of a computer waiting for allow: when the number is out it shows "Check the number: the computer shows the same 6 digits" and the 6 digits;
 * when not yet out it says "Checking the number with {computer name}..."; on a check error it says "The check went wrong this time..."; ones that do not check (pc_join etc.) only have the explanation.
 * The drawer that opens when tapping a computer waiting for allow in "Me > Devices" also uses it.
 */
export function WaitingCheck({ row: r }: { row: AccessRow }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <>
      <Text style={{ color: t.textBody, fontSize: 16, lineHeight: 23, marginTop: 10 }}>{tr('access.body')}</Text>
      {r.code ? (
        <>
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, marginTop: 14, marginBottom: 8 }}>{tr('access.codeHint')}</Text>
          <CodeBox code={r.code} />
        </>
      ) : r.check ? (
        <Text style={{ color: r.check === 'failed' ? t.redText : t.textSub, fontSize: 15, lineHeight: 20, marginTop: 12 }}>{tr(r.check === 'failed' ? 'access.checkFailed' : 'access.checking', { name: r.label })}</Text>
      ) : null}
    </>
  );
}

/**
 * Allow at your computer and not allowed: the title is "Allow at your computer" for both; one row per computer, the second row says how it is now, with colored text (usable green, waiting for allow orange,
 * usable once online grey, not allowed red), no dots; the waiting row holds the explanation, "Check the number: the computer shows the same 6 digits" and the 6 digits (they appear after the three check steps finish,
 * and before that it says "Checking the number with {computer name}..."); under a not-allowed row a small line says how to allow again.
 * When there are usable computers "Use the usable ones first" enters Pane; when none are usable, stay on this page. Requests have no time limit. "Switch account" at the bottom.
 */
function AccessView({ rows }: { rows: AccessRow[] }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const color = (st: AccessRow['state']) => (st === 'active' ? t.greenText : st === 'waiting' ? t.accentText : st === 'denied' || st === 'mismatch' ? t.redText : t.textSub);
  return (
    <Group>
      {rows.map((r, i) => (
        <View key={r.pcId}>
          <View style={styles.pcRow}>
            <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{r.label}</Text>
            <Text style={{ color: color(r.state), fontSize: 15, lineHeight: 20, marginTop: 2 }}>{tr(STATE_KEY[r.state], { name: r.label })}</Text>
            {r.state === 'waiting' ? <WaitingCheck row={r} /> : null}
            {r.state === 'denied' ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, marginTop: 6 }}>{tr('access.deniedHint')}</Text> : null}
          </View>
          {i < rows.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
        </View>
      ))}
    </Group>
  );
}

/** The account already has 5 phones: on the new phone pick one to remove (using the sign-in session), and after removing it registers again automatically. "Don't add" = sign out. */
function LimitView({ phones }: { phones: LimitPhone[] }) {
  const { t: tr } = useTranslation();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const now = Date.now();
  const list = limitPhones(phones);
  return (
    <>
      <Muted>{err ? tr('computers.needNet') : tr('limit.body')}</Muted>
      <Group>
        {list.map((p, i) => (
          <Row
            key={p.id}
            title={p.label}
            subtitle={p.last_seen_at ? tr('computers.seen', { when: agoText(p.last_seen_at, now, tr) }) : tr('computers.never')}
            value={tr('limit.remove')}
            valueDanger
            chevron={false}
            onPress={
              busy
                ? undefined
                : async () => {
                    setBusy(p.id);
                    setErr(false);
                    try {
                      await removeForLimit(p.id);
                    } catch {
                      setErr(true);
                    } finally {
                      setBusy(null);
                    }
                  }
            }
            last={i === list.length - 1}
          />
        ))}
      </Group>
    </>
  );
}
