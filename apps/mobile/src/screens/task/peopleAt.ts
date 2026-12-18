// Leading @ in a sentence: who it is for, whether to show the name list or send, and where Send takes the sentence. Pure functions, tested in Node (peopleAt.test.ts).
// The name-matching rules live in atLine in people/window.ts, sharing one set of examples with the plugin and the desktop core.
// A sentence has exactly one destination: what goes to the person is never also handed to Claude; if it looks meant for a person but who is unclear, neither side gets it and the text stays in the box, no matter how many times Send is pressed;
// handing it to Claude takes an explicit tap on "Give to Claude".
import { atLine } from '../../people/window.ts';

export type Name = { peer: string; name: string };
export type At =
  /** Not for a person: talk to Claude as usual */
  | { kind: 'none' }
  /** Show the name list: just typed @, name half typed, or two people share a name and one must be picked */
  | { kind: 'pick'; list: Name[] }
  /** Send to that person; list: longer names also match (typing "Li Qin" also lists "Li Qin Ming") */
  | { kind: 'to'; peer: string; name: string; text: string; list: Name[] };

/** Kept with the draft and still there after leaving the page and coming back: who the screen said "send to {name} directly" for, which one was picked from the list, and what text was in the box when held */
export type Mark = { aim?: Name; picked?: string; held?: string };

const started = (draft: string): string | null => {
  const head = draft.trimStart();
  return head[0] === '@' || head[0] === '＠' ? head.slice(1) : null;
};
/** A leading @ was typed at the start of the sentence */
export const hasAt = (draft: string): boolean => started(draft) !== null;
/** The stretch after @ up to whitespace or punctuation */
const word = (draft: string): string => /^[^\s，。：；！？、,:;!?]*/.exec(started(draft) ?? '')![0];
/** It is a file (@src/app.ts, @name.md): treated as plain text as before */
export const isFile = (draft: string): boolean => /[/\\]|\.[A-Za-z0-9]{1,8}$/.test(word(draft));

/**
 * A name that only differs in letter case ("@zhe li") is rewritten to the form in the list: only at the start of the sentence and only when the letters match; the text after it is left alone.
 * Only affects the phone's input box; the plugin and desktop core follow the rules in at-lines.json and match only when every letter is identical.
 */
const fixCase = (draft: string, names: readonly Name[]): string => {
  const rest = started(draft);
  if (rest === null) return draft;
  const hit = [...names].sort((a, b) => b.name.length - a.name.length).find((n) => n.name && rest.slice(0, n.name.length).toLowerCase() === n.name.toLowerCase());
  return hit ? draft.slice(0, draft.length - rest.length) + hit.name + rest.slice(hit.name.length) : draft;
};

/** names: who is in this window now; picked: the one chosen from the list (identifies who when two people share a name) */
export function readAt(said: string, names: readonly Name[], picked?: string): At {
  const draft = fixCase(said, names);
  const rest = started(draft);
  if (rest === null || !names.length) return { kind: 'none' };
  const low = rest.toLowerCase();
  const longer = names.filter((n) => n.name.toLowerCase().startsWith(low) && n.name !== rest);
  const hit = atLine(draft, names.map((n) => n.name));
  if (hit) {
    const who = hit.who.map((i) => names[i]);
    const one = who.length === 1 ? who[0] : who.find((n) => n.peer === picked);
    return one ? { kind: 'to', peer: one.peer, name: one.name, text: hit.text, list: longer } : { kind: 'pick', list: who };
  }
  return longer.length ? { kind: 'pick', list: longer } : { kind: 'none' };
}
/** One was picked from the list: complete a partly typed name; if two people share a name and the name is already complete, leave the text after it alone */
export const fillAt = (draft: string, name: string): string => (atLine(fixCase(draft, [{ peer: '', name }]), [name]) ? fixCase(draft, [{ peer: '', name }]) : `@${name} `);

const flat = (s: string) => s.toLowerCase().replace(/\s+/g, '');
const latin = (c: string | undefined) => !!c && /[a-z0-9]/.test(c);
/** Which contact it looks meant for: name written correctly (sure); also recognized when partly typed, no space after it, or extra characters typed. Returns null when nothing matches */
export function contactLike(said: string, known: readonly Name[]): { who: Name; sure: boolean } | null {
  const draft = fixCase(said, known);
  const hit = atLine(draft, known.map((n) => n.name));
  if (hit) return { who: known[hit.who[0]], sure: true };
  const w = flat(word(draft));
  if (!w) return null;
  const who = known.find((n) => {
    const x = flat(n.name);
    if (!x) return false;
    // English names must break on a word: someone is called Sam, "@sample" is not for him
    return x.startsWith(w) || (w.startsWith(x) && !(latin(x.at(-1)) && latin(w[x.length])));
  });
  return who ? { who, sure: false } : null;
}

