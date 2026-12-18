// The leading @ of a sentence in the input box: pops up the people in this window, the name turns orange, a line above says who it is sent to directly and which matter it is attached to.
// Where this sentence goes when sent is decided by routeSay in peopleAt.ts (tested); this file only lays things out and remembers who was picked.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { readDraft, useDraft } from '../../ui/drafts.ts';
import { PillButton } from '../../ui/kit';
import { MenuButton } from '../../ui/menu';
import { noOrphan } from '../../ui/fmt.ts';
import { haptic, Sym } from '../../ui/native';
import { nameOf, reachOf, type ContactView } from './peopleNames.ts';
import type { Here } from '../../people/windowApp.ts';
import { fillAt, inkedNow, nextMark, nudge, readAt, rosterOf, routeSay, type HeldWhy, type Mark, type Name, type Route } from './peopleAt.ts';
import { Face } from './peopleMenu';

/** At most how many people are listed at once: more appear as the name keeps being typed */
const MAX = 5;

/** Contacts or the list still not read after this long: stop waiting (peopleAt.ts rosterOf) */
const LATE_MS = 8000;
const noMark: Mark = {};
const markEmpty = (m: Mark) => !m.aim && !m.picked && !m.held;
/** Under which key the items stored with the draft are kept (a new task gets a number, which moves along with the draft) */
export const markKey = (draftKey: string) => `at:${draftKey}`;

export function usePeopleAt({ draft, setDraft, draftKey, loaded, book, here, contacts, matters }: { draft: string; setDraft: (f: (x: string) => string) => void; draftKey: string; /** Whether contacts have been read */ loaded: boolean; /** Whether the window's list has been read */ book: 'none' | 'reading' | 'ready' | 'failed'; here: Here[]; contacts: readonly ContactView[]; /** Matters related to him and not yet done, most recently dispatched first */ matters: (peer: string) => { ask_id: string; title: string }[] }) {
  const names: Name[] = here.map((h) => ({ peer: h.contact.account_id, name: nameOf(h.contact) }));
  // Who the screen said it is sent to and which one was tapped: stored with the draft, so after leaving this page and coming back the sentence is still recognized as for a person
  const [mark, setMark] = useDraft<Mark>(markKey(draftKey), noMark, markEmpty);
  const at = readAt(draft, names, mark.picked);
  const next = nextMark(mark, draft, at);
  useEffect(() => {
    if (next !== mark) setMark(next);
  });
  const [late, setLate] = useState(false);
  const roster = rosterOf({ loaded, contacts: contacts.length, book, late });
  const waiting = roster === 'wait';
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const route = (text: string, o: { opening: boolean; files: boolean }): Route =>
    routeSay(text, { names, roster, known: loaded ? contacts.map((c) => ({ peer: c.account_id, name: nameOf(c) })) : null, mark: readDraft(markKey(draftKey), noMark), ...o });
  // Held and the text in the box unchanged: say above the input box why it was not sent (if he is added back or the name is corrected, it is no longer shown)
  const still = mark.held !== undefined && mark.held === draft ? route(draft, { opening: false, files: false }) : null;
  const held = still?.to === 'held' ? still : null;
  const peer = at.kind === 'to' && held?.why !== 'other' ? at.peer : null;
  const [hang, setHang] = useState<{ peer: string; ask_id: string | null } | null>(null);
  const list = peer ? matters(peer) : [];
  const chosen = hang && hang.peer === peer && (hang.ask_id === null || list.some((m) => m.ask_id === hang.ask_id)) ? hang.ask_id : (list[0]?.ask_id ?? null);
  const inked = useRef<boolean | null>(null);
  inked.current = inkedNow(inked.current, { empty: !draft, people: names.length > 0 });
  return {
    at,
    route,
    held,
    /** Whether the input box uses the "name colored on its own" style */
    inked: inked.current,
    /** Which matter this sentence is attached to; null if none */
    hung: chosen,
    /** Held: record which sentence it stopped on; it stays held as long as the text is unchanged */
    hold: (text: string) => setMark((m) => ({ ...m, held: text })),
    /** Sent or explicitly handed to Claude: recognize people afresh for the next sentence */
    sent: () => setMark(noMark),
    contactOf: (p: string) => contacts.find((c) => c.account_id === p),
    matters: list,
    setHang: (ask_id: string | null) => peer && setHang({ peer, ask_id }),
    onPick: (n: Name) => {
      haptic('pick');
      setMark({ picked: n.peer, aim: n });
      setDraft((x) => fillAt(x, n.name));
    },
  };
}
export type PeopleAt = ReturnType<typeof usePeopleAt>;

/** The white card popped up above the input box: the people in this window */
export function AtList({ p, here }: { p: PeopleAt; here: Here[] }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // The same name now belongs to a different person: show whoever has this name now, and only a tap counts
  const other = p.held?.why === 'other' && p.at.kind === 'to' ? [{ peer: p.at.peer, name: p.at.name }] : null;
  const list = other ?? (p.at.kind === 'none' ? [] : p.at.list);
  // The name is fully written and text already follows: do not pop up again
  if (!list.length || (!other && p.at.kind === 'to' && p.at.text)) return null;
  const twice = new Set(list.filter((n, i) => list.some((m, j) => j !== i && m.name === n.name)).map((n) => n.peer));
  return (
    <View accessibilityRole="menu" accessibilityLabel={tr('task.people.inWindow')} style={[styles.list, { backgroundColor: t.card }]}>
      <Text style={[styles.head, { color: t.textSub }]}>{tr('task.people.inWindow')}</Text>
      {list.slice(0, MAX).map((n) => {
        const c = here.find((h) => h.contact.account_id === n.peer)?.contact;
        return (
          <Pressable key={n.peer} accessibilityRole="menuitem" accessibilityLabel={twice.has(n.peer) && c?.email ? `${n.name}，${c.email}` : n.name} onPress={() => p.onPick(n)} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
            <Face c={c} size={36} />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={{ color: t.text, fontSize: 17, lineHeight: 24, fontWeight: '500' }}>{n.name}</Text>
              {/* Two people with the same name: an extra line with the email tells them apart */}
              {twice.has(n.peer) && c?.email ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 14, lineHeight: 18 }}>{c.email}</Text> : null}
            </View>
          </Pressable>
        );
      })}
      {list.length > MAX ? <Text style={[styles.head, { color: t.textSub, paddingTop: 2, paddingBottom: 10 }]}>{tr('task.people.moreNames', { n: list.length - MAX })}</Text> : null}
    </View>
  );
}

