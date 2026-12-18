// How the people-related things in a task window's conversation are laid out: what a person says is a bubble with an avatar, one card per matter,
// and a grey line "You handed what {name} gave to Claude". What the text says and where it goes is in peopleCards.ts (tested); this file only lays out and wires up the buttons.
// What is said to Claude has no avatar and what is said person to person has one, so they are easy to tell apart.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Avatar } from '../../ui/Avatar';
import { BigButton, Busy } from '../../ui/buttons';
import { noOrphan } from '../../ui/fmt.ts';
import { ProgressRing } from '../../ui/ProgressRing';
import { PillButton } from '../../ui/kit';
import { copyText, haptic, Sym } from '../../ui/native';
import { NativeMenu, type MenuItem } from '../../ui/native/menuView';
import { Group, Row } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { askBook, askBoxRow, peerName, revealWords, saidNoteOf, useAsk, useAsks, useCovered, useViewOpts } from '../../people/ask/app.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { SaidNote } from '../../people/ask/view.ts';
import { openAsk } from '../../people/askBox.ts';
import { chat, fileOf, pendingIn, type Pending } from '../../people/chat.ts';
import { deliveryOf, fileSize } from '../../people/chatView.ts';
import { isSensitiveImage, previewFile } from '../../people/native.ts';
import type { ChatMsg, FileRef } from '../../people/repo.ts';
import { people, seenInWindow, usePeople } from '../../people/store.ts';
import { askWindow, useHere, useWindowTalk, windowBook, winOf } from '../../people/windowApp.ts';
import type { Win } from '../../people/window.ts';
import type { Task } from '../../sync/ledger.ts';
import { splitQid } from '../../sync/multi.ts';
import { ReportOne } from '../contacts/ContactChatScreen';
import { openContact } from '../contacts/nav';
import { Covered, Words } from '../ask/parts';
import { askedToAdd, cards, intoLine, matters, sayLabel, type Card } from './peopleCards.ts';
import { Face } from './peopleMenu';
import { nameOf, reachOf } from './peopleNames.ts';

const AV = 40;
const NO_WIN: Win = { task_id: '' };
export type Extra = { key: string; at: number; card: boolean; /** Waiting on me: shown even when earlier conversation has not been fetched yet */ warm?: boolean; node: React.ReactNode };

/**
 * Everything about people in this window: the people in the window, the blocks to interleave into the conversation, and the sheets they use.
 * A user with no contacts: the list is empty, nothing is interleaved, and the task page is the same as before.
 */
