// A person's profile: big avatar on top, name (with the real name on a line below if a nickname is set), email (tap to copy),
// 'Send message' and 'Hand off a thing'; nickname, finished things, ignored things (not shown if none); (only if the clone is on) 'Your clone'; mute notifications; (only if they have a clone) make their clone forget me; report, block, delete.
import React, { useState } from 'react';
import { StyleSheet, Switch, Text, TextInput, View, Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { useToast } from '../../voice/ui';
import { radius } from '../../theme/tokens';
import { Page } from '../../ui/page';
import { Group, Row } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { PillButton, useConfirm } from '../../ui/kit';
import { copyText, haptic, Sym } from '../../ui/native';
import { Avatar } from '../../ui/Avatar';
import { deleteSheet, goneLine, mutedFromNotify, nameOf, notifyFromMuted, type OpenAsk } from '../../people/model.ts';
import type { ReportReason } from '../../people/api.ts';
import { REPORT_ATTACH_MAX } from '../../people/api.ts';
import { reportBody } from '../../people/report.ts';
import { acceptKeyChange, people, peopleSnapshot, usePeople } from '../../people/store.ts';
import { useCloneLook } from '../../people/cloneApp.ts';
import { TIER_KEY, tierLine } from '../../people/clone.ts';
import { canEntrust, entrust } from '../../people/askBox.ts';
import { TierSheet } from './cloneParts';
import { ForgetMe } from './ForgetMe';
import { ProfileAskRows, useAskCounts } from '../ask/ignoredScreen';
import { TAKE_MODES, type TakeMode } from '../../people/contactMeta.ts';

/** Unfinished things between me and this person (read from the local store once hand-off is connected; none before) */
export let openAsksWith: (accountId: string) => OpenAsk[] = () => [];
export function setOpenAsksSource(f: (accountId: string) => OpenAsk[]) {
  openAsksWith = f;
}
/** 'Cancel the thing first, then delete': cancels the unfinished things with this person (ones I handed off) or declines them (ones they handed off); returns true on success */
export let settleAsksWith: (accountId: string) => Promise<boolean> = async () => false;
export function setSettleAsks(f: typeof settleAsksWith) {
  settleAsksWith = f;
}
/** The latest few messages attached to a report (read from the local store once the chat is connected, at most 10; none before). The local store is async, so it may return a Promise */
type Attached = { msg_id: string; text: string; sent_at: string }[];
/** When reporting one message and ticking 'send the latest few too': what both sides said */
export let recentTalkWith: (accountId: string) => Attached | Promise<Attached> = () => [];
export function setRecentTalkSource(f: typeof recentTalkWith) {
  recentTalkWith = f;
}
export let recentMessagesWith: (accountId: string) => Attached | Promise<Attached> = () => [];
/** Before the chat is connected there are no messages to attach: the 'Attach the last 10 messages' box is not shown yet */
let canAttach = false;
export function setRecentMessagesSource(f: typeof recentMessagesWith) {
  recentMessagesWith = f;
  canAttach = true;
}

/**
 * One grey line '{name} changed device or reset their account...', with 'Got it' on the right (the same line appears in the chat and on the profile page).
 * Tapping that line closes it at once, and in the background the new list is accepted and held-back messages are brought in (store.acceptKeyChange); if not accepted it appears again.
 */
/**
 * For a person added by scanning, the key received does not match the one in the code: one line of text, no button (scan again in person; once it matches, the line goes away by itself).
 * Meanwhile nothing is sent or received: mine wait in line, theirs are held back (people/core.ts checkScanned).
 */
export function CodeWrongLine({ name }: { name: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={styles.keyLine}>
      <Text style={{ flex: 1, color: t.accentText, fontSize: 13, lineHeight: 18 }}>{tr('contactChat.codeWrong', { name })}</Text>
    </View>
  );
}
export function KeyChangedLine({ id, name }: { id: string; name: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={styles.keyLine}>
      <Text style={{ flex: 1, color: t.textSub, fontSize: 13, lineHeight: 18 }}>{tr('contactChat.keyChanged', { name })}</Text>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={() => (haptic('pick'), void acceptKeyChange(id))} style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}>
        <Text style={{ color: t.accentText, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{tr('contactChat.keyChangedOk')}</Text>
      </Pressable>
    </View>
  );
}

export function ContactProfileScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const id: string = route.params?.id;
  const c = usePeople((s) => s.data.contacts.find((x) => x.account_id === id));
  const look = useCloneLook();
  const [tierOpen, setTierOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  const counts = useAskCounts(id);
  const confirm = useConfirm();
  const [remarkOpen, setRemarkOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [toast, say] = useToast();
  const [delOpen, setDelOpen] = useState<null | { title: string; body: string; first?: string }>(null);

  if (!c) {
    // after delete or block this page is still in the stack: show nothing and go back at once
    return <Page title="">{null}</Page>;
  }
  const name = nameOf(c);
  const muted = mutedFromNotify(c.notify);
  const gone = c.reach === 'unreachable' || !!c.web?.gone;
  // when they cannot receive my messages, clone, reminders and sending messages are useless: not shown
  const tier = gone ? null : tierLine(c, look);
  const real = c.remark ? c.name || c.publicName : null;

  const block = async () => {
    const ok = await confirm({ title: tr('contactProfile.blockTitle', { name }), body: tr('contactProfile.blockBody', { name }), confirm: tr('contactProfile.blockConfirm'), cancel: tr('contactProfile.think'), feel: 'done' });
    if (!ok) return;
    people.block(c.account_id);
    navigation.popToTop();
  };

  const remove = async () => {
    const open = openAsksWith(c.account_id);
    // a person from the web: the chat is kept on the server, deleting removes it on both sides, so say so clearly first
    const s = c.web ? { title: tr('contactProfile.deleteTitle', { name }), body: c.web.gone ? tr('clone.goneDelete') : tr('clone.webDeleteBody', { name }) } : deleteSheet(name, open, tr);
    if (!open.length || c.web) {
      const ok = await confirm({ title: s.title, body: s.body, confirm: tr('contactProfile.deleteConfirm'), cancel: tr('contactProfile.keep'), feel: 'done' });
      if (!ok) return;
      people.remove(c.account_id);
      return navigation.popToTop();
    }
    // with unfinished things: three buttons (cancel then delete / delete directly / do not delete). Before hand-off was connected, open was always empty
    setDelOpen(s);
  };

  return (
    <View style={{ flex: 1 }}>
      <Page title="" toast={toast}>
        <View style={styles.top}>
          <Avatar name={c.name || c.publicName} email={c.email} photo={c.avatar} uri={c.publicAvatarUrl} size={96} dim={gone} />
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 24, lineHeight: 30, fontWeight: '700', textAlign: 'center' }}>{name}</Text>
          {real && real !== name ? <Text style={{ color: t.textBody, fontSize: 16, lineHeight: 21, textAlign: 'center' }}>{real}</Text> : null}
          {c.email ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`${c.email}，${tr('common.copy')}`} hitSlop={{ top: 6, bottom: 10, left: 16, right: 16 }} onPress={() => copyText(c.email!) && (haptic('done'), say(tr('myCode.copied')))} style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}>
              <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 21, textAlign: 'center' }}>{c.email}</Text>
            </Pressable>
          ) : null}
          {c.web?.gone ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{goneLine(c.web.gone, tr)}</Text> : c.webOnly ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('contactProfile.webOnly')}</Text> : null}
          {gone && !c.web?.gone ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('contactProfile.cantReach')}</Text> : null}
          {c.codeWrong ? <CodeWrongLine name={name} /> : c.keyChanged ? <KeyChangedLine id={c.account_id} name={name} /> : null}
        </View>

        {gone ? null : (
          <View style={styles.acts}>
            {/* coming from the chat just goes back to that chat, no extra layer */}
            <PillButton tight kind="primary" label={tr('contactProfile.talk')} onPress={() => navigation.navigate('ContactChat', { id: c.account_id }, { pop: true })} style={{ flex: 1 }} />
            {/* a person from the web cannot take hand-offs */}
            {c.web || c.webOnly || !canEntrust() ? null : <PillButton tight label={tr('contactChat.entrust')} onPress={() => entrust(navigation, c.account_id)} style={{ flex: 1 }} />}
          </View>
        )}

        <Group>
          <Row title={tr('contactProfile.remark')} value={c.remark || tr('contactProfile.none')} onPress={() => setRemarkOpen(true)} last={!counts.done && !counts.ignored} />
          {/* finished things, ignored things (screens/ask/ignoredScreen.tsx): the row is not shown if there is nothing */}
          <ProfileAskRows peer={c.account_id} navigation={navigation} />
        </Group>

        {tier ? (
          // which tier the clone uses with them: opening it is the same block as the pill under the name on the chat page, same colour; no row when the clone is not on
          <Group>
            <Row title={tr('contactChat.yourClone')} value={tr(tier.key)} valueColor={!tier.off && tier.key !== TIER_KEY.me ? t.greenText : undefined} onPress={() => setTierOpen(true)} last />
          </Group>
        ) : null}

        {/* how work they send is let through: chosen on the first acceptance, can be changed here; 'not chosen yet' if never chosen */}
        {c.web || c.webOnly || gone ? null : (
          <View style={{ gap: 6 }}>
            <Group>
              <Row title={tr('contactProfile.takeMode')} value={c.takeMode ? tr(`ask.in.takeMode.${c.takeMode}`) : tr('contactProfile.takeModeNone')} onPress={() => setModeOpen(true)} last />
            </Group>
            <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, paddingHorizontal: 18 }}>{tr('contactProfile.takeModeNote', { name })}</Text>
          </View>
        )}

        {c.web || gone ? null : <View style={{ gap: 6 }}>
          <Group>
            <View style={styles.switchRow}>
              <Text style={{ flex: 1, color: t.text, fontSize: 17, lineHeight: 22 }}>{tr('contactProfile.mute')}</Text>
              <Switch value={muted} onValueChange={(v) => (haptic('pick'), people.setNotify(c.account_id, notifyFromMuted(v)))} accessibilityLabel={tr('contactProfile.mute')} />
            </View>
          </Group>
          <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, paddingHorizontal: 18 }}>{tr('contactProfile.muteNote', { name })}</Text>
        </View>}

        <ForgetMe peer={c.account_id} name={name} />

        <Group>
          <Row title={tr('contactProfile.report')} onPress={() => setReportOpen(true)} chevron={false} />
          <Row title={tr('contactProfile.block')} danger onPress={block} chevron={false} />
          <Row title={tr('contactProfile.delete')} danger onPress={remove} chevron={false} last />
        </Group>
      </Page>

      <Sheet visible={!!delOpen} onDismiss={() => setDelOpen(null)} title={delOpen?.title} body={delOpen?.body}>
        <View style={{ gap: 10 }}>
          {delOpen?.first ? (
            <PillButton kind="primary" feel="done" label={delOpen.first} onPress={async () => {
              setDelOpen(null);
              if (await settleAsksWith(c.account_id)) {
                people.remove(c.account_id);
                navigation.popToTop();
              }
            }} />
          ) : null}
          <PillButton danger kind="secondary" feel="done" label={tr('contactProfile.deleteAnyway')} onPress={() => (setDelOpen(null), people.remove(c.account_id), navigation.popToTop())} />
          <PillButton label={tr('contactProfile.keep')} onPress={() => setDelOpen(null)} />
        </View>
      </Sheet>
      <TierSheet c={c} visible={tierOpen} onDismiss={() => setTierOpen(false)} />
      <TakeModeSheet visible={modeOpen} name={name} mode={c.takeMode} onPick={(m) => (haptic('pick'), void people.setTakeMode(c.account_id, m), setModeOpen(false))} onDismiss={() => setModeOpen(false)} />
      <RemarkSheet visible={remarkOpen} placeholder={c.name || c.publicName || c.email || ''} value={c.remark ?? ''} onDone={(v) => (people.setRemark(c.account_id, v), setRemarkOpen(false))} onDismiss={() => setRemarkOpen(false)} />
      <ReportSheet
        visible={reportOpen}
        name={name}
        accountId={c.account_id}
        onDismiss={() => setReportOpen(false)}
        onSent={(alsoBlock) => {
          setReportOpen(false);
          if (alsoBlock) {
            people.block(c.account_id);
            return navigation.popToTop();
          }
          say(tr('contactProfile.reportSent'));
        }}
      />
    </View>
  );
}

