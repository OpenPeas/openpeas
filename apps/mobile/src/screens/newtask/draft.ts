// Half-written text for a new task (no more "Cancel" or "Discard?"): kept when leaving the page or closing the app, continued next time; cleared once sent.
// Ones arriving from Today's "Start" are not recorded here, the suggestion is already on the Today page.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Picked } from '../../sync/upload.ts';

export type Draft = { text: string; projectId?: string; files: Picked[] };
const KEY = 'couchship.newtask.draft';
let kept: Draft | null = null;

/** Read as soon as the app starts, so it is ready by the time someone taps New task. */
void AsyncStorage.getItem(KEY)
  .then((s) => {
    if (kept || !s) return;
    const v = JSON.parse(s);
    if (typeof v?.text === 'string' && v.text) kept = { text: v.text, projectId: typeof v.projectId === 'string' ? v.projectId : undefined, files: [] };
  })
  .catch(() => {});

export const keptDraft = () => kept;

/** Chosen images and files are only kept for this app run (they are temporary files from the system and may be gone after a restart). */
export function keepDraft(d: Draft | null) {
  const next = d && (d.text || d.files.length) ? d : null;
  if (!next && !kept) return;
  kept = next;
  const p = next?.text ? AsyncStorage.setItem(KEY, JSON.stringify({ text: next.text, projectId: next.projectId })) : AsyncStorage.removeItem(KEY);
  void p.catch(() => {});
}
