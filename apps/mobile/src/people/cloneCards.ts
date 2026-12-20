// The clone's cards under "Needs you" on home: ones the clone could not answer, a batch of follow-up questions, intent, a line waiting for my approval, scheduling, quotes.
// One reminder card or one line waiting for my approval -> one card; once handled anywhere (answered in the conversation, tapped on another phone) it can no longer be derived, so the card disappears by itself.
// The line above already says who is asking, so the bold text is what they asked or want, without repeating "{name} asks:". Pure functions, tested in Node.
import type { HomeAsk } from '../screens/home/askCards.ts';
import { shownCard } from './cloneCard.ts';
import { introLines, type Box, type Notice, type Pending } from './clone.ts';
import { isWeb } from './repo.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
/** The batch-of-follow-ups card does not belong to one person: first line says "Your clone", with my own avatar */
export const SELF = 'self';
/** The two kinds that come out of someone's chat with my clone and stay off the home page:
 * the intro the clone wrote up, and a visitor's question the clone could not answer. They only add to the Contacts tab badge and that person's row; I handle them in the chat with that person (the chat already has these cards) */
export const TO_CONTACTS: ReadonlySet<string> = new Set(['intro', 'visitorAsk']);

/** How many of those clone cards each person has on Contacts: only ones that came after I last saw the chat (seenAt) count, so seeing the chat clears them like unread messages */
export function contactNotices(box: Box, seenAt: (peer: string) => number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of cloneCards(box, { nameOf: () => '', tr: (k) => k })) {
    if (!TO_CONTACTS.has(c.kind) || c.peer === SELF || c.since <= seenAt(c.peer)) continue;
    out[c.peer] = (out[c.peer] ?? 0) + 1;
  }
  return out;
}