/** Nickname (section 3): one box (the placeholder is their name), 'Only you can see this.', a solid orange 'Done'; clearing it and tapping again means no nickname */
function RemarkSheet({ visible, value, placeholder, onDone, onDismiss }: { visible: boolean; value: string; placeholder: string; onDone: (v: string) => void; onDismiss: () => void }) {
  const t = useRaised(); // sheet background: in dark mode a white card, the input is one step lighter than the sheet, otherwise the edge is invisible
  const { t: tr } = useTranslation();
  const [v, setV] = useState(value);
  React.useEffect(() => {
    if (visible) setV(value);
  }, [visible, value]);
  return (
    <Sheet visible={visible} onDismiss={onDismiss} title={tr('contactProfile.remark')}>
      <View style={{ gap: 10 }}>
        <TextInput value={v} onChangeText={setV} autoFocus placeholder={placeholder} placeholderTextColor={t.textFaint} accessibilityLabel={tr('contactProfile.remark')} returnKeyType="done" onSubmitEditing={() => onDone(v)} style={[styles.input, { backgroundColor: t.card, color: t.text }]} clearButtonMode="while-editing" />
        <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 8 }}>{tr('contactProfile.remarkNote')}</Text>
        <PillButton kind="primary" feel="done" label={tr('contactProfile.ok')} onPress={() => onDone(v)} />
      </View>
    </Sheet>
  );
}

