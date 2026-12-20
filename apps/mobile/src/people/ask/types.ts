// The kinds of data a matter needs: the brief, the draft, the few messages between my own devices (self.ask.*), and the one that dispatches work between phone and computer (ask.run).
//
// [The drafting segment between phone and computer: the protocol gave only names, not fields, so they are fixed here; C3b (crates/core/src/ask_send.rs) matches them]
// Phone -> computer `ask.run` (sync channel; only add fields, do not bump the version):
//   what:'draft'  step:'start'   draft_id, to, said, project? (the project id on the computer), project_name?, attachments? (uploaded file references), turn
//                 step:'answer'  draft_id, answers:[{question_id, picks:[option text], text?}], turn   answered, keep writing
//                 step:'skip'    draft_id, turn                                                   "stop answering, let the clone just write"
//                 step:'revise'  draft_id, said, brief (the current one), ask_id? (carried when changing requirements after sending), turn
//                 step:'undo'    draft_id, turn                                                   "never mind the change"
//   what:'check_original'        draft_id, turn        only check the original words once more
//   what:'retry'                 draft_id or ask_id (+ msg_id: the message that could not be read)  "could not read it, tap to retry"
//   what:'look'                  ask_id, question_id   "have your clone look in the project"
//   what:'said'                  ask_id, msg_id, answer:'yes'|'no'   "Are you changing '...'?" tapped yes / no
//   what:'continue_in_task'      ask_id、task_id
// Computer -> my devices `self.ask.draft` (mailbox): besides the draft_id, to, brief, mismatches in the samples, add
//   stage: looking|asking|writing|ready|revising|sent|dropped (absent = ready), turn (copied from the phone's message; an old round does not overwrite a new one),
//   questions:[{question_id, text, options:[{label, description?}], multi?, about?}], split? (suggested split into several matters),
//   changes:[{item_id? | field?, from, to}] (which places this round of revising changed), said?, project?, ask_id?,
//   revise_of?:{ask_id, version} (a draft changing requirements after sending: which matter, based on which version; carrying it records a new version instead of opening a new matter)
//   Those with stage sent / dropped are sent by the phone: another device discards this draft.
// The matter id is derived from the draft id (drafts.ts askIdOf): even if two phones both tap send and the app is killed halfway, there is only one matter.
// Sending the same ask.run again uses the same message id (the computer recognises it by id and does not redo it).
import type { FileRef } from '../repo.ts';
import type { Item } from './fold.ts';

/** The brief. Empty fields are not carried */
/** A question of theirs my clone put to me instead (self.ask.ask_me): plain words, why it matters, answers to tap, the recommended first */
export type AskMe = { text: string; why?: string; options: { label: string; description?: string }[] };

export type Brief = {
  title: string;
  one_line: string;
  estimate?: string;
  due_at?: string;
  decider?: 'sender' | 'taker';
  want: string;
  why?: string;
  know_first?: string;
  items: Item[];
  fixed?: string[];
  your_choices?: string[];
  open?: string[];
  unsure?: string[];
  careful?: string;
  attachments?: FileRef[];
  project_hint?: string;
  origin_said?: string;
};
/** Fields that can be changed after sending (matter name, decider, original words, attachments, project do not change, one copy with the computer core REVISABLE) */
export const REVISABLE = ['one_line', 'estimate', 'due_at', 'want', 'why', 'know_first', 'fixed', 'your_choices', 'open', 'unsure', 'careful'] as const;

export type MismatchKind = 'made_required' | 'missing_limit' | 'invented';
export type Mismatch = { item_id?: string; field?: string; text: string; kind: MismatchKind | string; /** Which sentence of my original words was missed */ quote?: string };
export type DraftQuestion = { question_id: string; text: string; options: { label: string; description?: string }[]; multi?: boolean; about?: string };
export type DraftAnswer = { question_id: string; picks: string[]; text?: string };
export type Change = { item_id?: string; field?: string; from: string | null; to: string | null };

