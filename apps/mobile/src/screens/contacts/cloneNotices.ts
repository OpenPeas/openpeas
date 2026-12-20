// Contacts tab badge and each person's row: besides unread messages, also count the two clone cards that stay off the home page (intros, questions the clone could not answer).
// Cleared once I have seen the chat with that person (screens/home/askSeen.ts), like unread messages.
import { useMemo } from 'react';
import { cloneBox, useCloneRev } from '../../people/cloneApp.ts';
import { contactNotices } from '../../people/cloneCards.ts';
import { listed } from '../../people/clone.ts';
import { usePeople } from '../../people/store.ts';
import { askSeenAt, useAskSeen } from '../home/askSeen.ts';

/** How many per person (only people shown in the contacts list) */
export function useCloneNotices(): Record<string, number> {
  const rev = useCloneRev();
  const seen = useAskSeen();
  const contacts = usePeople((s) => s.data.contacts);
  return useMemo(() => {
    const all = contactNotices(cloneBox(), askSeenAt);
    const shown = new Set(listed(contacts).map((c) => c.account_id));
    return Object.fromEntries(Object.entries(all).filter(([peer]) => shown.has(peer)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, seen, contacts]);
}

/** Total (added to the Contacts tab badge) */
export function useCloneNoticeTotal(): number {
  const m = useCloneNotices();
  return Object.values(m).reduce((n, x) => n + x, 0);
}