export const REASONS: [ReportReason, string][] = [
  ['harassment', 'contactProfile.reasonHarassment'],
  ['scam', 'contactProfile.reasonScam'],
  ['impersonation', 'contactProfile.reasonImpersonation'],
  ['inappropriate', 'contactProfile.reasonExplicit'],
  ['other', 'contactProfile.reasonOther'],
];

/** Report (section 6): five single-choice reasons (the last one shows a text box), attach the latest 10 messages (not ticked by default), block at the same time (not ticked by default); a reason must be chosen before 'Report' can be tapped */
/** How work they send is let through: pick one of three, tapping switches on the spot */
function TakeModeSheet({ visible, name, mode, onPick, onDismiss }: { visible: boolean; name: string; mode?: TakeMode; onPick: (m: TakeMode) => void; onDismiss: () => void }) {
  const { t: tr } = useTranslation();
  return (
    <Sheet visible={visible} onDismiss={onDismiss} title={tr('contactProfile.takeModeTitle', { name })} body={tr('contactProfile.takeModeBody', { name })}>
      <Group>
        {TAKE_MODES.map((m, i) => (
          <Row key={m} title={m === 'auto' ? tr('ask.in.takeMode.autoPick') : tr(`ask.in.takeMode.${m}`)} subtitle={tr(`ask.in.takeMode.${m}Sub`)} onPress={() => onPick(m)} chevron={false} last={i === TAKE_MODES.length - 1} leading={<Radio on={(mode ?? null) === m} />} />
        ))}
      </Group>
    </Sheet>
  );
}

