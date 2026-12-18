// Sub pages of Me: action log, auto-decide, settings.
// The action log and auto-decide log go by what the computer recorded (the computer is the ledger); on open, ask every connected computer.
// Look like similar pages: one row per group, expand for the full text, confirmations use the system confirm dialog.
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { Group, GroupHead, Muted, RecordRow, Row } from '../../ui/primitives';
import { Icon, MONO, Spinner, useConfirm } from '../../ui/kit';
import { Page } from '../../ui/page';
import { Drop } from '../../ui/gel';
import { byDay, flat } from '../../ui/fmt.ts';
import { useLook, useTheme } from '../../theme/ThemeProvider';
import { setLook } from '../../theme/appearance';
import { LOOKS, type Look } from '../../theme/scheme.ts';
import { sync, syncSnapshot, useAuto, useDailyHabits, useOpLog, useSendStatus, useSyncPick } from '../../sync/store.ts';
import { usePairing } from '../../pairing/store.ts';
import { hhmm } from '../pane/model.ts';
import { logLine } from './logText.ts';
import { peerOfWho } from '../../people/clone.ts';
import { usePeople } from '../../people/store.ts';
import { openContact } from '../contacts/nav';
import { devPrefs, voicePrefs, type DevPrefs as DevPrefsT } from '../../voice/prefs';
import { notificationStatus, openNotificationSettings } from '../../push/push.ts';
import type { NotifStatus } from '../../push/logic.ts';
import { LANGS, LANG_NAMES, langChoice, onLangChoice, setLangChoice, systemLang, type LangChoice } from '../../i18n/choice';
import { adminTurnedOffPlain, liveActivityEnabled, liveActivityPlain, liveActivitySupport, onLiveActivityPrefs, setLiveActivityEnabled, setLiveActivityPlain } from '../../liveactivity/liveActivity.ts';

/** Whether system notifications are on: re-checked when entering this page and on returning to foreground (changing it in system settings updates immediately on return) */
function useNotifStatus(): NotifStatus | null {
  const [st, setSt] = useState<NotifStatus | null>(null);
  const check = useCallback(() => {
    notificationStatus().then(setSt).catch(() => setSt('unsupported'));
  }, []);
  useFocusEffect(check);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (a) => a === 'active' && check());
    return () => sub.remove();
  }, [check]);
  return st;
}

/** A row with a switch: title, a line below explaining what happens when on, system switch on the right */
function SwitchRow({ title, note, value, disabled, onChange, last }: { title: string; note?: string; value: boolean; disabled?: boolean; onChange: (v: boolean) => void; last?: boolean }) {
  const t = useTheme();
  return (
    <>
      <View style={styles.switchRow}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: disabled ? t.textSub : t.text, fontSize: 17, lineHeight: 22, fontWeight: note ? '600' : '400' }}>{title}</Text>
          {note ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{note}</Text> : null}
        </View>
        <Switch value={value} disabled={disabled} onValueChange={onChange} accessibilityLabel={title} accessibilityState={{ disabled, checked: value }} />
      </View>
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

/**
 * The "Notifications" group in "Settings":
 * - "Notifications": the right side says whether it is on in the system; tapping goes to system settings to change it.
 * - "Show on Dynamic Island and Lock Screen" (Android: "Keep in notification bar"): controls whether it appears, always tappable; off means it does not appear, push continues as usual.
 * - "Show task name and command" (draft name): controls the plain text; off shows only the count. Greyed out and untappable when the one above is off;
 *   when the company server turned plain text off, it shows as off and untappable, with "Your company server has turned this off" below.
 * The two Dynamic Island switches only appear on supported phones (iOS 17.2+; all Android).
 */
