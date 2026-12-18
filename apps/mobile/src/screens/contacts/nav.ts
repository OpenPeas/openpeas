// How the contacts pages navigate; the hooks left for later packages are all here.
//
// - Tapping a contact row: the page spec says go to 'a chat with one person'. Before the chat page existed it went to this person's profile page;
//   M2   once the 'ContactChat' page is registered, this automatically goes to the chat page, with no need to change the contacts page.
// - The clone awakening state (people/cloneApp.ts, comes from both the server and the computer): the white card 'Let your clone receive for you' at the top of the contacts page watches it;
//     until it is known it is treated as 'unknown' and the card is not shown (do not nag people over something unverified).
import { useCloneLook } from '../../people/cloneApp.ts';
import { usePeople } from '../../people/store.ts';

let chatReady = false;
/** M2 /** Called once when the chat page is registered */
export function registerContactChat() {
  chatReady = true;
}

/** focus/** focus: when entering the chat, stop on this item (from the recap, stop on the card the clone made) */
export function openContact(navigation: { navigate: (name: string, params?: object) => void }, id: string, focus?: string) {
  navigation.navigate(chatReady ? 'ContactChat' : 'ContactProfile', focus ? { id, focus } : { id });
}

/** The card on the contacts page: only shown when it is certain the clone is not yet awakened and was never dismissed (not shown while unknown) */
export function useWakeCard(): boolean {
  const look = useCloneLook();
  const off = usePeople((s) => !!s.data.wakeOff);
  return look === 'asleep' && !off;
}
