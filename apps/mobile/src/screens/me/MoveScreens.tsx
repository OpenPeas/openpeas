// Move (mockups id-v1/13-15). Logic is in people/moveFlow.ts.
// Screen 1 MoveWhy: shown when your own server has been unreachable for 24 hours, on opening the app (full page in RootNavigator); "See how to move" goes to screen 2, "Wait a bit" enters the app as usual.
// Screen 2 MoveWhat: what stays the same and what to know; "Start moving" goes to MoveEmail. Also reachable directly from "Me > Account > Change server".
// MoveEmail: looks like the login screen: enter email and get a code, then enter the 6-digit code and the password on the official server; "Start moving" needs Face ID once.
// Moving, paused, and done (screen 3) is MoveProgress, a full page in RootNavigator (staying on it even if the app is closed and reopened).
// No system dialogs on screen; errors are shown in red text above the button.
import React, { useEffect, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { Page, FullNote } from '../../ui/page';
import { Group, GroupHead, Row } from '../../ui/primitives';
import { Icon, PillButton, Spinner } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { useSession } from '../../services/session';
import { idLink } from '../../people/ids.ts';
import { usePeople } from '../../people/store.ts';
import { listed } from '../../people/clone.ts';
import { finishMove, FOLLOW_WAIT_MS, followedPcs, hostOf, moveTarget, runNow, sendCode, snoozeOffer, useMove, verifyAndMove, type VerifyResult } from '../../people/moveFlow.ts';
import { API_BASE } from '../../services/api';
import { CodeBoxes, EmailRow, FieldCard, PasswordRow, UnderCard } from '../pairing/AuthUI';

const appIcon = require('../../assets/app-icon.png');

/** Screen 1: your server is unreachable */
export function MoveWhyScreen({ onGo }: { onGo: () => void }) {
  const { t: tr, i18n } = useTranslation();
  const { offer } = useMove();
  const since = offer ? new Date(offer.since).toLocaleString(i18n.language, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  return (
    <FullNote
      image={<Image source={appIcon} style={{ width: 72, height: 72, borderRadius: 16, marginBottom: 8 }} accessibilityIgnoresInvertColors accessible={false} />}
      title={tr('move.whyTitle')}
      body={`${tr('move.whySub', { server: offer?.server ?? hostOf(API_BASE), since })}\n${tr('move.whySub2')}`}>
      <PillButton kind="primary" label={tr('move.whyGo')} onPress={onGo} />
      <PillButton label={tr('move.whyWait')} onPress={() => void snoozeOffer()} />
    </FullNote>
  );
}

/** Screen 2: move to the official server (what stays the same, what to know) */
export function MoveWhatScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const nav = useNavigation<any>();
  const s = usePeople();
  const count = listed(s.data.contacts).filter((c) => !c.web).length;
  // The short ID claimed at the official registry moves along; a name made on a self-hosted server (directory is false) only exists on that server, so a new one is needed after moving
  const named = s.myId?.directory ? s.myId.name : null;
  // Only if the clone was ever woken up is there the "things you chatted about with your clone on the web" row
  const hasClone = !!s.data.clone?.awake || s.data.contacts.some((c) => c.web);
  return (
    <Page
      title={tr('move.whatTitle')}
      footer={
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 15, lineHeight: 20, textAlign: 'center', color: t.textSub }}>{tr('move.emailNote')}</Text>
          <PillButton kind="primary" label={tr('move.start')} onPress={() => nav.navigate('MoveEmail')} />
        </View>
      }>
      <GroupHead>{tr('move.keep')}</GroupHead>
      <Group>
        {named ? <Row title={tr('move.rowId')} subtitle={idLink(named).replace(/^https:\/\//, '')} chevron={false} /> : <Row title={tr('move.rowIdChange')} subtitle={tr('move.rowIdChangeSub', { server: hostOf(API_BASE) })} chevron={false} />}
        <Row title={tr('move.rowContacts')} subtitle={tr('move.rowContactsSub', { count })} chevron={false} />
        <Row title={tr('move.rowChats')} subtitle={tr('move.rowChatsSub')} chevron={false} last />
      </Group>
      <GroupHead>{tr('move.know')}</GroupHead>
      <Group>
        <Row title={tr('move.rowStay')} subtitle={tr('move.rowStaySub')} chevron={false} />
        <Row title={tr('move.rowFiles')} subtitle={tr('move.rowLeft')} chevron={false} last={!hasClone} />
        {hasClone ? <Row title={tr('move.rowClone')} subtitle={tr('move.rowLeft')} chevron={false} last /> : null}
      </Group>
    </Page>
  );
}

const errKey: Record<Exclude<VerifyResult, 'started'>, string> = {
  bad_code: 'move.errBadCode',
  expired: 'move.errExpired',
  weak: 'move.errWeak',
  taken: 'move.errTaken',
  auth: 'move.errAuth',
  net: 'move.errNet',
  no_identity: 'move.errPhone',
  other: 'move.errOther',
};

/** Get the code by email -> enter code and password -> start moving */
export function MoveEmailScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { account, adoptMoved } = useSession();
  const [email, setEmail] = useState(account?.email ?? '');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [field, setField] = useState<'code' | 'password' | 'email' | null>(null);

  const send = async () => {
    if (busy || !email.trim()) return;
    setBusy(true);
    setErr(null);
    const r = await sendCode(email);
    setBusy(false);
    if (r.ok) {
      setChallenge(r.challengeId);
      setCode('');
      return;
    }
    setField('email');
    setErr(tr(r.code === 'net' ? 'move.errNet' : r.code === 'bad_email' ? 'move.errBadEmail' : r.code === 'rate' ? 'move.errRate' : 'move.errOther'));
  };
  const go = async () => {
    if (busy || !challenge || code.length !== 6 || !password) return;
    setBusy(true);
    setErr(null);
    const r = await verifyAndMove({ challengeId: challenge, code, password, email }, adoptMoved);
    if (r === 'started') return haptic('done');
    setBusy(false);
    setField(r === 'bad_code' || r === 'expired' ? 'code' : r === 'weak' ? 'password' : r === 'taken' ? 'email' : null);
    if (r === 'taken') setChallenge(null);
    if (r === 'expired') setCode('');
    setErr(tr(errKey[r]));
  };

  if (!challenge)
    return (
      <Page title={tr('move.emailTitle')} typing>
        <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22, paddingHorizontal: 18 }}>{tr('move.emailSub')}</Text>
        <FieldCard>
          <EmailRow value={email} onChange={(v) => (setEmail(v), setErr(null))} onSubmit={send} />
        </FieldCard>
        {err ? <UnderCard text={err} error /> : null}
        <PillButton kind="primary" label={tr('move.send')} status={busy ? 'busy' : undefined} disabled={!email.trim()} onPress={send} />
      </Page>
    );

  return (
    <Page title={tr('move.codeTitle')} typing onBack={() => (setChallenge(null), setErr(null))}>
      <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22, paddingHorizontal: 18 }}>{tr('move.codeSub', { email: email.trim().toLowerCase() })}</Text>
      <CodeBoxes value={code} onChange={(v) => (setCode(v), setErr(null))} error={field === 'code' && !!err} autoFocus />
      <FieldCard>
        <PasswordRow label={tr('move.passwordLabel')} placeholder={tr('move.passwordHint')} value={password} onChange={(v) => (setPassword(v), setErr(null))} kind="new" onSubmit={go} error={field === 'password' && !!err} />
      </FieldCard>
      <UnderCard text={err ?? tr('move.faceNote')} error={!!err} />
      <PillButton kind="primary" label={tr('move.start')} status={busy ? 'busy' : undefined} disabled={code.length !== 6 || !password} onPress={go} />
      <PillButton label={tr('move.resend')} disabled={busy} onPress={send} />
    </Page>
  );
}