function NotifyGroup() {
  const { t: tr } = useTranslation();
  const notif = useNotifStatus();
  const [supported, setSupported] = useState(false);
  const [, bump] = useState(0);
  useEffect(() => {
    void liveActivitySupport().then((s) => setSupported(s.supported));
    return onLiveActivityPrefs(() => bump((n) => n + 1));
  }, []);
  const on = liveActivityEnabled();
  const admin = adminTurnedOffPlain();
  const plainLocked = admin || !on;
  const plain = admin ? false : liveActivityPlain();
  const showLabel = tr(Platform.OS === 'android' ? 'la.showOnAndroid' : 'la.showOn');
  return (
    <Group>
      <Row
        title={tr('settings.notify')}
        value={notif === null || notif === 'unsupported' ? undefined : tr(notif === 'granted' ? 'settings.notifyOn' : 'settings.notifyOff')}
        onPress={openNotificationSettings}
        last={!supported}
      />
      {supported ? (
        <>
          <SwitchRow title={showLabel} value={on} onChange={(v) => void setLiveActivityEnabled(v)} />
          <SwitchRow title={tr('la.showPlain')} note={admin ? tr('la.adminOff') : undefined} value={plain} disabled={plainLocked} onChange={(v) => void setLiveActivityPlain(v)} last />
        </>
      ) : null}
    </Group>
  );
}

/** Not yet received from the computer, or the computer is not there */
function Waiting({ online, noLink }: { online: boolean; noLink: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={styles.waiting}>
      {online ? <Spinner small color={t.textSub} /> : null}
      <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, textAlign: 'center' }}>{online ? tr('log.loading') : tr(noLink ? 'log.notLinked' : 'log.offline')}</Text>
    </View>
  );
}

export function LogScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const s = useSyncPick((v) => ({ relayUp: v.relayUp, link: v.link, pcOnline: v.pcOnline, computers: v.computers.length, minute: Math.floor(Date.now() / 60_000) }));
  const log = useOpLog();
  const now = Date.now();
  useEffect(() => {
    if (s.relayUp) sync.requestLog();
  }, [s.relayUp]);
  const multi = s.computers > 1;
  const contacts = usePeople((x) => x.data.contacts);
  // Who did it: the computer gives a device id (d_...) or pc; the UI shows it in plain words: on the computer, this phone, or another phone's name (same meaning as the Mac action log;
  // simulator walkthrough found the raw id was shown as is)
  const { identityId, devices } = usePairing();
  const who = (device?: string, kind?: string): string => {
    if (kind === 'clone') return tr('contactChat.yourClone');
    if (!device) return '';
    if (device === 'pc') return tr('log.onPc');
    if (device === identityId) return tr('computers.thisPhone');
    if (!device.startsWith('d_')) return device; // older computers give the name directly
    return devices?.find((d) => d.id === device)?.label ?? tr('log.otherPhone');
  };
  return (
    <Page title={tr('me.log')}>
      {log === null ? (
        <Waiting online={s.pcOnline} noLink={s.link === 'down'} />
      ) : log.length === 0 ? (
        <Group>
          <Row title={tr('me.logEmpty')} chevron={false} last />
        </Group>
      ) : (
        byDay(log, (x) => Date.parse(x.at), now, tr).map((g) => (
          <React.Fragment key={g.title}>
            <GroupHead>{g.title}</GroupHead>
            <Group>
              {g.items.map(({ it, i }, k) => {
                const say = it.kind === 'say';
                // Done by the clone: tap to open the conversation with that person (deleted or unknown ones cannot be tapped)
                const peer = it.kind === 'clone' ? peerOfWho(it.who, contacts.map((c) => c.account_id)) : null;
                const there = !!it.task_id && !!syncSnapshot().ledger?.tasks.some((x) => x.id === it.task_id);
                return (
                  <RecordRow
                    key={`${it.at}-${i}`}
                    title={logLine(it, tr)}
                    time={hhmm(Date.parse(it.at))}
                    // Do not split the device model: move "iPhone 15 Pro" as a whole to the next line
                    sub={[it.task_name, who(it.device, it.kind).replace(/ /g, '\u00a0'), multi ? it.pcLabel : ''].filter(Boolean).join('  ')}
                    onPress={peer ? () => openContact(navigation, peer) : there ? () => navigation.navigate('TaskDetail', { id: it.task_id, from: tr('me.log') }) : undefined}
                    last={k === g.items.length - 1}
                  >
                    {say ? <Text style={{ color: t.textBody, fontSize: 15, lineHeight: 21, marginTop: 2 }}>{tr('tasks.asked', { text: it.text ?? '' })}</Text> : null}
                    {!say && it.about && it.kind !== 'clone' ? <Text numberOfLines={3} style={{ color: t.textBody, fontSize: 15, lineHeight: 21, marginTop: 2 }}>{it.about}</Text> : null}
                    {/* Delivered is expected, so not shown; only show when not delivered or unknown whether delivered */}
                    {say && !it.delivered ? <Text style={{ color: it.delivered === false ? t.redText : t.textSub, fontSize: 15, lineHeight: 20 }}>{it.delivered === false ? tr('log.notDelivered') : tr('log.unknown')}</Text> : null}
                  </RecordRow>
                );
              })}
            </Group>
          </React.Fragment>
        ))
      )}
    </Page>
  );
}