function ReportSheet({ visible, name, accountId, onDismiss, onSent }: { visible: boolean; name: string; /** Which conversation (for a web user it is web:..., replaced by their account when written into a report) */ accountId: string; onDismiss: () => void; onSent: (alsoBlock: boolean) => void }) {
  const t = useRaised(); // sheet background: in dark mode a white card, the input is one step lighter than the sheet, otherwise the edge is invisible
  const { t: tr } = useTranslation();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [attach, setAttach] = useState(false);
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  React.useEffect(() => {
    if (!visible) {
      setReason(null);
      setNote('');
      setAttach(false);
      setAlsoBlock(false);
      setErr(null);
    }
  }, [visible]);
  const ready = !!reason && (reason !== 'other' || !!note.trim()) && !busy;
  const send = async () => {
    if (!reason) return;
    setBusy(true);
    setErr(null);
    const msgs = attach ? (await Promise.resolve(recentMessagesWith(accountId)).catch(() => [] as Attached)).slice(-REPORT_ATTACH_MAX) : undefined;
    const r = await people.report(reportBody(accountId, peopleSnapshot().data.contacts.find((x) => x.account_id === accountId), { reason, note, attach: msgs }));
    setBusy(false);
    if (r === 'ok') return onSent(alsoBlock);
    setErr(tr(r === 'net' ? 'profileSetup.net' : 'profileSetup.other'));
  };
  return (
    <Sheet visible={visible} onDismiss={onDismiss} title={tr('contactProfile.reportTitle', { name })} body={tr('contactProfile.reportBody', { name })}>
      <View style={{ gap: 12 }}>
        <Group>
          {REASONS.map(([k, key], i) => (
            <Row key={k} title={tr(key)} onPress={() => (haptic('pick'), setReason(k))} chevron={false} last={i === REASONS.length - 1} leading={<Radio on={reason === k} />} />
          ))}
        </Group>
        {reason === 'other' ? <TextInput value={note} onChangeText={setNote} multiline autoFocus accessibilityLabel={tr('contactProfile.reasonOther')} style={[styles.input, styles.note, { backgroundColor: t.card, color: t.text }]} /> : null}
        {canAttach ? <Check on={attach} onPress={() => setAttach(!attach)} label={tr('contactProfile.attach')} note={tr('contactProfile.attachNote')} /> : null}
        <Check on={alsoBlock} onPress={() => setAlsoBlock(!alsoBlock)} label={tr('contactProfile.alsoBlock', { name })} />
        {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{err}</Text> : null}
        <PillButton kind="primary" feel="done" label={tr('contactProfile.reportSend')} disabled={!ready} status={busy ? 'busy' : undefined} onPress={send} />
      </View>
    </Sheet>
  );
}