export function cloneCards(box: Box, o: { nameOf: (peer: string) => string; tr: Tr }): HomeAsk[] {
  const { tr } = o;
  const out: HomeAsk[] = [];
  const base = (id: string, peer: string, since: number) => ({ id: `clone:${id}`, round: id, peer, web: isWeb(peer), since, lines: [] as string[], head: '' });
  // Waiting for my approval: if there is that line, show it as is; the reminder card says what they want ("Wang Yi wants a 20% discount"), used as the bold text
  const told = new Map(Object.values(box.notices).flatMap((n) => (n.pending_id ? [[n.pending_id, n] as const] : [])));
  for (const p of Object.values(box.pendings)) out.push({ ...base(p.id, p.peer, p.at), ...nod(p, told.get(p.id), o) });
  for (const n of Object.values(box.notices)) {
    // Reports need no decision from me and are not on home: ones already received and still stored by older versions are not shown either
    if (n.kind === 'clone_capped' || n.kind === 'clone_report' || (n.pending_id && box.pendings[n.pending_id])) continue;
    const peer = n.peer ?? SELF;
    const name = n.peer ? o.nameOf(n.peer) : '';
    if (n.questions?.length) {
      const qs = n.questions.map((q) => q.text);
      out.push({ ...base(n.id, SELF, n.at), round: n.questions.map((q) => q.question_id).join(), kind: 'fillIn', clone_id: n.id, title: tr('home.ask.fillTitle', { n: qs.length }), need: tr('home.ask.needFill'), gray: qs[0].replace(/^\d+[.、]\s*/, ''), list: qs, go: tr('home.ask.goAnswer') });
    } else if (n.question_id) {
      out.push({ ...base(n.id, peer, n.at), kind: 'visitorAsk', clone_id: n.id, title: n.line || n.title, need: tr('home.ask.needAnswerOne'), gray: tr('home.ask.cloneStuck', { name }), lines: [tr('home.ask.cloneSaidWait', { name })], go: tr('home.ask.goAnswer') });
    } else if (n.kind === 'visitor_intent') {
      const x = n.intro ?? introLines(n.line);
      out.push({
        ...base(n.id, peer, n.at),
        kind: 'intro',
        clone_id: n.id,
        title: x?.about || n.title,
        need: tr('home.ask.needReply'),
        // "Who" mostly starts with their name: the first line already shows the name, so do not write "Lin Xiao contacts you: Lin Xiao, ..."
        gray: x?.who.startsWith(name) ? x.who : tr('home.ask.foundYou', { name, what: x?.who || n.line }),
        lines: x ? [tr('clone.introWho', { v: x.who }), tr('clone.introAbout', { v: x.about }), tr('clone.introWant', { v: x.want })] : [n.line].filter(Boolean),
        go: tr('home.ask.goReply'),
      });
    } else if (n.kind === 'build_more') {
      out.push({ ...base(n.id, peer, n.at), clone_id: n.id, ...oneMore(n, name, tr) });
    } else if (n.pending_id) {
      // The line has not arrived and the reminder card came first: write from the reminder card for now
      out.push({ ...base(n.id, peer, n.at), kind: n.kind === 'quote' ? 'quote' : n.kind === 'confirm_time' ? 'meet' : 'draftSay', clone_id: n.id, title: n.line || n.title, need: needOf(n.kind === 'quote' ? 'quote' : n.kind === 'confirm_time' ? 'time' : 'policy', tr), gray: tr('home.ask.draftFor', { name }), go: tr('home.ask.goSee') });
    } else {
      // A kind this version does not recognize: show what the computer wrote, the only button is "Open"
      out.push({ ...base(n.id, peer, n.at), kind: 'other', clone_id: n.id, title: n.title, need: tr('home.ask.needLook'), gray: n.line, lines: [n.line].filter(Boolean), go: tr('home.ask.goOpen'), ...(n.focus ? { focus: n.focus } : {}) });
    }
  }
  return out;
}
/** Their uses ran out and they want another: bold text is who wants it, below is what they want and why I am asked */
const oneMore = (n: Notice | undefined, name: string, tr: Tr) => ({ kind: 'buildMore' as const, title: tr('home.ask.moreTitle', { name }), need: tr('home.ask.needMore'), gray: n?.line ?? '', lines: n?.line ? [n.line] : [], go: tr('home.ask.goSee') });
const needOf = (reason: string, tr: Tr) => tr(reason === 'time' ? 'home.ask.needTime' : reason === 'quote' ? 'home.ask.needQuote' : 'home.ask.needNod');

function nod(p: Pending, n: Notice | undefined, o: { nameOf: (peer: string) => string; tr: Tr }): Pick<HomeAsk, 'kind' | 'title' | 'need' | 'gray' | 'lines' | 'go'> & { clone_id: string } {
  const { tr } = o;
  const name = o.nameOf(p.peer);
  const go = tr('home.ask.goSee');
  const files = p.files?.length ? [tr('clone.withFiles', { names: p.files.join(' · ') })] : [];
  const note = tr('home.ask.nodNote');
  const x = { clone_id: p.id, go, need: needOf(p.reason, tr) };
  if (p.reason === 'build') return { clone_id: p.id, ...oneMore(n, name, tr) };
  if (p.reason === 'quote') {
    const c = shownCard(p.card);
    return { ...x, kind: 'quote', title: n?.title || tr('home.ask.quoteFor', { name }), gray: c?.kind === 'quote' ? tr('home.ask.quoteSum', { total: c.total }) : tr('home.ask.draftFor', { name }), lines: [...(n?.line ? [n.line] : []), ...files, note] };
  }
  if (p.reason === 'time') return { ...x, kind: 'meet', title: n?.line.replace(/[。.]$/, '') || n?.title || p.text, gray: tr('home.ask.wantsTime', { name }), lines: [tr('clone.saysBack', { text: p.text }), note] };
  return { ...x, kind: 'draftSay', title: p.text || tr('home.ask.draftFor', { name }), gray: tr('home.ask.draftFor', { name }), lines: [...files, note] };
}