/** Where the draft has got to: clone looking -> waiting for my answer -> clone writing -> written, waiting for me to send <-> clone revising -> sent / dropped */
/**
 * The page for writing a delegation: what the clone does step by step, following Claude's steps in the task conversation.
 * read / search / web are what was looked at (folded into "looked at 12 files >"), say is a passage the clone said; at is the computer's time (ISO).
 */
export type DraftStep = { kind: 'read' | 'search' | 'web' | 'say'; at: string; file?: string; what?: string; text?: string };
/** A sentence I add in the writing box while it writes (the clone uses it as it goes on) */
export type DraftAside = { text: string; at: number };
/** A question I answered: what was asked, what I chose (collapsed on this page into "you answered N questions >", tap to view) */
export type DraftQA = { text: string; picks: string[]; own?: string; /** When it was answered (the same round is collapsed into one line) */ at?: number };

export type DraftStage = 'looking' | 'asking' | 'writing' | 'ready' | 'revising' | 'sent' | 'dropped';

/** The background clone has a problem (self.ask.ai, ask.run.result): not counted as needing my decision. refused: the computer says it cannot do it now. refused and failed carrying card_text are written as the original words it gave */
export type Trouble = { outcome: 'quota' | 'failed' | 'later' | 'unsupported' | 'refused'; card_text?: string; resets_at?: string; at: number };

/** The step dispatched to the computer: ones not yet sent, and ones sent without a reply, are sent again by book.tick, with the id unchanged */
export type Job = { id: string; payload: Record<string, unknown> & { type: string }; at: number; sent: boolean; tries: number };
/** When I change something, the same entry was changed again: what it became (null means removed); by_me is what I changed elsewhere myself */
export type Clash = { item_id?: string; field?: string; now: string | null; by_me?: true };
/** A place that did not match the original words and that I have handled. item: the text of that entry after handling (null if removed); if the text does not change again it is no longer flagged */
export type Settled = { kind: string; text: string; item_id?: string; item: string | null };

export type Draft = {
  draft_id: string;
  /** Whom it is delegated to */
  to: string;
  /** Which computer is writing (pairing id = device id); another phone also sees it */
  pc?: string;
  /** Project: the computer's id and name */
  project?: string;
  project_name?: string;
  /** The sentence I said */
  said: string;
  stage: DraftStage;
  /** Which round: add one each time I dispatch work, the computer copies it back; one that comes back smaller than now is old, discard it */
  turn: number;
  brief?: Brief;
  /** The matter name the clone first made up before it was written */
  early_title?: string;
  questions: DraftQuestion[];
  /** The steps and words the clone has produced up to this point (the computer brings the whole set each time, follow it) */
  steps?: DraftStep[];
  /** What the clone is doing right now ("looking at src/usage/ContactsRow.tsx"); none when stopped waiting for me or when finished */
  doing?: string;
  /** What I added midway */
  asides?: DraftAside[];
  /** Questions answered (each round is appended) */
  qa?: DraftQA[];
  /** How many I answered ("the {N} you ticked") */
  answered: number;
  /** None answered, the clone was told to just write */
  skipped?: boolean;
  split?: number;
  mismatches: Mismatch[];
  /** Which places I have already changed back (indexes into mismatches) */
  fixed: number[];
  /** Revise: the sentence I said, and the copy before the change ("never mind" returns to it) */
  edit?: { said: string; before?: Brief; beforeMismatches?: Mismatch[]; beforeFixed?: number[]; beforeChanges?: Change[] };
  /** Which places this round of revising changed; none if never revised */
  changes?: Change[];
  trouble?: Trouble;
  /** Delegating to a different person: the original matter and the original person; gone says that side's brief was changed (the last version is carried) */
  swap?: { ask_id: string; peer: string; revised: boolean };
  /** When it turned into "take another look": a "send" tapped within one second does not count (a double tap equals not looking) */
  look_ms?: number;
  /** Changing requirements after sending: which matter, based on which version */
  revise_of?: { ask_id: string; version: number };
  /** Only known at the moment of tapping send that the same entry was just changed again: these places need me to look once more */
  clash?: Clash[];
  settled?: Settled[];
  job?: Job;
  /** Sent: which matter it became */
  ask_id?: string;
  /** Written by Claude in the window: the matter card is placed in this task window's conversation (the task id on the computer) */
  origin_task_id?: string;
  /** He is not yet among the "people" of that window: sending adds him (CC-345). The phone works it out from the list itself; use the computer's word when the list is not yet read */
  adds_to_window?: boolean;
  created_ms: number;
  updated_ms: number;
};

