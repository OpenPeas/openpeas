// Ignore an item, archive a project (only removed from the list): it leaves the list as soon as tapped, without waiting for the computer to reply;
// once the computer has recorded it, hidden and archived in the ledger are authoritative. If the computer has not caught up within a few seconds (not connected, not delivered), the computer's version wins, so the phone and the computer do not say different things.
import { useSyncExternalStore } from 'react';
import { sync } from '../../sync/store.ts';
import { pcOf } from '../../sync/multi.ts';
import type { Card, Task } from '../../sync/ledger.ts';

const WAIT_MS = 15_000;
type Pending = { on: boolean; at: number };
const tasksPending = new Map<string, Pending>();
const projectsPending = new Map<string, Pending>();
const cardsPending = new Map<string, Pending>();
const listeners = new Set<() => void>();
let ver = 0;
const emit = () => {
  ver += 1;
  listeners.forEach((l) => l());
};

export function useHidePending(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => ver,
  );
}

const mark = (m: Map<string, Pending>, key: string, on: boolean, now: number) => {
  m.set(key, { on, at: now });
  emit();
  // When the time comes and the computer still has not caught up: redraw following the computer
  setTimeout(emit, WAIT_MS + 100);
};

/** Ignore or put back in the list: change on this phone first, then tell the computer. */
export function setHidden(taskQid: string, hidden: boolean, now = Date.now()) {
  mark(tasksPending, taskQid, hidden, now);
  sync.hideTask(taskQid, hidden);
}

// Seen, pinned: like ignore, change on this phone as soon as tapped, then tell the computer
const seenPending = new Map<string, Pending>();
const pinPending = new Map<string, Pending>();

/** Seen: the blue dot for this item "has new result" goes out at once, then tell the computer. */
export function setSeen(taskQid: string, now = Date.now()) {
  mark(seenPending, taskQid, true, now);
  sync.seenTask(taskQid);
}
/** Pin or unpin: same as above. */
export function setPinned(taskQid: string, pinned: boolean, now = Date.now()) {
  mark(pinPending, taskQid, pinned, now);
  sync.pinTask(taskQid, pinned);
}

/** "Later" a card, or put it back in "Waiting for you to decide": same as above. */
export function setLater(cardQid: string, later: boolean, now = Date.now()) {
  mark(cardsPending, cardQid, later, now);
  sync.laterCard(cardQid, later);
}

/** Ignore a card from "Later", or undo: same as above, remove it on the phone first. */
const ignoredPending = new Map<string, Pending>();
export function setIgnored(cardQid: string, ignored: boolean, now = Date.now()) {
  mark(ignoredPending, cardQid, ignored, now);
  sync.ignoreCard(cardQid, ignored);
}

/** Cards used on Home: ones just tapped "Later" or "Ignore" that the computer has not caught up with are counted as just tapped. */
export function withLater(cards: Card[], now = Date.now()): Card[] {
  if (!cardsPending.size && !ignoredPending.size) return cards;
  const pick = (m: Map<string, Pending>, id: string, was: boolean) => {
    const p = m.get(id);
    if (!p) return was;
    if (now - p.at > WAIT_MS) {
      m.delete(id);
      return was;
    }
    return p.on;
  };
  return cards.map((c) => {
    const later = pick(cardsPending, c.id, !!c.later);
    const ignored = pick(ignoredPending, c.id, !!c.ignored);
    return later === !!c.later && ignored === !!c.ignored ? c : { ...c, later, ignored };
  });
}

const projectKey = (pc: string, project: string) => `${pc}\n${project}`;

/** Archive a project or put it back in the list: same as above. */
export function setArchived(pc: string, project: string, archived: boolean, now = Date.now()) {
  mark(projectsPending, projectKey(pc, project), archived, now);
  sync.archiveProject(pc, project, archived);
}

/** Tasks used in the list: ones just tapped that the computer has not caught up with are counted as just tapped. */
export function withPending<T extends Pick<Task, 'id' | 'project' | 'hidden' | 'archived' | 'unseen' | 'pinned'>>(tasks: T[], now = Date.now()): T[] {
  if (!tasksPending.size && !projectsPending.size && !seenPending.size && !pinPending.size) return tasks;
  const pick = (m: Map<string, Pending>, key: string, was: boolean) => {
    const p = m.get(key);
    if (!p) return was;
    if (now - p.at > WAIT_MS) {
      m.delete(key);
      return was;
    }
    return p.on;
  };
  return tasks.map((t) => {
    const hidden = pick(tasksPending, t.id, !!t.hidden);
    const archived = pick(projectsPending, projectKey(pcOf(t.id), t.project), !!t.archived);
    // Seen only puts out the blue dot: the computer later saying it has a new result (finished another round) is a different matter, and once these few seconds pass the computer's version wins
    const unseen = !!t.unseen && !pick(seenPending, t.id, false);
    const pinned = pick(pinPending, t.id, !!t.pinned);
    return hidden === !!t.hidden && archived === !!t.archived && unseen === !!t.unseen && pinned === !!t.pinned ? t : { ...t, hidden, archived, unseen, pinned };
  });
}

/** Which ones the tasks page and Home list: ones in archived projects are not listed (ignored ones are placed separately by tasksModel). */
export const listed = <T extends Pick<Task, 'archived'>>(tasks: T[]): T[] => tasks.filter((t) => !t.archived);