export function Radio({ on }: { on: boolean }) {
  const t = useTheme();
  return (
    <View accessibilityRole="radio" accessibilityState={{ checked: on }} style={[styles.radio, { borderColor: on ? t.primary : t.textFaint }]}>
      {on ? <View style={[styles.radioDot, { backgroundColor: t.primary }]} /> : null}
    </View>
  );
}

export function Check({ on, onPress, label, note }: { on: boolean; onPress: () => void; label: string; note?: string }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={label} onPress={() => (haptic('pick'), onPress())} style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 8 }} hitSlop={6}>
      <View style={[styles.box, on ? { backgroundColor: t.primary, borderColor: t.primary } : { borderColor: t.textFaint }]}>{on ? <Sym name="checkmark" else="checkTiny" size={13} color={t.primaryText} weight="bold" /> : null}</View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: t.text, fontSize: 16, lineHeight: 22 }}>{label}</Text>
        {note ? <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19 }}>{note}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: 'center', gap: 6, paddingVertical: 8 },
  acts: { flexDirection: 'row', gap: 10, marginBottom: 6 },
  keyLine: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 6, paddingBottom: 6 },
  switchRow: { minHeight: 52, paddingVertical: 10, paddingLeft: 18, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 10 },
  input: { minHeight: 52, borderRadius: radius.group, borderCurve: 'continuous', paddingHorizontal: 16, fontSize: 17 },
  note: { minHeight: 88, paddingTop: 12, paddingBottom: 12, textAlignVertical: 'top' },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 12, height: 12, borderRadius: 6 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 0 },
});