/** What I record separately for a matter (not sent to the other side; in self_meta under `ask:{ask_id}`) */
export type AskSelf = {
  /** Which computer has claimed it (self.ask.handover, the one that claimed on my behalf when sending) */
  pc?: string;
  task_id?: string;
  origin_task_id?: string;
  project?: string;
  cost?: { cost_usd: number; tokens?: Record<string, number>; runs?: number; at: number };
  ignored?: boolean;
  /** What the words written in the other side's language by the clone / window mean in my language (original -> meaning, self.ask.gloss); none if both sides share a language */
  gloss?: Record<string, string>;
  /** My clone checked the delivery item by item. rounds, decisions, delivery_event_id were added in M3c (carried by C3b's self.ask.check: how many times this entry failed to match, what was left for me to decide at delivery, which delivery was checked) */
  check?: { items: { item_id: string; verdict: string; note?: string; /** When the other side reads another language: the same meaning; this sentence is what is sent to him when sending back or asking him to check */ say?: string; rounds?: number }[]; decisions?: CheckDecision[]; delivery_event_id?: string; at: number };
  /** What the other side's clone restated as its understanding, checked by my clone against the brief (self.ask.restate, C3b). On a real misunderstanding my clone sets it right with their clone itself (told) and does not ask me (2026-12-19): kept only as a record, no card */
  restate?: { event_id: string; verdict: 'match' | 'mismatch'; note?: string; told?: boolean; at: number };
  /** Questions of theirs my clone would not answer, put to me in my words with answers to tap (self.ask.ask_me, 2026-12-19): shown in place of theirs, by question_id */
  askMe?: Record<string, AskMe>;
  ai?: Trouble & { purpose?: string };
  /** The "version N · changed by {name}" line has been viewed up to which version */
  seen_version?: number;
  /** "Got it": which ending was seen (not accepted, the other side stopped) */
  known?: string;
  /** Switched to delegating to whom */
  replaced_by?: { ask_id: string; peer: string };
  /** This one was switched over from whom */
  swapped_from?: { ask_id: string; peer: string };
  /** Have the clone look in the project: how far each question's lookup has got */
  look?: Record<string, 'looking' | 'notfound' | Trouble>;
  /** The sentences being looked up: the id of the message dispatched, when it was dispatched, how many times it was dispatched */
  look_job?: Record<string, { id: string; at: number; tries: number; /** Which computer it was dispatched to: a resend goes to it again */ pc?: string }>;
  /** A step that did not arrive (the other side cannot receive): tap to resend */
  /** After it is done, the "done" line at the top of the chat has been seen once by me: no longer shown next time */
  done_seen?: boolean;
  unsent?: { type: string; plain: Record<string, unknown>; push: 'people_decide' | 'people_event' | 'none' };
  /** "Let Claude carry on" was tapped: the one dispatched to the computer, and the result it replied with */
  go?: GoOn;
  /** Which kinds of due-soon reminders were given ('day' the day before, 'soon' 4 hours ahead on the day) */
  reminded?: string[];
  // ---- Added in M3b (taking side): the last take progress the computer said (self.ask.take, already read, the home page "needs you" also uses it), the computer that sent it, the tap I made with no reply yet, when it was ignored
  take?: TakeMsg;
  take_pc?: string;
  tap?: TakeTap;
  ignored_at?: number;
  /** The last copy of each kind of words the computer drafted (about -> text): when another kind is drafted, the earlier one stays (when "say a word" returns, the "discuss requirements" part is not replaced) */
  take_words?: Record<string, string>;
  /** The tap I made was not done by the computer (ask.run.result is not done / later): write one line, cleared when the next self.ask.take comes or I tap again.
   *  outcome=changed: the tap recorded while the computer slept; when it woke it found the matter changed and did not send; kept is the text I typed with that tap, kept for me to reuse */
  take_err?: { outcome: string; text?: string; kept?: string; at: number };
  /** The drafted words I sent (tap sent) and the computer has not replied: the time of the progress copy at tap. Tapping something else later ("say a word") does not lose "sent" */
  said_base?: number;
  /** A question waiting for my go-ahead (convention 14): when I have the clone draft other words, the question stays until I send it */
  take_q?: { text?: string; question_id?: string; at: number };
};

