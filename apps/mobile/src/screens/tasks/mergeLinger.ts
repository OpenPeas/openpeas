// After "Merge" is tapped: at the moment the merge finishes the item is gone from "Waiting for you to merge", leaving no time to say "Merged into main".
// Remember each item that was tapped; once merged (no longer in the list) keep it another second and a half to write "Merged into {main}", then fold it away smoothly. Until the merge succeeds the row is not folded.
import type { StuckCard } from './model.ts';

const LINGER_MS = 1500;
const pressed = new Map<string, { c: StuckCard; goneAt?: number }>();

/** Merge tapped: remember this row */
export function notePressed(c: StuckCard): void {
  pressed.set(c.id, { c });
}

/** Items no longer in the list but still being kept a bit longer (merged); ones past a second and a half are dropped. nowIds is what is still in the list at this moment */
export function lingering(nowIds: Set<string>, now: number): StuckCard[] {
  const out: StuckCard[] = [];
  for (const [id, x] of pressed) {
    if (nowIds.has(id)) continue;
    x.goneAt ??= now;
    if (now - x.goneAt < LINGER_MS) out.push(x.c);
    else pressed.delete(id);
  }
  return out;
}

/** Whether this item has merged and is being kept a bit longer */
export function isMerged(id: string): boolean {
  return pressed.get(id)?.goneAt !== undefined;
}

/** The next time a redraw is needed (the moment the earliest item should fold away); null if none */
export function nextLingerEnd(): number | null {
  let min: number | null = null;
  for (const x of pressed.values()) if (x.goneAt !== undefined) min = Math.min(min ?? Infinity, x.goneAt + LINGER_MS);
  return min;
}