export function AutoScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const confirm = useConfirm();
  const s = useSyncPick((v) => ({ relayUp: v.relayUp, link: v.link, pcOnline: v.pcOnline }));
  const auto = useAuto();
  const [open, setOpen] = useState<string | null>(null);
  const [switchId, setSwitchId] = useState<string | null>(null);
  const switchSt = useSendStatus(switchId);
  const now = Date.now();
  useEffect(() => {
    if (s.relayUp) sync.requestAuto();
  }, [s.relayUp]);
  const toggling = !!switchId && switchSt?.kind === 'sending';
  // Built-in rule kinds (rule_id starting with base.) are named in the phone's own words, same set as the Mac (auto.base.*);
  // the rule_label from the computer is in English, used only when the phone has no matching text or it is a rule you added yourself (in the Chinese UI "Read the project" popped up)
  const ruleName = (it: { rule_id?: string; rule_label?: string }): string | undefined => {
    const key = it.rule_id?.startsWith('base.') ? `auto.base.${it.rule_id.slice(5)}` : '';
    return key && i18n.exists(key) ? tr(key) : it.rule_label;
  };
  const revoke = (pc: string, ruleId: string, label: string) =>
    confirm({ title: tr('auto.revokeTitle', { rule: label }), body: tr('auto.revokeBody'), confirm: tr('auto.revoke'), feel: 'done' }).then((ok) => { if (ok) sync.revokeRule(pc, ruleId); });
  return (
    <Page title={tr('me.auto')}>
      {auto === null ? (
        <Waiting online={s.pcOnline} noLink={s.link === 'down'} />
      ) : (
        <>
          <Group>
            <SwitchRow title={tr('task.tier.auto')} note={auto.enabled ? tr('auto.onNote') : tr('auto.offNote')} value={auto.enabled} disabled={toggling} onChange={(v) => setSwitchId(sync.autoSwitch(v)[0] ?? null)} />
            {/* Commands that only read and don't change anything need no asking (on by default) */}
            <SwitchRow title={tr('auto.readOnly')} note={tr('auto.readOnlyNote')} value={auto.readOnly} onChange={(v) => void sync.autoReadOnly(v)} last />
          </Group>
          <Muted>{tr('auto.today', { a: auto.today.allowed, d: auto.today.denied })}</Muted>
          {auto.items.length === 0 ? (
            <>
              <GroupHead>{tr('auto.log')}</GroupHead>
              <Group>
                <Row title={tr('me.autoEmpty')} chevron={false} last />
              </Group>
            </>
          ) : (
            byDay(auto.items, (x) => Date.parse(x.at), now, tr).map((g) => (
              <React.Fragment key={g.title}>
                <GroupHead>{g.title}</GroupHead>
                <Group>
                  {g.items.map(({ it }, k) => {
                    const expanded = open === it.id;
                    return (
                      <RecordRow key={it.id} title={tr(it.verdict === 'allow' ? 'auto.allowed' : 'auto.denied')} color={it.verdict === 'allow' ? t.greenText : t.redText} time={hhmm(Date.parse(it.at))} sub={[it.task_name, ruleName(it)].filter(Boolean).join('  ')} open={expanded} onPress={() => setOpen(expanded ? null : it.id)} last={k === g.items.length - 1}>
                        <Text numberOfLines={expanded ? undefined : 1} style={[styles.mono, { color: t.textBody }]}>{it.command}</Text>
                        {expanded && (it.task_id || (it.verdict === 'allow' && it.rule_id && !it.locked)) ? (
                          <View style={styles.acts}>
                            {it.task_id ? <Drop label={flat(tr('auto.openTask')).replace(/\s*›$/, '')} onPress={() => navigation.navigate('TaskDetail', { id: it.task_id, from: tr('me.auto') })} /> : null}
                            {it.verdict === 'allow' && it.rule_id && !it.locked ? <Drop label={tr('auto.revokeRule')} textStyle={{ color: t.redText }} feel="done" onPress={() => revoke(it.pc, it.rule_id!, ruleName(it) ?? it.rule_id!)} /> : null}
                          </View>
                        ) : null}
                      </RecordRow>
                    );
                  })}
                </Group>
              </React.Fragment>
            ))
          )}
          <Muted>{tr('auto.keep30')}</Muted>
        </>
      )}
    </Page>
  );
}

