// A home contact card tapped 'Later': moves into the 'Handle later' group (same as the home window cards).
// Kept only on this phone (window cards are kept on the computer side, and the computer is not always there for a contact's thing). What is kept is 'which card, which round' (round in askCards):
// if the other side sends a new round (a new question, delivered once more), round changes and it returns to 'Needs you'; if the computer merely resends a step, round does not change and it does not jump back.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

const KEY = 'couchship.home.askLater';
const MAX = 200;
let later = new Map<string, string>();
let rev = 0;
const ls = new Set<() => void>();
const bump = () => ((rev += 1), ls.forEach((l) => l()));

void AsyncStorage.getItem(KEY)
  .then((s) => {
    const kept = s ? (JSON.parse(s) as unknown) : null;
    if (!kept || typeof kept !== 'object') return;
    for (const [k, v] of Object.entries(kept as Record<string, unknown>)) if (typeof v === 'string' && !later.has(k)) later.set(k, v);
    bump();
  })
  .catch(() => {});

const save = () => void AsyncStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...later].slice(-MAX)))).catch(() => {});

export function setAskLater(card: { id: string; round: string }, on: boolean) {
  if (on) later.set(card.id, card.round);
  else later.delete(card.id);
  save();
  bump();
}
export const isAskLater = (card: { id: string; round: string }) => later.get(card.id) === card.round;
export const useAskLater = () => useSyncExternalStore((l) => (ls.add(l), () => void ls.delete(l)), () => rev);
