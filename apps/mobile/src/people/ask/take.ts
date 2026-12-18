// Receiving side: how to read the self.ask.take the computer sends, when my tap counts as answered, what the ask.run sent to the computer looks like,
// and whether a tap that was recorded but not sent should still be sent. Pure functions, tested in Node (take.test.ts).
// Fields follow protocol-people.md section 6 and the agreed conventions (the key points are copied at the end of types.ts).
import type { AskSelf, TakeMsg, TakeTap, TakeWhat } from './types.ts';
import type { Folded } from './fold.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const objs = (v: unknown): Record<string, any>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/** self.ask.take -> TakeMsg; ones without a step are not recognised */
export function readTake(p: Record<string, unknown>, at: number): TakeMsg | null {
  const step = str(p.step);
  if (!step) return null;
  const t: TakeMsg = { step, read_version: typeof p.read_version === 'number' ? p.read_version : 0, at };
  if (str(p.project)) {
    t.project = str(p.project);
    t.project_sure = p.project_sure === true;
  }
  const projects = objs(p.projects).filter((x) => str(x.name)).map((x) => ({ name: String(x.name), device_id: String(x.device_id ?? ''), ...(str(x.id) ? { id: str(x.id) } : {}), ...(str(x.folder) ? { folder: str(x.folder) } : {}) }));
  if (projects.length) t.projects = projects;
  const mm = objs(p.mismatches).filter((x) => str(x.theirs) || str(x.question)).map((x) => ({ theirs: String(x.theirs ?? ''), ...(str(x.item_id) ? { item_id: x.item_id } : {}), ...(str(x.mine) ? { mine: x.mine } : {}), ...(str(x.question) ? { question: x.question } : {}) }));
  if (mm.length) t.mismatches = mm;
  // text is null = still being drafted; a question (about=question) carries question_id
  const w = p.words as Record<string, unknown> | undefined;
  if (w && typeof w === 'object' && str(w.about)) t.words = { about: String(w.about), ...(typeof w.text === 'string' ? { text: w.text } : {}), ...(str(w.question_id) ? { question_id: str(w.question_id) } : {}) };
  // The text drafted while a question is waiting (words stays the question)
  const dr = p.drafted as Record<string, unknown> | undefined;
  if (dr && typeof dr === 'object' && str(dr.about)) t.drafted = { about: String(dr.about), ...(typeof dr.text === 'string' ? { text: dr.text } : {}) };
  const d = p.delivery as Record<string, unknown> | undefined;
  if (d && typeof d === 'object' && Array.isArray(d.items))
    t.delivery = { items: objs(d.items), ...(str(d.delivery_id) ? { delivery_id: str(d.delivery_id) } : {}), ...(str(d.summary) ? { summary: String(d.summary) } : {}), ...(Array.isArray(d.decisions) ? { decisions: objs(d.decisions) } : {}) };
  const checks = objs(p.checks).filter((x) => str(x.item_id)).map((x) => ({ item_id: String(x.item_id), verdict: String(x.verdict ?? ''), ...(str(x.note) ? { note: String(x.note) } : {}) }));
  if (checks.length) t.checks = checks;
  if (str(p.held)) t.held = str(p.held);
  const heldAt = objs(p.held_at).filter((x) => str(x.where)).map((x) => ({ where: String(x.where), ...(str(x.item_id) ? { item_id: str(x.item_id) } : {}), ...(str(x.name) ? { name: str(x.name) } : {}) }));
  if (heldAt.length) t.held_at = heldAt;
  const r = p.rework as Record<string, unknown> | undefined;
  if (r && typeof r === 'object' && str(r.kind)) t.rework = { kind: String(r.kind), items: strs(r.items) };
  if (p.untapped === true) t.untapped = true;
  if (p.answered === true) t.answered = true;
  if (str(p.answer_msg_id)) t.answer_msg_id = str(p.answer_msg_id);
  if (str(p.error)) t.error = str(p.error);
  if (str(p.why)) t.why = str(p.why);
  if (str(p.note)) t.note = str(p.note);
  return t;
}

/** The kind of words (about) the computer drafted for me in this update: in words, or in drafted while a question is waiting. null if none; no text = still being drafted */
export function wordsIn(t: TakeMsg | undefined, about: string): { text?: string } | null {
  if (t?.words?.about === about) return t.words;
  if (t?.drafted?.about === about) return t.drafted;
  return null;
}

/** This computer update arrived after my tap (phone time is not compared with server time: the time of the update at tap is recorded, and anything newer counts) */
export const takeAfter = (t: TakeMsg | undefined, tap: TakeTap | undefined): boolean => !!t && (!tap || t.at > tap.base);

const BEFORE_TAKE = ['new', 'reading', 'read_failed', 'asking', 'ask_held', 'wait_accept', 'wait_project', 'discussing', 'discuss', 'discussed', 'answered'];