/**
 * "Let Claude carry on" (ask.run continue_in_task): id is the message id, derived from matter, which delivery, which window, and which tap number (n),
 * so tapping on two phones, or after the app is closed and reopened, gives the same one and the computer does it only once (protocol-people 6.1 item 8).
 * sent: handed to the computer or not; done: the computer says it is done, only then does it count as handed to Claude; fail: it did not work (write text, the button comes back).
 * remote: tapped on my other phone, this one does not dispatch and just follows the display.
 */
export type GoOn = { id: string; delivery: string; n: number; remote?: true; task_id: string; /** Open a new task and then hand over (CC-354): task_id is first NEW_TASK, replaced by the real id once the computer has opened it */ opens?: { project_id?: string; project?: string }; pc?: string; text?: string; at: number; sent: boolean; tries: number; done?: number; fail?: { text?: string; outcome: string } };

/** One item left for me to decide at delivery (decisions of C3b self.ask.check; the first option is what the other side is doing now). Added in M3c */
export type CheckDecision = { decision_id: string; text: string; chose: string; options: string[]; kind: 'clone_decided' | 'differs' | string; why?: string };

// ---------------------------------------------------------------- Added in M3b: taking side
// Fields follow only "self.ask.take" and the table of the taking "what" of "ask.run", and the agreed conventions
// for M3b / C3c (10 items, written by C3c into protocol section 6, 10.1):
// Computer -> my devices `self.ask.take`: step, read_version always carried; project / project_sure, projects:[{name, device_id}],
//   mismatches:[{item_id?, theirs, mine?, question?}] (unresolved places, not treated as questions),
//   words:{about: discuss|decline|giveup|cannot|question, text (null = still being drafted), question_id?} (a question waiting for my go-ahead is recognised only by about=question, not by step;
//   before acceptance step=ask_held, after work starts step is still working), delivery (same as ask.deliver, plus delivery_id: a new one each time one is prepared),
//   checks:[{item_id, verdict: ok|doubt|missing, note}], held (why it was not handed over directly) + held_at:[{where: item|decision|summary|file|outside, item_id?, name?}],
//   rework:{kind: evidence|reject|more, items}, untapped, answered, answer_msg_id (step=answered: which message his sentence was; the computer also clears the old mismatches and words),
//   error (on start_failed, not_trusted = that folder has not been trusted yet), why + note (step=paused: stopped waiting for my tap; the daily limit also goes through it).
//   wait_project can come both before and after acceptance; wait_rework waits for my tap at every tier. Computers are always identified by device_id; the phone turns it into the computer's name.
// Phone -> the claiming computer `ask.run` (ask_id always carried): discuss · start_in(project) · put_off · words(about, text?) · send_question(question_id) · deliver(delivery_id) ·
//   rework(text?) · stop_rework · retry · continue_in_task(task_id?) · look(question_id)；deliver、rework、start_in、discuss、send_question、
//   continue_in_task all carry seen_version (which version of the brief I saw). The reply ask.run.result outcome: done|later|refused|failed|quota|unsupported (+ card_text).
//   Accept, decline, stop, and "viewed, no problem" the phone sends itself as ask.*; ignore stays only among my own devices (self.ask.ignore).
//   "sent" is recorded only on the phone: the drafted words I sent (the words themselves go through chat), the computer sees it in the chat and waits for it to reply discussed.
export type TakeStep =
  | 'new' | 'reading' | 'read_failed' | 'asking' | 'ask_held' | 'wait_accept' | 'wait_project' | 'discussing' | 'discuss' | 'discussed' | 'answered'
  | 'starting' | 'start_failed' | 'working' | 'checking' | 'wait_deliver' | 'delivered' | 'wait_rework' | 'reworking' | 'paused' | 'stopped' | 'done';