/** Moving, paused, done */
export function MoveProgressScreen({ onScan }: { onScan: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { phase } = useMove();
  const named = usePeople((s) => s.myId?.name);
  const follow = phase.kind === 'done' ? phase.follow ?? [] : [];
  const waitIds = follow.filter((x): x is string => !!x);
  const [here, setHere] = useState<Set<string>>(new Set());
  const [gaveUp, setGaveUp] = useState(false);
  // For computers that submitted a follow credential: check every 5 seconds whether they followed, wait at most FOLLOW_WAIT_MS; ones that haven't come by then change to "Scan again"
  useEffect(() => {
    if (waitIds.length === 0) return;
    let live = true;
    const started = Date.now();
    const tick = async () => {
      const got = await followedPcs(waitIds);
      if (!live) return;
      setHere(got);
      if (got.size < waitIds.length && Date.now() - started < FOLLOW_WAIT_MS) setTimeout(() => void tick(), 5000);
      else if (got.size < waitIds.length) setGaveUp(true);
    };
    void tick();
    return () => {
      live = false;
    };
  }, [waitIds.join(',')]);
  if (phase.kind === 'done')
    return (
      <FullNote image={<Icon name="checkDone" size={64} color={t.green} />} title={tr('move.doneTitle')} body={tr(named ? 'move.doneSub' : 'move.doneSubNoId')}>
        <Group>
          <Row title={tr('move.doneContacts')} subtitle={tr('move.doneContactsSub')} chevron={false} last={phase.pcs.length === 0} />
          {phase.pcs.map((pc, i) => {
            const id = follow[i];
            const last = i === phase.pcs.length - 1;
            if (id && here.has(id)) return <Row key={`${pc}-${i}`} title={pc} subtitle={tr('move.donePcHere')} chevron={false} last={last} />;
            if (id && !gaveUp) return <Row key={`${pc}-${i}`} title={pc} subtitle={tr('move.donePcFollow')} chevron={false} last={last} />;
            return <Row key={`${pc}-${i}`} title={pc} subtitle={tr('move.donePcSub')} value={tr('move.donePcGo')} onPress={() => (finishMove(), onScan())} last={last} />;
          })}
        </Group>
        <PillButton kind="primary" label={tr('move.ok')} onPress={() => (haptic('done'), finishMove())} />
      </FullNote>
    );
  if (phase.kind === 'stopped')
    return (
      <FullNote title={tr('move.runningTitle')} body={tr(phase.code === 'net' ? 'move.stoppedNet' : phase.code === 'auth' ? 'move.stoppedAuth' : 'move.stoppedOther')}>
        <PillButton kind="primary" label={tr('move.resume')} onPress={() => void runNow()} />
      </FullNote>
    );
  return (
    <FullNote image={<Spinner />} title={tr('move.runningTitle')} body={tr('move.runningSub')}>
      <View accessibilityLiveRegion="polite" />
    </FullNote>
  );
}

/** Whether to show that row in "Me > Account": only when not on the official server (someone on the official server moving to their own needs to scan that server's code, not drawn) */
export const moveRowVisible = () => API_BASE !== moveTarget();