/** The kinds of hold that must be explained above the input box */
export type HeldWhy = 'gone' | 'absent' | 'unclear' | 'other' | 'unread';
export type Route =
  | { to: 'claude' }
  | { to: 'person'; peer: string; name: string; text: string }
  /** Do not send yet, just say so: empty = only the name was typed; pick = no one chosen yet; wait = who is in this window is not read yet; opening = the task is not opened yet */
  | { to: 'stop'; why: 'empty' | 'pick' | 'wait' | 'opening' }
  /**
   * Neither side gets it, and it stays unsent as long as the text is unchanged: gone = he is no longer in this window; absent = a contact not added to this window; unclear = the name is not exact;
   * other = the same name now belongs to a different person; unread = the name list failed to read
   */
  | { to: 'held'; why: HeldWhy; name: string };

/** Who is in this window: wait = still reading; ready = read; broken = cannot be read, stop waiting */
export type Roster = 'wait' | 'ready' | 'broken';
/**
 * Whether to wait: an empty contact list (a user with no contacts) lets it through immediately; a failed read or a long wait also lets it through, so it never stays stuck.
 * loaded: whether contacts have been read; book: the window's own list
 */
export function rosterOf(o: { loaded: boolean; contacts: number; book: 'none' | 'reading' | 'ready' | 'failed'; late: boolean }): Roster {
  if (o.loaded && (!o.contacts || o.book === 'ready')) return 'ready';
  return o.late || (o.loaded && o.book === 'failed') ? 'broken' : 'wait';
}

/** Send was pressed, where this sentence goes. known: all my contacts, null if not read yet. The same text and the same list give the same answer however many times it is pressed */
export function routeSay(draft: string, o: { names: readonly Name[]; roster: Roster; known: readonly Name[] | null; mark?: Mark; opening?: boolean; files?: boolean }): Route {
  if (!hasAt(draft) || isFile(draft)) return { to: 'claude' };
  const aim = o.mark?.aim;
  if (o.roster === 'wait') return aim || !o.known || contactLike(draft, o.known) ? { to: 'stop', why: 'wait' } : { to: 'claude' };
  const at = readAt(draft, o.names, o.mark?.picked);
  if (at.kind === 'pick') return { to: 'stop', why: 'pick' };
  if (at.kind === 'to') {
    // The screen shows a different person with the same name: tap to say who, then send
    if (aim && aim.name === at.name && aim.peer !== at.peer && o.mark?.picked !== at.peer) return { to: 'held', why: 'other', name: at.name };
    if (o.opening) return { to: 'stop', why: 'opening' };
    if (!at.text && !o.files) return { to: 'stop', why: 'empty' };
    return { to: 'person', peer: at.peer, name: at.name, text: at.text };
  }
  const like = contactLike(draft, o.known ?? []);
  if (o.roster === 'broken' && (aim || like)) return { to: 'held', why: 'unread', name: (aim ?? like!.who).name };
  if (aim) return { to: 'held', why: o.names.some((n) => n.peer === aim.peer) ? 'unclear' : 'gone', name: aim.name };
  return like ? { to: 'held', why: like.sure ? 'absent' : 'unclear', name: like.who.name } : { to: 'claude' };
}

/** When the text or the list changes, the remembered items follow: remember who the screen says it is sent to; forget on deleting @, re-picking a person, or turning it into a file */
export function nextMark(mark: Mark, draft: string, at: At): Mark {
  if (!hasAt(draft)) return mark.aim || mark.picked || mark.held ? {} : mark;
  if (at.kind === 'to') {
    const { aim } = mark;
    // The same name now belongs to a different person (he was removed, and one with the same name came): do not quietly switch to the newcomer, wait for his tap
    if (aim?.peer === at.peer || (aim?.name === at.name && mark.picked !== at.peer)) return mark;
    return { ...mark, aim: { peer: at.peer, name: at.name } };
  }
  return (at.kind === 'pick' || isFile(draft)) && mark.aim ? { ...mark, aim: undefined } : mark;
}

/**
 * Which way the input box is written: inked = the name is colored on its own and the text is given by the part inside; otherwise one plain run of text. Switching back and forth interrupts pinyin being composed,
 * so switch only while the box is empty: with people in the window always use the colored form, with none always use the plain one.
 */
export const inkedNow = (was: boolean | null, o: { empty: boolean; people: boolean }): boolean => (was === null || o.empty ? o.people : was);

/** Change the last digit of the color: unnoticeable, yet the system treats it as a different one (peopleWriter.tsx useFreshInk). Anything not #RRGGBB is returned as is */
export const nudge = (color: string): string => (/^#[0-9a-f]{6}$/i.test(color) ? color.slice(0, 6) + (parseInt(color[6], 16) ^ 1).toString(16) : color);