/** Redraw when the chosen language changes (the right side of the "Settings" row, the check in the "Language" sub page). */
function useLangChoice(): LangChoice {
  const [c, setC] = useState(langChoice());
  useEffect(() => onLangChoice(() => setC(langChoice())), []);
  return c;
}

export function SettingsScreen({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  const lang = useLangChoice();
  const look = useLook();
  // The "Server" row is removed: the phone never needs a server address, the server name is only shown under "Devices"
  return (
    <Page title={tr('me.settings')}>
      {/* "Language" is in the top group, above "Display" */}
      <Group>
        <Row title={tr('settings.lang')} value={lang === 'system' ? tr('settings.langFollow') : LANG_NAMES[lang]} onPress={() => navigation.navigate('Language')} />
        {/* "Display": choose dark or light yourself, default follows the system (like the "Language" row above: current choice on the right, tap to pick) */}
        <Row title={tr('me.display')} value={lookName(look, tr)} onPress={() => navigation.navigate('Display')} last />
      </Group>
      <NotifyGroup />
      <HabitsGroup />
      {__DEV__ ? <DevVoiceGroup /> : null}
    </Page>
  );
}

/**
 * "Your habits": tasks that produce suggestions are summarized from your taps, one set per computer; wrong ones can be deleted and will not be written back.
 * Taken from the computer's list (habits in daily.sync.state); after deleting, the computer sends the list again.
 */
function HabitsGroup() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const habits = useDailyHabits();
  return (
    <>
      <GroupHead>{tr('settings.habits')}</GroupHead>
      <Group>
        {habits.length === 0 ? (
          <Row title={tr('settings.habitsEmpty')} chevron={false} last />
        ) : (
          habits.map((h, i) => (
            <View key={`${h.pc}:${h.id}`}>
              <View style={styles.switchRow}>
                <Text style={{ color: t.text, fontSize: 16, lineHeight: 22, flex: 1 }}>{h.text}</Text>
                <Drop height={32} label={tr('settings.habitRemove')} hitSlop={8} feel="done" onPress={() => sync.removeHabit(h.pc, h.id)} />
              </View>
              {i < habits.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
            </View>
          ))
        )}
      </Group>
      <Muted>{tr('settings.habitsSmall')}</Muted>
    </>
  );
}

/**
 * "Language" sub page: "Follow phone" plus six languages, the chosen one has a check; tapping switches immediately and stays on this page.
 * Language names are written in their own language, the same under any UI language.
 */
export function LanguageScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const c = useLangChoice();
  const rows: { id: LangChoice; title: string; sub?: string }[] = [
    { id: 'system', title: tr('settings.langFollow'), sub: tr('settings.langNow', { name: LANG_NAMES[systemLang()] }) },
    ...LANGS.map((l) => ({ id: l as LangChoice, title: LANG_NAMES[l] })),
  ];
  return (
    <Page title={tr('settings.lang')}>
      <Group>
        {rows.map((r, i) => (
          <Row key={r.id} title={r.title} subtitle={r.sub} onPress={() => void setLangChoice(r.id)} chevron={false} right={<View style={{ width: 24, alignItems: 'center' }}>{c === r.id ? <Icon name="checkOption" color={t.accent} /> : null}</View>} last={i === rows.length - 1} />
        ))}
      </Group>
      <Muted>{tr('settings.langNote')}</Muted>
    </Page>
  );
}

