// "Getting started steps": a small checklist on Home right after install; tick a step as it's done, and once all are done it never shows again.
// PC connected, a task started, and daily suggestions on can be read from the ledger and suggestions; "answered an allow prompt once on the phone" is recorded by the phone itself. When all are done a flag is recorded and it is no longer computed.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

const ANSWERED = 'cs.first.answered';
const DONE = 'cs.first.done';
let answered: boolean | null = null;
let done: boolean | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

async function load(): Promise<void> {
  if (answered !== null && done !== null) return;
  const [a, d] = await Promise.all([AsyncStorage.getItem(ANSWERED).catch(() => null), AsyncStorage.getItem(DONE).catch(() => null)]);
  answered = a === '1';
  done = d === '1';
  emit();
}

/** Answered once on the phone (allow, an option, or a self-written answer all count) */
export function noteAnswered(): void {
  if (answered) return;
  answered = true;
  void AsyncStorage.setItem(ANSWERED, '1').catch(() => {});
  emit();
}

export type Step = { key: 'pc' | 'task' | 'answer' | 'daily'; done: boolean };

/** How far along these steps are: at the moment all are done a flag is recorded and null is returned (the checklist no longer shows) */
export function useFirstSteps(have: { pc: boolean; task: boolean; daily: boolean }): Step[] | null {
  const [, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((x) => x + 1);
    listeners.add(l);
    void load();
    return () => void listeners.delete(l);
  }, []);
  if (done === null || answered === null) return null;
  if (done) return null;
  const steps: Step[] = [
    { key: 'pc', done: have.pc },
    { key: 'task', done: have.task },
    { key: 'answer', done: answered },
    { key: 'daily', done: have.daily },
  ];
  if (steps.every((s) => s.done)) {
    done = true;
    void AsyncStorage.setItem(DONE, '1').catch(() => {});
    return null;
  }
  return steps;
}