export function usePeopleTalk({ task, navigation, say, onEdit, onAddContact, looking, lastClaude }: { /** Add a contact, then return to this task */ onAddContact: () => void; task?: Task; navigation: any; say: (s: string) => void; /** "Edit": tell Claude in the input box */ onEdit: (draft_id: string) => void; /** This page is in front of the user */ looking: boolean; /** The last thing Claude said */ lastClaude?: { text: string; at: number } }) {
  const { t: tr } = useTranslation();
  // People who are only on the web do not enter the task window (they have not installed the App, so cannot be added or @-ed).
  const everyone = usePeople((s) => s.data.contacts);
  const contacts = useMemo(() => (everyone.some((c) => c.webOnly) ? everyone.filter((c) => !c.webOnly) : everyone), [everyone]);
  const id = task?.id ?? '';
  const project = task?.project ?? '';
  const win = useMemo(() => (id || project ? winOf({ id, project }) : NO_WIN), [id, project]);
  const { book: roster, here } = useHere(win, contacts);
  const n = useAsks();
  const o = useViewOpts();
  const on = contacts.length > 0 && !!win.task_id;
  const msgs = useWindowTalk(win, on);
  const book = askBook();
  const asks = useMemo(() => (on && book ? [...book.asks.values()].filter((r) => askWindow(r) === win.task_id) : []), [n, on, win, book]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => {
    const wb = windowBook();
    if (!on || !book || !wb) return [];
    const outAt = (p: string) => {
      const s = wb.state(win, p);
      return s.in || s.never ? undefined : s.at;
    };
    const drafts = [...book.drafts.values()].filter((d) => d.origin_task_id === win.task_id);
    return cards({ asks, drafts, project: win.project, outAt, isHere: (p) => wb.state(win, p).in, waiting: book.waiting, revisionOf: book.revisionOf, takerRow: (r) => askBoxRow(r, o) }, o);
  }, [asks, n, o, on, win, here, book]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seeing it here counts as seen: the count on the Contacts side is cleared together
  useEffect(() => {
    if (!looking) return;
    for (const p of new Set(msgs.filter((m) => m.dir === 'in').map((m) => m.peer))) void seenInWindow(p, msgs);
  }, [msgs, looking]);

  const [menuOf, setMenuOf] = useState<{ m: ChatMsg; items: MenuItem[] } | null>(null);
  const [reportOf, setReportOf] = useState<ChatMsg | null>(null);
  const [noteOf, setNoteOf] = useState<SaidNote | null>(null);
  const [swapOf, setSwapOf] = useState<AskRec | null>(null);
  const itemsOf = (m: ChatMsg, card = false): MenuItem[] => [
    ...(m.text && !(m.masked && !m.revealed) ? [{ id: 'copy', title: tr('common.copy'), symbol: 'doc.on.doc' }] : []),
    ...(m.dir === 'out' && !card && chat.canRetract(m) ? [{ id: 'retract', title: tr('contactChat.retract'), symbol: 'arrow.uturn.backward', feel: 'done' as const }] : []),
    ...(m.dir === 'in' ? [{ id: 'report', title: tr(m.by === 'clone' ? 'contactChat.reportClone' : 'contactChat.report'), symbol: 'exclamationmark.bubble', danger: true }] : []),
  ];
  const menuOn = useRef(false);
  menuOn.current = !!menuOf;
  const onMenu = async (m: ChatMsg, k: string) => {
    const open = menuOn.current;
    setMenuOf(null);
    if (k === 'copy' && m.text) copyText(m.text);
    // Wait for the previous sheet to close before showing the next
    else if (k === 'report') setTimeout(() => setReportOf(m), open ? 350 : 0);
    else if (k === 'retract') {
      const r = await chat.retract(m.msg_id);
      if (r === 'too_late' || r === 'net') say(tr(r === 'net' ? 'contactChat.retractNet' : 'contactChat.tooLate'));
    }
  };
  const onLong = (m: ChatMsg, card?: boolean) => {
    const items = itemsOf(m, card);
    if (items.length) (haptic('pick'), setMenuOf({ m, items }));
  };
  const onNote = (x: SaidNote) => {
    if (x.act === 'menu') setNoteOf(x);
    else if (x.act === 'full' && x.ask_id) navigation?.navigate?.('AskFull', { id: x.ask_id, v: x.version });
  };

  // The whole page redraws while typing: these are recomputed only when the words or matters really change, and a button press uses the latest functions
  const now = useRef({ navigation, say, onEdit, onMenu, onLong, onNote, onAddContact });
  now.current = { navigation, say, onEdit, onMenu, onLong, onNote, onAddContact };
  const extras = useMemo((): Extra[] => {
    const f = now.current;
    const tell = (s: string) => now.current.say(s);
    const nav = f.navigation;
    const out: Extra[] = [
    ...msgs.map((m) => ({ key: m.msg_id, at: m.server_ms ?? m.created_ms, card: false, node: <SayBubble m={m} items={itemsOf(m)} onMenu={(k) => void now.current.onMenu(m, k)} onLong={() => now.current.onLong(m)} onNote={(x) => now.current.onNote(x)} onSource={(a) => openAsk(nav, a)} say={tell} /> })),
    ...(on ? pendingIn(win.task_id).map((p) => ({ key: p.id, at: p.created_ms, card: false, node: <Sending p={p} /> })) : []),
    ...list.map((c) => ({ key: c.key, at: c.at, card: true, warm: c.warm, node: <AskCard c={c} win={win} pc={splitQid(id).pc} navigation={nav} say={tell} onEdit={(d) => now.current.onEdit(d)} onSwap={setSwapOf} onLong={(m) => now.current.onLong(m, true)} /> })),
    ...asks.flatMap((r) => (r.self.go?.done ? [{ key: `go-${r.ask_id}`, at: r.self.go.done, card: false, node: <MineLine text={tr('task.people.handedLine', { name: peerName(r.peer) })} /> }] : [])),
  ];
    const stranger = lastClaude ? askedToAdd(lastClaude.text, tr) : null;
    if (stranger && lastClaude && !contacts.some((c) => nameOf(c) === stranger || c.name === stranger)) out.push({ key: 'add-contact', at: lastClaude.at + 1, card: false, node: <PillButton label={tr('ask.addContact')} onPress={() => now.current.onAddContact()} style={{ alignSelf: 'flex-start' }} /> });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs, list, asks, lastClaude?.text, lastClaude?.at, contacts, win, on, id, tr]);

  const sheets = (
    <>
      <Sheet visible={!!menuOf} onDismiss={() => setMenuOf(null)}>
        {menuOf ? (
          <Group>
            {menuOf.items.map((x, i) => (
              <Row key={x.id} title={x.title} danger={x.danger} chevron={false} last={i === menuOf.items.length - 1} onPress={() => void onMenu(menuOf.m, x.id)} />
            ))}
          </Group>
        ) : null}
      </Sheet>
      <Sheet visible={!!noteOf} onDismiss={() => setNoteOf(null)}>
        {noteOf ? (
          <Group>
            <Row title={tr('ask.undoSaid')} subtitle={tr('ask.undoSaidNote', { name: peerName(book?.asks.get(noteOf.ask_id ?? '')?.peer ?? '') })} chevron={false} onPress={() => (setNoteOf(null), haptic('done'), noteOf.ask_id && noteOf.event_id ? void book?.undoRevise(noteOf.ask_id, noteOf.event_id) : undefined)} />
            <Row title={tr('ask.seeVer')} onPress={() => (setNoteOf(null), setTimeout(() => navigation?.navigate?.('AskFull', { id: noteOf.ask_id, v: noteOf.version }), 250))} last />
          </Group>
        ) : null}
      </Sheet>
      <SwapHere r={swapOf} win={win} onAddContact={onAddContact} onClose={() => setSwapOf(null)} navigation={navigation} say={say} />
      <ReportOne
        m={reportOf}
        name={reportOf ? peerName(reportOf.peer) : ''}
        accountId={reportOf?.peer ?? ''}
        onDismiss={() => setReportOf(null)}
        onSent={(alsoBlock) => {
          const who = reportOf?.peer;
          setReportOf(null);
          say(tr('contactProfile.reportSent'));
          if (alsoBlock && who) people.block(who);
        }}
      />
    </>
  );
  return { win, contacts, roster, here, extras, sheets, matters: (p: string) => matters(asks, p) };
}

// ---------------------------------------------------------------- the card for one matter
function AskCard({ c, win, pc, navigation, say, onEdit, onSwap, onLong }: { c: Card; win: Win; pc: string; navigation: any; say: (s: string) => void; onEdit: (draft_id: string) => void; onSwap: (r: AskRec) => void; onLong: (m: ChatMsg) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const r = useAsk(c.ask_id);
  const covered = useCovered(r);
  const contact = usePeople((s) => s.data.contacts.find((x) => x.account_id === c.peer));
  const book = askBook();
  // Grey out as soon as tapped: two quick taps are handled once (the ledger side also accepts only once)
  const busy = useRef(false);
  const [off, setOff] = useState(false);
  const once = (f: () => Promise<unknown> | undefined) => {
    if (busy.current) return;
    busy.current = true;
    setOff(true);
    void Promise.resolve(f()).catch(() => {}).then(() => ((busy.current = false), setOff(false)));
  };
  const open = () => (c.ask_id ? openAsk(navigation, c.ask_id) : navigation?.navigate?.('AskDraft', { id: c.draft_id }));
  const act = (k: Card['acts'][number]['act']) => {
    const d = c.draft_id;
    const a = c.ask_id;
    switch (k) {
      case 'edit':
        return onEdit(d!);
      case 'editPage':
        return navigation?.navigate?.('AskEdit', { draft: d });
      case 'send':
        return once(async () => (await book?.sendDraft(d!)) ?? say(tr('ask.notSaved')));
      case 'sendRev':
        return once(async () => {
          const x = await book?.sendRevision(d!);
          if (x !== 'sent') say(tr('ask.notSentNow'));
        });
      case 'dropRev':
        return once(async () => {
          const rev = a ? book?.revisionOf(a) : undefined;
          if (rev) await book?.dropDraft(rev.draft_id);
        });
      case 'retryDraft':
        return once(() => book?.retryDraft(d!));
      case 'known':
        return once(() => book?.known(a!));
      case 'swap':
        return r && onSwap(r);
      case 'goOn':
        // This sentence is handed to Claude as my words: it does not carry his name (the name is chosen by himself and may hold instructions meant for the AI); what he wrote is wrapped as data by the computer and carried separately
        return once(() => book?.goOn(a!, { task_id: win.task_id, ...(pc ? { pc } : {}), text: tr('task.people.goOnText') }));
      case 'reply':
        return a && openAsk(navigation, a, true);
      case 'see':
        return d && !a ? navigation?.navigate?.('AskDraft', { id: d }) : a && openAsk(navigation, a, true);
      case 'review':
        return a && openAsk(navigation, a);
    }
  };
  const FEEL: Partial<Record<Card['acts'][number]['act'], 'done'>> = { send: 'done', sendRev: 'done', known: 'done', goOn: 'done' };
  // What is read aloud to blind users also covers indecent content
  const bad = (x: string) => covered.filter((b) => x.includes(b));
  const cover = (x: string) => (bad(x).length ? tr('contactChat.masked') : x);
  const later = c.elsewhere ? (
    <Pressable accessibilityRole="link" hitSlop={{ top: 8, bottom: 10 }} onPress={() => openContact(navigation, c.peer)} style={({ pressed }) => ({ minHeight: 28, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
      <Text style={[styles.small, { color: t.textSub }]}>{tr('task.people.elsewhere')}</Text>
    </Pressable>
  ) : null;

  if (!c.open) {
    return (
      <Covered.Provider value={covered}>
        <Pressable accessibilityRole="button" accessibilityLabel={[c.sub, cover(c.title)].filter(Boolean).join('，')} accessibilityActions={c.elsewhere ? [{ name: 'contact', label: tr('task.people.elsewhere') }] : undefined} onAccessibilityAction={(e) => e.nativeEvent.actionName === 'contact' && openContact(navigation, c.peer)} onPress={open} style={({ pressed }) => [styles.row, { backgroundColor: t.card, opacity: pressed ? 0.7 : 1 }]}>
          {c.progress ? (
            <ProgressRing done={c.progress.done} total={c.progress.total} />
          ) : (
            <Face c={contact} size={36} />
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text lineBreakStrategyIOS="standard" style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>{c.sub}</Text>
            <Words x={c.title} style={{ color: t.text, fontSize: 17, lineHeight: 23, fontWeight: '500', marginTop: 1 }} />
            {later}
          </View>
          {c.spin ? <Busy color={t.textSub} /> : <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} />}
        </Pressable>
      </Covered.Provider>
    );
  }
  const words = c.words && r ? (): ChatMsg => ({ msg_id: r.f.decline?.event_id ?? r.f.steps.find((x) => x.type === 'ask.giveup')?.event_id ?? r.ask_id, peer: c.peer, dir: 'in', type: 'chat.say', state: 'in', created_ms: c.at, server_ms: c.at, sent_at: new Date(c.at).toISOString(), from_device: null, by: 'human', text: r.f.decline?.reason ?? r.f.giveup?.note ?? c.words, context: { ask_id: r.ask_id }, retracted: false, revealed: true, masked: false, unknown: false }) : null;
  return (
    <Covered.Provider value={covered}>
      <View style={[styles.card, c.warm ? { backgroundColor: t.optionSoft, borderColor: t.openBorder } : { backgroundColor: t.card, borderColor: t.card }]}>
        {c.head ? (
          <View style={styles.headRow}>
            <View style={[styles.dot, { backgroundColor: t.accentText }]} />
            <Text accessibilityRole="header" lineBreakStrategyIOS="standard" style={{ flex: 1, color: t.accentText, fontSize: 15, lineHeight: 21, fontWeight: '600' }}>{noOrphan(c.head)}</Text>
          </View>
        ) : null}
        <View style={[styles.headRow, { alignItems: 'flex-start' }, c.head ? { marginTop: 9 } : null]}>
          <Face c={contact} size={20} />
          <Text lineBreakStrategyIOS="standard" style={[styles.small, { flex: 1, color: t.textSub }]}>{c.sub}</Text>
        </View>
        <Words x={c.title} style={{ color: t.text, fontSize: 18, lineHeight: 25, fontWeight: '700', marginTop: 3 }} />
        {c.body ? <Words x={c.body} wrap style={{ color: c.warm ? t.text : t.textBody, fontSize: 16, lineHeight: 24, marginTop: 6 }} /> : null}
        {c.words && words ? (
          <Pressable accessibilityRole={bad(c.words).length ? 'button' : 'text'} accessibilityLabel={cover(c.words)} onPress={bad(c.words).length ? () => revealWords(bad(c.words!)) : undefined} onLongPress={() => onLong(words())}>
            <Words x={c.words} wrap onLong={() => onLong(words())} style={{ color: t.text, fontSize: 16, lineHeight: 24, marginTop: 6 }} />
          </Pressable>
        ) : null}
        {c.items !== undefined ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`${tr('ask.howDone')}，${tr('ask.nItems', { n: c.items })}`} onPress={() => navigation?.navigate?.('AskFull', { draft: c.draft_id })} style={({ pressed }) => [styles.items, { backgroundColor: t.card, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 22 }}>{tr('ask.howDone')}</Text>
            <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('ask.nItems', { n: c.items })}</Text>
            <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} />
          </Pressable>
        ) : null}
        {c.notes.map((x, i) => (
          <View key={i} style={styles.noteRow}>
            <Words x={x.text} style={[styles.small, { flex: 1, color: t.accentText, fontWeight: '600' }]} />
            {x.fix ? <PillButton compact label={x.fix.label} feel="pick" onPress={() => void book?.fixDraft(c.draft_id!, x.fix!.index)} /> : null}
          </View>
        ))}
        {c.changed ? <Words x={c.changed} style={[styles.small, styles.gap, { color: t.accentText, fontWeight: '600' }]} /> : null}
        {c.small.map((x) => (
          <Text key={x} lineBreakStrategyIOS="standard" accessibilityLiveRegion="polite" style={[styles.small, styles.gap, { color: t.textSub }]}>{noOrphan(x)}</Text>
        ))}
        {later ? <View style={styles.gap}>{later}</View> : null}
        {c.acts.length ? (
          <View style={styles.acts}>
            {c.acts.map((x) => (
              <BigButton key={x.act} n={x.main ? 1 : 3} label={x.label} feel={FEEL[x.act]} disabled={off} onPress={() => act(x.act)} style={c.acts.length > 1 && !x.main ? styles.side : styles.main} />
            ))}
          </View>
        ) : null}
      </View>
    </Covered.Provider>
  );
}

/** "Entrust to someone else": tapped in the window, the new matter also comes back to this window; for a person not yet in this window, first say they will be added */
function SwapHere({ r, win, onAddContact, onClose, navigation, say }: { r: AskRec | null; win: Win; onAddContact: () => void; onClose: () => void; navigation: any; say: (s: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const all = usePeople((s) => s.data.contacts);
  const last = useRef<AskRec | null>(null);
  if (r) last.current = r;
  const x = r ?? last.current;
  if (!x) return null;
  const old = all.find((c) => c.account_id === x.peer);
  const name = peerName(x.peer);
  // People this matter has already passed through are all left out of the list
  const no = new Set([x.peer]);
  for (let y = x.self.swapped_from, i = 0; y && i < 20; i++) {
    no.add(y.peer);
    y = askBook()?.asks.get(y.ask_id)?.self.swapped_from;
  }
  const list = all.filter((c) => !c.webOnly && c.reach !== 'unreachable' && !no.has(c.account_id));
  const pick = async (to: string, toName: string) => {
    onClose();
    const id = await askBook()?.swap(x.ask_id, to, [old?.remark, old?.name, old?.publicName, name].filter((y): y is string => !!y), toName, { task_id: win.task_id, adds: !windowBook()?.state(win, to).in });
    if (id) setTimeout(() => navigation?.navigate?.('AskDraft', { id }), 300);
    else say(tr('ask.notSaved'));
  };
  return (
    <Sheet visible={!!r} onDismiss={onClose} title={tr('ask.swap')}>
      {list.length ? (
        <View style={{ gap: 12 }}>
          <Group>
            {list.map((c, i) => (
              // The name written in the brief is the one he chose himself, not the nickname I gave him
              <Row key={c.account_id} leading={<Face c={c} size={36} />} title={nameOf(c)} subtitle={windowBook()?.state(win, c.account_id).in ? undefined : tr('task.people.swapAdds')} onPress={() => void pick(c.account_id, c.name || c.publicName || nameOf(c))} last={i === list.length - 1} />
            ))}
          </Group>
          <View style={{ gap: 2 }}>
            <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{tr('ask.swapNote1')}</Text>
            <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{noOrphan(tr(x.f.state === 'given_up' ? 'ask.swapNoteStop' : 'ask.swapNote2', { name }))}</Text>
          </View>
        </View>
      ) : (
        <View style={{ gap: 14 }}>
          <Text style={{ color: t.textBody, fontSize: 17, lineHeight: 25, textAlign: 'center' }}>{tr('ask.noOthers')}</Text>
          <BigButton n={1} label={tr('ask.addContact')} onPress={() => (onClose(), setTimeout(onAddContact, 350))} />
        </View>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- what a person says
/** One sentence said person to person: the other person on the left on white, me on the right in light orange, both with avatars; the line above says to whom and which matter it is attached to */
function SayBubble({ m, items, onMenu, onLong, onNote, onSource, say }: { m: ChatMsg; items: MenuItem[]; onMenu: (k: string) => void; onLong: () => void; onNote: (x: SaidNote) => void; onSource: (askId: string) => void; say: (s: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const me = usePeople((s) => s.data.me);
  const email = usePeople((s) => s.email);
  const c = usePeople((s) => s.data.contacts.find((x) => x.account_id === m.peer));
  const o = useViewOpts();
  const book = askBook();
  const ask = m.context?.ask_id;
  const title = ask ? (book?.title(ask) ?? null) : null;
  const left = m.dir === 'in';
  const covered = m.masked && !m.revealed;
  const raw = saidNoteOf(m);
  const of = raw?.ask_id ? book?.asks.get(raw.ask_id) : undefined;
  const clash = !!raw?.event_id && !left && !!of?.f.conflicts.some((x) => x.a === raw.event_id || x.b === raw.event_id);
  const note = intoLine(raw, raw?.ask_id ? (book?.title(raw.ask_id) ?? null) : null, clash, o);
  const delivery = deliveryOf(m);
  const reach = !left && (m.state === 'unreachable' || m.state === 'update') && c ? reachOf({ ...c, reach: m.state === 'update' ? 'needs_update' : 'unreachable' }, tr) : null;
  const side = left ? { marginLeft: AV + 12 } : { marginRight: AV + 12 };
  const small = [styles.small, { color: t.textSub, textAlign: left ? ('left' as const) : ('right' as const) }];
  return (
    <View>
      <Pressable accessibilityRole={ask ? 'link' : 'text'} disabled={!ask || !title} onPress={() => ask && onSource(ask)} hitSlop={{ top: 14, bottom: 10 }} style={[side, { marginBottom: 4 }]}>
        <Text numberOfLines={2} style={small}>{sayLabel(m, title, o)}</Text>
      </Pressable>
      <View style={[styles.line, left ? null : { flexDirection: 'row-reverse' }]}>
        {left ? <Face c={c} size={AV} /> : <Avatar name={me?.name || (email ?? '')} email={email} photo={me?.avatar ?? null} size={AV} />}
        <View style={[styles.col, { alignItems: left ? 'flex-start' : 'flex-end' }]}>
          {m.text || covered || m.unknown ? (
            <View style={[styles.bubble, { backgroundColor: covered || m.unknown ? t.secondary : left ? t.card : t.bubbleMe }]}>
              {NativeMenu && items.length ? (
                <NativeMenu
                  wrap
                  items={items}
                  corner={22}
                  backing={t.grouped}
                  onMenuPick={(e) => {
                    const k = e.nativeEvent.id;
                    const feel = items.find((x) => x.id === k)?.feel;
                    if (feel) haptic(feel);
                    onMenu(k);
                  }}
                  style={StyleSheet.absoluteFill}
                />
              ) : null}
              <Pressable accessibilityRole={covered ? 'button' : 'text'} disabled={!covered && !!NativeMenu} onPress={covered ? () => (void chat.reveal(m.msg_id), revealWords(m.text ? [m.text] : [])) : undefined} onLongPress={NativeMenu ? undefined : onLong}>
                <Text lineBreakStrategyIOS="standard" style={{ color: covered || m.unknown ? t.textSub : t.text, fontSize: 17, lineHeight: 25 }}>{covered ? tr('contactChat.masked') : m.unknown ? tr('contactChat.unknown', { name: peerName(m.peer) }) : m.text}</Text>
              </Pressable>
            </View>
          ) : null}
          {covered ? null : m.files?.map((f) => <File key={f.blob_id} f={f} m={m} onLong={onLong} onFailed={() => say(tr('contactChat.openFailed'))} />)}
        </View>
      </View>
      {reach ? <Text style={[small, side, { marginTop: 4 }]}>{reach}</Text> : null}
      {delivery === 'waiting' ? <Text style={[small, side, { marginTop: 4 }]}>{tr('contactChat.waiting')}</Text> : null}
      {delivery === 'failed' ? (
        <Pressable accessibilityRole="button" onPress={() => void chat.resend(m.msg_id)} hitSlop={{ top: 8, bottom: 16 }} style={[side, { marginTop: 4 }]}>
          <Text style={[small, { color: t.redText }]}>{tr('contactChat.failed')}</Text>
        </Pressable>
      ) : null}
      {note && !delivery ? <NoteLine note={note} msgId={m.msg_id} right={!left} onNote={onNote} say={say} style={[side, { marginTop: 4 }]} /> : null}
    </View>
  );
}

/** "Recorded into '...' version 2"; if unsure whether it is an edit, followed by "Yes" / "No"; tap to read again if it failed to read */
function NoteLine({ note, msgId, right, onNote, say, style }: { note: SaidNote; msgId: string; right: boolean; onNote: (x: SaidNote) => void; say: (s: string) => void; style: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const asleep = (ok?: boolean) => void (ok || say(tr('ask.pcAsleep')));
  if (note.act === 'ask') {
    const yes = (on: boolean) => (haptic('pick'), void askBook()?.answerSaid(msgId, on).then(asleep));
    return (
      <View style={[style, { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: right ? 'flex-end' : 'flex-start', gap: 8 }]}>
        <Text style={[styles.small, { color: t.textSub }]}>{note.text}</Text>
        <PillButton compact label={tr('ask.yes')} onPress={() => yes(true)} />
        <PillButton compact label={tr('ask.no')} onPress={() => yes(false)} />
      </View>
    );
  }
  const go = note.act === 'retry' ? () => void (note.ask_id && askBook()?.retry(note.ask_id, msgId).then(asleep)) : note.act ? () => onNote(note) : undefined;
  return (
    <Pressable accessibilityRole={go ? 'button' : 'text'} disabled={!go} onPress={go} hitSlop={{ top: 4, bottom: 18 }} style={style}>
      <Text style={[styles.small, { color: t.textSub, textAlign: right ? 'right' : 'left' }]}>{note.text}</Text>
    </Pressable>
  );
}

/** Images and files he sent and I sent him: a small image (explicit ones blurred first) or the file name, tap to open in the system preview */
function File({ f, m, onLong, onFailed }: { f: FileRef; m: ChatMsg; onLong: () => void; onFailed: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const img = f.mime.startsWith('image/');
  const [path, setPath] = useState<string | null>(null);
  const [blur, setBlur] = useState(false);
  useEffect(() => {
    if (!img) return;
    let live = true;
    void fileOf(f).then(async (p) => {
      if (!live || !p) return;
      if (m.dir === 'in' && !m.revealed && (await isSensitiveImage(p))) live && setBlur(true);
      if (live) setPath(p);
    });
    return () => {
      live = false;
    };
  }, [f, img, m.dir, m.revealed]);
  const hidden = blur && !m.revealed;
  const open = async () => {
    if (hidden) return void chat.reveal(m.msg_id);
    const p = path ?? (await fileOf(f));
    if (!p || !(await previewFile(p, f.mime, f.name))) onFailed();
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={hidden ? tr('contactChat.blurred') : img ? tr('contactChat.image') : `${f.name}，${fileSize(f.size)}`} onPress={() => void open()} onLongPress={onLong} style={{ maxWidth: '100%' }}>
      {img && path ? (
        <View>
          <Image source={{ uri: `file://${path}` }} blurRadius={hidden ? 40 : 0} style={[styles.thumb, { borderColor: t.separator }]} resizeMode="cover" />
          {hidden ? <View style={styles.over}><Text style={styles.overText}>{tr('contactChat.blurred')}</Text></View> : null}
        </View>
      ) : (
        <FileFace name={img ? tr('contactChat.image') : f.name} size={f.size} />
      )}
    </Pressable>
  );
}
function FileFace({ name, size }: { name: string; size: number }) {
  const t = useTheme();
  return (
    <View style={[styles.file, { backgroundColor: t.card }]}>
      <Sym name="doc" else="file" size={20} weight="regular" color={t.textBody} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: 16, lineHeight: 21 }}>{name}</Text>
        <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>{fileSize(size)}</Text>
      </View>
    </View>
  );
}
/** Images and files still uploading: shown immediately; tap to re-upload if it failed to upload */
function Sending({ p }: { p: Pending }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const me = usePeople((s) => s.data.me);
  const email = usePeople((s) => s.email);
  const bad = p.state === 'failed';
  return (
    <View>
      <Text style={[styles.small, { color: t.textSub, textAlign: 'right', marginRight: AV + 12, marginBottom: 4 }]}>{tr('task.people.saidTo', { name: peerName(p.peer) })}</Text>
      <View style={[styles.line, { flexDirection: 'row-reverse' }]}>
        <Avatar name={me?.name || (email ?? '')} email={email} photo={me?.avatar ?? null} size={AV} />
        <View style={[styles.col, { alignItems: 'flex-end', opacity: bad ? 1 : 0.6 }]}>{p.file.mime.startsWith('image/') ? <Image source={{ uri: p.file.uri }} style={[styles.thumb, { borderColor: t.separator }]} resizeMode="cover" /> : <FileFace name={p.file.name} size={p.file.size} />}</View>
      </View>
      {bad ? (
        <Pressable accessibilityRole="button" onPress={() => chat.retryUpload(p.id)} hitSlop={{ top: 8, bottom: 16 }} style={{ marginRight: AV + 12, marginTop: 4 }}>
          <Text style={[styles.small, { color: t.redText, textAlign: 'right' }]}>{tr('contactChat.failed')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A small grey line on my side of the conversation */
function MineLine({ text }: { text: string }) {
  const t = useTheme();
  return <Text lineBreakStrategyIOS="standard" style={[styles.small, { color: t.textSub, textAlign: 'right' }]}>{text}</Text>;
}

const styles = StyleSheet.create({
  small: { fontSize: 14, lineHeight: 20 },
  gap: { marginTop: 10 },
  row: { borderRadius: 20, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 11, flexDirection: 'row', alignItems: 'center', gap: 12 },
  card: { borderRadius: 24, borderCurve: 'continuous', borderWidth: 1, paddingHorizontal: 18, paddingTop: 15, paddingBottom: 16 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  items: { marginTop: 10, minHeight: 46, borderRadius: 16, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 12, paddingVertical: 8 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  acts: { flexDirection: 'row', gap: 10, marginTop: 14 },
  side: { flex: 1, paddingHorizontal: 8 },
  main: { flex: 2, paddingHorizontal: 8 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  col: { flexShrink: 1, maxWidth: '78%', gap: 6 },
  bubble: { borderRadius: 22, borderCurve: 'continuous', paddingHorizontal: 15, paddingVertical: 11 },
  thumb: { width: 180, height: 180, borderRadius: 16, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  over: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 14 },
  overText: { color: '#FFFFFF', fontSize: 14, lineHeight: 19, textAlign: 'center', fontWeight: '600' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 16, borderCurve: 'continuous', minWidth: 160 },
});