/** The right side of the "Display" row, and the name of each item in the sub page */
const lookName = (l: Look, tr: (k: string) => string) => tr(l === 'system' ? 'me.displayValue' : l === 'light' ? 'settings.lookLight' : 'settings.lookDark');

/**
 * "Display" sub page: follow system (default) / light / dark, the chosen one has a check; tapping switches the whole app immediately and stays on this page.
 * Same look as the "Language" sub page.
 */
export function DisplayScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const c = useLook();
  return (
    <Page title={tr('me.display')}>
      <Group>
        {LOOKS.map((l, i) => (
          <Row key={l} title={lookName(l, tr)} onPress={() => void setLook(l)} chevron={false} right={<View style={{ width: 24, alignItems: 'center' }}>{c === l ? <Icon name="checkOption" color={t.accent} /> : null}</View>} last={i === LOOKS.length - 1} />
        ))}
      </Group>
      <Muted>{tr('settings.lookNote')}</Muted>
    </Page>
  );
}

/** Dev builds only: use a pre-recorded audio file instead of the microphone, and fake the recognition. Text is for developers only, not in the language packs. */
function DevVoiceGroup() {
  const t = useTheme();
  const [, setTick] = useState(0);
  useEffect(() => voicePrefs.subscribe(() => setTick((x) => x + 1)), []);
  const d = devPrefs.get();
  const chips = <K extends 'sample' | 'asr'>(key: K, opts: [DevPrefsT[K], string][]) => (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
      {opts.map(([v, label]) => (
        <Pressable key={String(v)} accessibilityRole="button" accessibilityState={{ selected: d[key] === v }} onPress={() => void devPrefs.set({ [key]: v } as any)} style={{ minHeight: 36, paddingHorizontal: 12, borderRadius: 18, justifyContent: 'center', backgroundColor: d[key] === v ? t.bubbleMe : t.secondary, borderWidth: 1.5, borderColor: d[key] === v ? t.accent : 'transparent' }}>
          <Text style={{ color: t.text, fontSize: 14 }}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
  return (
    <>
      <GroupHead>Dev: voice input</GroupHead>
      <Group>
        <Text style={{ color: t.textSub, fontSize: 14, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 }}>Where the recording comes from (pre-recorded audio goes in the app's Documents/dev-voice/sample-10.m4a etc.)</Text>
        {chips('sample', [['mic', 'Microphone'], ['10', 'Recorded 10 s'], ['60', 'Recorded 60 s'], ['120', 'Recorded 120 s']])}
        <Text style={{ color: t.textSub, fontSize: 14, paddingHorizontal: 16, paddingBottom: 6 }}>Which recognizer to use</Text>
        {chips('asr', [['real', 'Account service'], ['ok', 'Fake: fixed text'], ['empty', 'Fake: empty'], ['fail', 'Fake: failure'], ['slow', 'Fake: 8 s slow']])}
        <Pressable accessibilityRole="button" onPress={() => void voicePrefs.setConsented(false)} style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
          <Text style={{ color: t.accentText, fontSize: 15 }}>Redo "first time use"</Text>
        </Pressable>
      </Group>
    </>
  );
}

const styles = StyleSheet.create({
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 18, paddingRight: 16, paddingVertical: 12, minHeight: 52 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  mono: { fontFamily: MONO, fontSize: 13, lineHeight: 18.5, marginTop: 3 },
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10, marginBottom: 2 },
  waiting: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 40 },
});
