// Used when the text box is cleared on send: right after sending, the system hands back once more the pinyin that was not finished being chosen and the last word waiting for autocorrection,
// so the box is cleared and then refilled with the whole sentence, and tapping again sends twice (seen typing for real on the simulator: "teh" was sent, then a line "...the" came back into the box).
// What the keyboard hands back within those fractions of a second is cleared again. Only keyboard input is handled; text the program itself puts back in the box when not saved or when going back to edit does not go through here.
import { useRef } from 'react';

/** Anything the keyboard hands back within this long after sending belongs to the previous sentence */
export const QUIET_MS = 400;
/** A single character does not count: a fast typist may already be typing the first character of the next sentence */
export const isLeftover = (text: string, now: number, sentAt: number): boolean => text.length > 1 && now - sentAt < QUIET_MS;

/** typed goes on onChangeText; call sent after sending and clearing */
export function useTyped(set: (text: string) => void): { typed: (text: string) => void; sent: () => void } {
  const sentAt = useRef(-Infinity);
  const last = useRef('');
  const put = useRef(set);
  put.current = set;
  const fns = useRef({
    typed: (text: string) => {
      last.current = text;
      put.current(text);
      // Accept it as is first, then clear: if the box really has text, not accepting it directly would leave the system side unable to clear it
      if (isLeftover(text, Date.now(), sentAt.current)) setTimeout(() => last.current === text && put.current(''), 30);
    },
    sent: () => {
      sentAt.current = Date.now();
    },
  });
  return fns.current;
}