export type TakeMismatch = { item_id?: string; theirs: string; mine?: string; question?: string };
export type TakeMsg = {
  step: TakeStep | string;
  read_version: number;
  project?: string;
  project_sure?: boolean;
  /** id, folder: carried only when one computer has two projects with the same name (convention 11); on choosing, the id is carried back as project_id */
  projects?: { name: string; device_id: string; id?: string; folder?: string }[];
  mismatches?: TakeMismatch[];
  words?: { about: string; text?: string; question_id?: string };
  /** When a question awaits my go-ahead and other words were drafted: words stays the question, the drafted part is here (decided in C3c; with no question waiting, drafted words stay in words as before) */
  drafted?: { about: string; text?: string };
  delivery?: { items: Record<string, unknown>[]; delivery_id?: string; summary?: string; decisions?: Record<string, unknown>[] };
  checks?: { item_id: string; verdict: string; note?: string }[];
  held?: string;
  held_at?: { where: string; item_id?: string; name?: string }[];
  rework?: { kind: string; items: string[] };
  untapped?: boolean;
  answered?: boolean;
  answer_msg_id?: string;
  error?: string;
  why?: string;
  /** The sentence written as is for step=paused (daily limit: 30 read-answer lookups, 10 automatic reworks, 5 matters started without waiting for my tap); wait_accept, wait_project, wait_deliver may also carry it (convention 12) */
  note?: string;
  /** When it was received (an old one does not overwrite a new one) */
  at: number;
};
/** The name M3c used originally: when M3b was merged the two copies became this one (M3c's copy had all the fields), the old name stays for the home page */
export type TakeInfo = TakeMsg;
/** A tap I made that the computer has not replied to (a tap gives an instant result; if the computer sleeps it is recorded and sent when it wakes) */
export type TakeWhat = 'discuss' | 'start_in' | 'put_off' | 'words' | 'send_question' | 'drop_question' | 'deliver' | 'rework' | 'stop_rework' | 'continue_in_task' | 'sent';
/** at: the time of the tap on the phone (only for ordering); base: the time of the self.ask.take copy in hand at tap (only a newer one counts as the computer replying; the two clocks are not compared) */
/** req: the id of this tap, sent along with ask.run; when the computer carries it back with the result it is matched by it (convention 13), and without it by what */
export type TakeTap = { what: TakeWhat; about?: string; text?: string; project?: string; project_id?: string; /** The permission mode chosen when starting in {project} (requirement 17.33 item 3) */ take_mode?: 'auto' | 'edits' | 'ask'; question_id?: string; delivery_id?: string; seen_version?: number; req?: string; at: number; base: number; sent: boolean };

/** My clone read a sentence (self.ask.read); the small text under that sentence follows it */
export type SaidRead = { result: 'revised' | 'unsure' | 'none' | 'failed' | 'outside' | 'capped' | string; ask_id?: string; version?: number; question?: string; note?: string; from_account?: string; /** In a conversation with whom: delete him and this goes too */ peer?: string; at: number };