/** The computer has moved on past my tap: the tap no longer needs to stay pending */
export function tapAnswered(tap: TakeTap, t: TakeMsg): boolean {
  if (!takeAfter(t, tap)) return false;
  switch (tap.what) {
    case 'discuss':
      return ['discussing', 'discuss', 'discussed', 'answered', 'read_failed', 'paused'].includes(t.step);
    case 'words':
      return !!tap.about && wordsIn(t, tap.about)?.text !== undefined;
    case 'rework':
      return t.step === 'reworking' || t.step === 'wait_deliver' || t.step === 'checking' || t.step === 'paused';
    case 'stop_rework':
      return t.step !== 'reworking';
    case 'put_off':
    case 'start_in':
      return t.step !== 'wait_project';
    case 'send_question':
    case 'drop_question':
      return t.words?.about !== 'question' || (!!tap.question_id && t.words.question_id !== tap.question_id);
    case 'deliver':
      return t.step !== 'wait_deliver' || (!!tap.delivery_id && t.delivery?.delivery_id !== tap.delivery_id);
    case 'continue_in_task':
      // After stopping and tapping "keep going", a newer paused update (stopped again) also counts as answered
      return t.step !== 'answered' && !t.answered;
    case 'sent':
      return t.step === 'discussed' || t.step === 'answered' || !BEFORE_TAKE.includes(t.step);
  }
  return false;
}

/** The kinds that carry "which version of the brief I saw" (convention 4) */
const WITH_VERSION: TakeWhat[] = ['deliver', 'rework', 'start_in', 'discuss', 'send_question', 'continue_in_task'];
export const needsVersion = (w: TakeWhat) => WITH_VERSION.includes(w);

/** The ask.run sent to the computer; "sent" is only recorded on the phone, not sent */
export function tapPayload(askId: string, tap: TakeTap): (Record<string, unknown> & { type: string }) | null {
  if (tap.what === 'sent') return null;
  return {
    type: 'ask.run',
    what: tap.what,
    ask_id: askId,
    ...(tap.about ? { about: tap.about } : {}),
    ...(tap.text ? { text: tap.text } : {}),
    ...(tap.project ? { project: tap.project } : {}),
    ...(tap.project_id ? { project_id: tap.project_id } : {}),
    ...(tap.take_mode ? { take_mode: tap.take_mode } : {}),
    ...(tap.question_id ? { question_id: tap.question_id } : {}),
    ...(tap.delivery_id ? { delivery_id: tap.delivery_id } : {}),
    ...(typeof tap.seen_version === 'number' ? { seen_version: tap.seen_version } : {}),
    ...(tap.req ? { req: tap.req } : {}),
  };
}

/** Computer awake and 2 minutes since sending with no reply: the tap is no longer pending, the button comes back, and the line "The computer hasn't replied, tap again" is shown */
export const TAP_WAIT_MS = 120_000;
export const tapStale = (tap: TakeTap | undefined, now: number, pcAwake: boolean): boolean => !!tap && tap.what !== 'sent' && tap.sent && pcAwake && now - tap.at > TAP_WAIT_MS;

/** Whether this reply from the computer answers the tap I have pending (convention 13): with an id, match on the id; without one, match on what; one with a question_id only matches the same "send question" I just tapped */
export function resultFor(tap: TakeTap | undefined, p: Record<string, unknown>): boolean {
  if (!tap || tap.what === 'sent' || str(p.draft_id)) return false;
  // The computer's result carries req_msg_id (the id of that ask.run, which the phone used when sending); the earlier req and req_id are also accepted
  const req = str(p.req_msg_id) ?? str(p.req) ?? str(p.req_id);
  if (req) return req === tap.req;
  if (str(p.what) && p.what !== tap.what) return false;
  const q = str(p.question_id);
  if (q) return (tap.what === 'send_question' || tap.what === 'drop_question') && (!tap.question_id || tap.question_id === q);
  return true;
}

/** A tap recorded earlier but not sent (made while the computer slept): should it still be sent now? Not if the matter has ended, the brief changed version, the thing to hand in changed, or that step has passed */
export function tapStillValid(r: { f: Pick<Folded, 'state' | 'version'>; self: Pick<AskSelf, 'take'> }, tap: TakeTap): boolean {
  const s = r.f.state;
  if (s === 'accepted' || s === 'accepted_partial' || s === 'cancelled' || s === 'declined' || s === 'given_up' || s === 'delivered') return false;
  if (typeof tap.seen_version === 'number' && tap.seen_version !== r.f.version) return false;
  const t = r.self.take;
  if (tap.what === 'deliver' && tap.delivery_id && t?.delivery?.delivery_id !== tap.delivery_id) return false;
  if ((tap.what === 'send_question' || tap.what === 'drop_question') && tap.question_id && t?.words?.question_id !== tap.question_id) return false;
  // Kinds that only exist before acceptance: not sent once work has started
  if ((tap.what === 'discuss' || tap.what === 'put_off') && s === 'working') return false;
  // Kinds that only exist after acceptance: not sent before acceptance
  if ((tap.what === 'deliver' || tap.what === 'rework' || tap.what === 'stop_rework' || tap.what === 'continue_in_task') && s !== 'working') return false;
  return true;
}

/** The computer's ask.run.result (convention 5): done and later keep waiting as before; anything else clears the spinner, returns to the previous screen and writes one line; unrecognised counts as failure */
export type RunOutcome = 'done' | 'later' | 'refused' | 'failed' | 'quota' | 'unsupported';
export const runOutcome = (x: unknown): RunOutcome => (['done', 'later', 'refused', 'failed', 'quota', 'unsupported'].includes(String(x)) ? (x as RunOutcome) : 'failed');