const HELD: Record<HeldWhy, string> = { gone: 'task.people.heldGone', absent: 'task.people.heldAbsent', unclear: 'task.people.heldUnclear', other: 'task.people.heldOther', unread: 'task.people.stopUnknown' };
/** This sentence is held and went to neither side: say why, with a "Give to Claude" button beside it; only tapping it gives it to Claude */
export function HeldLine({ p, onClaude }: { p: PeopleAt; onClaude: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (!p.held) return null;
  return (
    <View accessibilityLiveRegion="assertive" style={[styles.hint, styles.held]}>
      <Text lineBreakStrategyIOS="standard" style={[styles.hintText, { flex: 1, color: t.redText, fontWeight: '600' }]}>{noOrphan(tr(HELD[p.held.why], { name: p.held.name }))}</Text>
      <PillButton compact label={tr('task.people.toClaude')} feel="done" onPress={onClaude} />
    </View>
  );
}

/** The one or two grey lines above the input box: who it is sent to directly; when he has unfinished matters, say which one it is attached to, tap to change */
export function AtHint({ p }: { p: PeopleAt }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (p.at.kind !== 'to' || p.held) return null;
  const c = p.contactOf(p.at.peer);
  const now = p.matters.find((m) => m.ask_id === p.hung);
  const line = now ? tr('task.people.hungOn', { title: now.title }) : tr('task.people.hungNone');
  const reach = c ? reachOf(c, tr) : null;
  const gray = [styles.hintText, { color: t.textSub }];
  return (
    <View accessibilityLiveRegion="polite" style={styles.hint}>
      {reach ? <Text style={gray}>{reach}</Text> : null}
      <View style={styles.hintRow}>
        <Face c={c} size={18} />
        <Text lineBreakStrategyIOS="standard" style={[gray, { flexShrink: 1 }]}>{tr('task.people.toThem', { name: p.at.name })}</Text>
      </View>
      {p.matters.length ? (
        <MenuButton
          items={[...p.matters.map((m) => ({ id: m.ask_id, title: m.title, on: m.ask_id === p.hung })), { id: NONE, title: tr('task.people.hungNone'), on: p.hung === null }]}
          say={line}
          feel="pick"
          onPick={(id) => p.setHang(id === NONE ? null : id)}
          style={styles.hang}
        >
          <View style={styles.hangRow}>
            <Text numberOfLines={1} style={[gray, { flexShrink: 1 }]}>{line}</Text>
            <Sym name="chevron.down" else="chevronDownSmall" size={10} color={t.textSub} />
          </View>
        </MenuButton>
      ) : null}
    </View>
  );
}
const NONE = '-';

/**
 * The text in the input box. When there are people in the window it always uses this form (the text is given by the part inside, no value), and the name in a sentence sent to a person is colored orange bold; returns null when there is no one, and value is used as before.
 * While pinyin is being composed the text in the box also changes, and switching between two forms in the middle interrupts it, so switch only while the box is empty (peopleAt.ts inkedNow).
 */
export function atInk(draft: string, p: PeopleAt, color: string): React.ReactNode {
  if (!p.inked) return null;
  if (p.at.kind !== 'to' || p.held) return <Text>{draft}</Text>;
  const i = draft.length - draft.trimStart().length;
  const end = i + 1 + p.at.name.length;
  return (
    <Text>
      {draft.slice(0, i)}
      <Text style={{ color, fontWeight: '600' }}>{draft.slice(i, end)}</Text>
      {draft.slice(end)}
    </Text>
  );
}

/**
 * The color of the text in the input box. After the name was colored orange the box was emptied (sent, or all deleted), and the system still remembers the orange bold from the start of the previous sentence, so the next sentence typed carries it
 * (while composing pinyin it stays orange and only turns back once the characters are chosen, seen typing for real in the simulator). It is only forgotten when the text's default look changes: so when empty, nudge the color by a tiny amount, unnoticeable.
 */
export function useFreshInk(draft: string, inked: boolean, color: string): string {
  const was = useRef(false);
  const [flip, setFlip] = useState(false);
  const full = !!draft;
  useEffect(() => {
    if (was.current && !full && inked) setFlip((x) => !x);
    was.current = full;
  }, [full, inked]);
  return flip ? nudge(color) : color;
}

const styles = StyleSheet.create({
  list: { borderRadius: 24, borderCurve: 'continuous', overflow: 'hidden', marginBottom: 8 },
  head: { fontSize: 14, lineHeight: 20, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 4 },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 14, paddingRight: 16, paddingVertical: 6 },
  hint: { paddingHorizontal: 12, paddingBottom: 8 },
  held: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  hintRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  hintText: { fontSize: 14, lineHeight: 20 },
  // It looks like a line of small text, but the tappable area is 44 high; the extra above and below overlaps the whitespace
  hang: { alignSelf: 'flex-start', maxWidth: '100%', marginTop: -10, marginBottom: -12 },
  hangRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 25, paddingRight: 12 },
});
