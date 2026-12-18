// The app side of people in a window: connects the send/receive core and the local DB (windowBook.ts) and provides a few hooks for the task page. Wiring only; the logic is in window.ts and windowBook.ts, tested under Node.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PeopleCore } from './core.ts';
import type { Db, Q } from './db/db.ts';
import { askBook, useAsks } from './ask/app.ts';
import type { AskRec } from './ask/book.ts';
import { chat, onAnyChat } from './chat.ts';
import type { ChatMsg } from './repo.ts';
import type { ContactView } from './model.ts';
import { syncSnapshot } from '../sync/store.ts';
import { splitQid } from '../sync/multi.ts';
import type { Task } from '../sync/ledger.ts';
import { WindowBook, type Where } from './windowBook.ts';
import type { Scope, Win } from './window.ts';

let book: WindowBook | null = null;
let core: PeopleCore | null = null;
/** Whether the roster was read: none = send/receive core not started yet; failed = the first read failed (it will retry, and becomes ready once read) */
let status: 'none' | 'reading' | 'ready' | 'failed' = 'none';
let rev = 0;
const ls = new Set<() => void>();
const bump = () => {
  rev += 1;
  ls.forEach((l) => l());
};

export function attachWindows(o: { core: PeopleCore; db: Db; me: string } | null): void {
  core = o?.core ?? null;
  if (!o) {
    book = null;
    status = 'none';
    return bump();
  }
  status = 'reading';
  const b: WindowBook = new WindowBook({ db: o.db, me: o.me, post: (p, q) => o.core.postPeople(p, q), changed: () => book === b && ((status = 'ready'), bump()) });
  book = b;
  // Cannot read: read again after a while. While reading, a leading @ is not sent yet; if reading fails, nobody is made to wait forever (screens/task/peopleAt.ts rosterOf)
  const read = (waits: number[]): void =>
    void b.load().catch(() => {
      if (book === b && status === 'reading') ((status = 'failed'), bump());
      if (book === b && waits.length) setTimeout(() => read(waits.slice(1)), waits[0]);
    });
  read([1_000, 3_000, 15_000, 60_000]);
}
/** The send/receive core says the people in a window changed */
export const onTaskPeople = () => void book?.load().catch(() => {});
export const windowBook = () => book;
/** Used when the entrust ledger sends out a task (ask/book.ts addHere) */
export const addHere = (q: Q, task_id: string, project: string | undefined, peer: string) => book?.addWith(q, { task_id, ...(project ? { project } : {}) }, peer) ?? Promise.resolve(null);

const useRev = () => useSyncExternalStore((l) => (ls.add(l), () => void ls.delete(l)), () => rev);

/** This task window: its id on the computer and project name */
export const winOf = (task: Pick<Task, 'id' | 'project'>): Win => ({ task_id: splitQid(task.id).id, ...(task.project ? { project: task.project } : {}) });
/** The whole project: carries which project on which computer I tapped (without the prefix the phone adds); if it cannot be identified on that computer it is omitted (dispatched work will stop and ask where to open) */
export function projectWhere(task: Pick<Task, 'id' | 'project'>, projects: readonly { id: string; name: string }[]): Where {
  const pc = splitQid(task.id).pc;
  const mine = projects.filter((p) => p.name === task.project && splitQid(p.id).pc === pc);
  const id = mine.length === 1 ? splitQid(mine[0].id).id : '';
  // When an old computer gives no project list, the id was substituted by the phone from the name; it is not the computer id
  return { scope: 'project', project: task.project, ...(pc && id && id !== task.project ? { project_id: id, device_id: pc } : {}) };
}

export type Here = { contact: ContactView; scope: Scope };
/** Who is in this window now (those no longer contacts are not listed). book: whether the roster has been read */
export function useHere(win: Win, contacts: readonly ContactView[]): { book: typeof status; here: Here[] } {
  const n = useRev();
  return useMemo(() => {
    const b = book;
    if (!b?.ready) return { book: status, here: [] };
    const by = new Map(contacts.filter((c) => !c.webOnly).map((c) => [c.account_id, c]));
    return { book: 'ready', here: b.people(win).flatMap((p) => (by.has(p.peer) ? [{ contact: by.get(p.peer)!, scope: p.scope }] : [])) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, contacts, win.task_id, win.project]);
}

/** The window a task has on my side (protocol-people 6.1 item 4) */
export const askWindow = (r: Pick<AskRec, 'mine' | 'self'>): string | undefined => (r.mine ? r.self.origin_task_id : r.self.task_id);
const projectOfTask = (id: string) => syncSnapshot().ledger?.tasks.find((t) => splitQid(t.id).id === id)?.project;

/** What the people placed in this window conversation said. on: read only when there are contacts (users without contacts do nothing) */
export function useWindowTalk(win: Win, on: boolean): ChatMsg[] {
  const n = useRev();
  const a = useAsks();
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const turn = useRef(0);
  useEffect(() => {
    if (!on || !win.task_id) return setMsgs((x) => (x.length ? [] : x));
    let live = true;
    const read = () => {
      const b = book;
      if (!b?.ready) return;
      // The earlier read returns later: the old copy does not overwrite the new one
      const my = ++turn.current;
      const asks = [...(askBook()?.asks.values() ?? [])].map((r) => ({ ask_id: r.ask_id, window: askWindow(r) }));
      void b.talk(win, asks, projectOfTask).then((x) => live && my === turn.current && setMsgs(x), () => {});
    };
    read();
    const off = onAnyChat(read);
    return () => {
      live = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, win.task_id, win.project, n, a]);
  return msgs;
}

/**
 * A message said in the window is sent to him personally: written to the device first (there at once), delivery happens in the background; returns false if it was not saved.
 * Source: if attached to a task, that task, otherwise the project name; which window it was said in goes only to my own devices.
 */
export async function sayHere(win: Win, peer: string, x: { text: string; ask_id?: string }): Promise<boolean> {
  if (!core) return false;
  try {
    await core.say(peer, { text: x.text, ...extra(win, x.ask_id) });
    return true;
  } catch {
    return false;
  }
}
const extra = (win: Win, ask_id?: string) => ({ context: { ...(ask_id ? { ask_id } : {}), ...(win.project ? { project_name: win.project } : {}) }, window: { task_id: win.task_id } });
/** Images and files take the same path: shown as uploading first, then sent to him personally once uploaded, not via the computer */
export const sendFilesHere = (win: Win, peer: string, files: Parameters<typeof chat.sendFiles>[1], ask_id?: string) => chat.sendFiles(peer, files, extra(win, ask_id));

/** All his unseen messages were seen in this window: counts as seen, and the count on the contacts side clears too (seen in one place, changes in the other) */
export async function unreadAllHere(peer: string, unread: number, shown: readonly ChatMsg[]): Promise<string | null> {
  if (!core || unread < 1) return null;
  const last = (await core.messages(peer, 200).catch(() => [])).filter((m) => m.dir === 'in').slice(-unread);
  const here = new Set(shown.map((m) => m.msg_id));
  return last.length === unread && last.every((m) => here.has(m.msg_id)) ? last[last.length - 1].msg_id : null;
}
