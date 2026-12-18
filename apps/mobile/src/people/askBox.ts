// The box at the top of the chat page: matters with this person that are not finished. The data and where a tap goes wait for delegation (M3) to be connected;
// only the interface and ordering are fixed here: M3 calls setChatAsksSource with each person's rows (row text is written by M3 per the table in 2.2), asksChanged to notify a re-read,
// and setOpenAsk to tell the chat page which page a tapped row opens. Until connected there are no rows and the whole box does not appear. Pure logic, testable in Node.

export type AskBoxRow = {
  ask_id: string;
  /** First line, small text: project · who delegated to whom / deadline */
  line1: string;
  /** Second line, bold: the matter name (when the clone is looking, the sentence I said) */
  title: string;
  /** Third line: where it is now */
  line3?: string;
  /** Needs my decision: turns orange, has a solid orange button, sorted first */
  urgent: boolean;
  /** Text on the orange button (answer, look, accept, reply, choose) */
  button?: string;
  /** Progress ring: how many items done / total; not given if work has not started */
  progress?: { done: number; total: number };
  /** Finished: a green check before the third line, not shown again once seen */
  done?: boolean;
  /** The clone is looking at the project: grey spinner */
  spinning?: boolean;
  /** When there was last activity (for sorting) */
  at: number;
};

export const BOX_MAX = 1;

/** Rows waiting on me go on top, the rest by latest activity; when not expanded only the most important row is shown (three rows took up almost half the screen), more are written as "N more"; waiting: how many of the collapsed ones are waiting on me */
export function boxRows(rows: AskBoxRow[], expanded: boolean): { shown: AskBoxRow[]; more: number; waiting: number } {
  const sorted = [...rows].sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.at - a.at);
  if (expanded || sorted.length <= BOX_MAX) return { shown: sorted, more: 0, waiting: 0 };
  return { shown: sorted.slice(0, BOX_MAX), more: sorted.length - BOX_MAX, waiting: sorted.slice(BOX_MAX).filter((r) => r.urgent).length };
}

let source: (peer: string) => AskBoxRow[] = () => [];
const ls = new Set<() => void>();
export function setChatAsksSource(f: (peer: string) => AskBoxRow[]) {
  source = f;
  asksChanged();
}
export function asksChanged() {
  ls.forEach((l) => l());
}
export function onAsksChanged(l: () => void): () => void {
  ls.add(l);
  return () => void ls.delete(l);
}
export const chatAsks = (peer: string): AskBoxRow[] => {
  try {
    return source(peer);
  } catch {
    return [];
  }
};

/** What a matter is called (for the small mainline source text); connected by M3 */
let titleOf: (askId: string) => string | null = () => null;
export function setAskTitleSource(f: (askId: string) => string | null) {
  titleOf = f;
  asksChanged();
}
export const askTitle = (askId: string) => titleOf(askId);

type Nav = { navigate: (name: string, params?: object) => void };
/** Where tapping a row in the top box, the small source text, or "+ > delegate a matter" goes: connected by M3 (ask-detail / ask-incoming / ask-entrust); until connected, taps do nothing */
let openAskImpl: ((nav: Nav, askId: string, focus: boolean) => void) | null = null;
let entrustImpl: ((nav: Nav, peer: string) => void) | null = null;
export function setOpenAsk(f: (nav: Nav, askId: string, focus: boolean) => void) {
  openAskImpl = f;
}
export function setEntrust(f: (nav: Nav, peer: string) => void) {
  entrustImpl = f;
}
export const openAsk = (nav: Nav, askId: string, focus = false) => openAskImpl?.(nav, askId, focus);
export const entrust = (nav: Nav, peer: string) => entrustImpl?.(nav, peer);
export const canEntrust = () => entrustImpl !== null;
