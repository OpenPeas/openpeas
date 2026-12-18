// The contact cards the home page needs: derived from local things, drafts, add-contact requests and unread messages (askCards.ts), split into 'Needs you' and 'Handle later'.
// Things from others (messages, requests, hand-offs to me, deliveries to me, files...) are one card per person, at most three people, and seen or replied both close them; things on my side where my clone waits for my tap stay one card per thing.
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { askBook, askBoxRow, draftBoxRow, useAsks, viewOpts } from '../../people/ask/app.ts';
import { lastLineText, nameOf, requestFace, requestName } from '../../people/model.ts';
import { usePeople } from '../../people/store.ts';
import { useCloneRev, cloneBox, cloneLook } from '../../people/cloneApp.ts';
import { cloneCards, SELF } from '../../people/cloneCards.ts';
import { homeAsks, splitHome, tierOf, type HomeAsk } from './askCards.ts';
import { isAskLater, useAskLater } from './askLater.ts';
import { askSeenAt, useAskSeen } from './askSeen.ts';
import { startAskNotify } from './askNotify.ts';

/** The person a card needs: avatar, name */
export type Who = { name: string; /** Which letter goes on the avatar when there is no photo: from their own name, not the nickname I gave (same as the contact list) */ face?: string | null; email?: string | null; photo?: string | null; uri?: string | null };

/** now/** now: what is shown under 'Needs you' (from others one card per person, at most PEOPLE_MAX people; on my side one card per thing);
 * more * more: how many items and how many people altogether do not fit (the home page says 'N more new messages', tapping goes to contacts) */
export function useHomeAsks(now: number): { now: HomeAsk[]; later: HomeAsk[]; more: { items: number; people: number }; who: (account: string) => Who } {
  const { t: tr } = useTranslation();
  const rev = useAsks();
  const laterRev = useAskLater();
  const seenRev = useAskSeen();
  const cloneRev = useCloneRev();
  const me = usePeople((s) => s.data.me);
  const email = usePeople((s) => s.email);
  const contacts = usePeople((s) => s.data.contacts);
  const requests = usePeople((s) => s.data.requests);
  // clear the finished ones in the notification centre: starts as soon as the home page mounts (only once)
  useEffect(startAskNotify, []);
  return useMemo(() => {
    const who = (account: string): Who => {
      if (account === SELF) return { name: tr('contactChat.yourClone'), face: me?.name, email, photo: me?.avatar };
      const c = contacts.find((x) => x.account_id === account);
      if (c) return { name: nameOf(c), face: c.name || c.publicName, email: c.email, photo: c.avatar, uri: c.publicAvatarUrl };
      const q = requests.find((x) => x.from_account === account);
      return q ? { name: requestName(q), email: q.from_email, photo: requestFace(q)?.photo, uri: q.public_profile?.avatar_url } : { name: '' };
    };
    const book = askBook();
    // whether a card shows and what it says follow the row of the box at the top of the chat (the same judgement)
    const vo = viewOpts(now);
    const all = homeAsks({ asks: book ? [...book.asks.values()] : [], drafts: book ? [...book.drafts.values()] : [], requests, nameOf: (a) => who(a).name, tierOf: (a) => tierOf(contacts, a, cloneLook()), clone: cloneCards(cloneBox(), { nameOf: (a) => who(a).name || tr('ask.someone'), tr }), now, tr, rowOf: (r) => askBoxRow(r, vo), draftRowOf: (d) => draftBoxRow(d, vo) });
    // from others: one card per person (their unread messages + things from them that arrived after I saw the chat); an add-contact request also counts as one person
    const said = contacts.filter((c) => (c.unread ?? 0) > 0).map((c) => ({ peer: c.account_id, unread: c.unread ?? 0, text: lastLineText(c, tr).text, at: c.lastAt ?? c.since_ms }));
    return { ...splitHome(all, said, askSeenAt, isAskLater, tr), who };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, laterRev, seenRev, cloneRev, me, email, contacts, requests, now, tr]);
}

/** How many contact cards are under 'Needs you' on the home page (the badge on the home tab adds it; ones under Handle later do not count). A small piece that draws nothing:
 * it recomputes by itself when contacts or a thing change, and if the count did not change the whole tab bar is not redrawn */
export function AskCounter({ onCount }: { onCount: (n: number) => void }) {
  // the people who do not fit and are written in 'N more new messages' are counted too
  const a = useHomeAsks(Math.floor(Date.now() / 60_000) * 60_000);
  const n = a.now.length + a.more.people;
  useEffect(() => onCount(n), [n, onCount]);
  return null;
}
